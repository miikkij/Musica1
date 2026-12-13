/**
 * Clip fades: an equal-power gain envelope over a clip's whole span (across loop passes).
 *
 *   gain(τ) = P(xIn(τ)) · P(xOut(τ)) · declick ramps,   P(x) = sin(π/2 · clamp(x, 0, 1))
 *   xIn(τ)  = fadeInFrom + (fadeInTo − fadeInFrom) · τ / fadeIn          (fade-in progress)
 *   xOut(τ) = fadeOutTo + (fadeOutFrom − fadeOutTo) · (length − τ) / fadeOut   (fade-out progress)
 *
 * τ is seconds since the clip start, `length` the clip's timeline length. With the default
 * progress (fadeInFrom 0, fadeInTo 1, fadeOutFrom 1, fadeOutTo 0) this is the plain
 * sin(π/2·τ/fadeIn) · sin(π/2·(length−τ)/fadeOut). The optional progress fields describe a
 * partial fade, i.e. part of a longer curve (what splitting inside a fade leaves on each
 * half); progress continues linearly past the fade's own span until it reaches 1.
 *
 * De-click (DECLICK, 5 ms): an edge whose fade starts from silence gets at least the
 * de-click length (max); an edge that starts or ends mid-curve gets an extra 5 ms ramp
 * multiplied in; an edge that is a seamless seam (seamEdges: the neighbouring clip continues
 * the same audio) gets none. Plain fades that would overlap are scaled down to meet.
 *
 * Crossfades (crossfadeEdges): where two audible clips on one track overlap, staggered (the
 * right one starts later and ends later), the left one fades out and the right one fades in
 * over the overlap. The fade law is equal-power, so that is an equal-power crossfade. Each
 * edge gets max(its own fade, the overlap); an edge with a partial fade keeps it. Nothing is
 * stored: crossfades follow the clips' positions (moves, trims, undo).
 * services/audio.py renders the identical curve on export (contract 2);
 * test/fixtures/fade-curve.json pins the values for both test suites. Pure module.
 */
import { clipLength, clipEnd } from './loop.js';
import { sanitizeClipGain } from './mix.js';

/** Automatic fade at every clip start and end (seconds). */
export const DECLICK = 0.005;
/** Fades given to clips placed by timeline AI actions, so regenerated seams are soft. */
export const AI_SEAM_FADE = 0.01;
/** Time/source tolerance for seams (seconds). */
export const SEAM_EPS = 1e-6;
const PEPS = 1e-9;

/** Equal-power fade-in shape for progress x in 0..1 (the fade-out is its mirror). */
export function equalPower(x) {
  return Math.sin(Math.max(0, Math.min(1, x)) * Math.PI / 2);
}

/**
 * Fade lengths actually applied to a clip `length` seconds long: at least `declick`,
 * scaled down proportionally when fade-in + fade-out would exceed the clip. (Plain fades
 * only; clipEnvelope handles partial fades and seams.)
 */
export function effectiveFades(fadeIn, fadeOut, length, declick = DECLICK) {
  let fi = Math.max(fadeIn > 0 ? fadeIn : 0, declick);
  let fo = Math.max(fadeOut > 0 ? fadeOut : 0, declick);
  if (!(length > 0)) return { fadeIn: 0, fadeOut: 0 };
  if (fi + fo > length) {
    const k = length / (fi + fo);
    fi *= k;
    fo *= k;
  }
  return { fadeIn: fi, fadeOut: fo };
}

/** The partial-fade progress fields and their defaults (contract 2). */
export const FADE_PROGRESS_DEFAULTS = Object.freeze({ fadeInFrom: 0, fadeInTo: 1, fadeOutFrom: 1, fadeOutTo: 0 });
export const FADE_PROGRESS_KEYS = Object.keys(FADE_PROGRESS_DEFAULTS);

/**
 * Sanitised fade progress of a clip: values in 0..1, and a fade's progress must rise
 * (fadeInTo > fadeInFrom, fadeOutFrom > fadeOutTo), else both fall back to the defaults.
 * Progress without a fade is meaningless and also falls back.
 */
export function fadeProgress(clip) {
  const p = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : d);
  let inFrom = p(clip.fadeInFrom, 0);
  let inTo = p(clip.fadeInTo, 1);
  let outFrom = p(clip.fadeOutFrom, 1);
  let outTo = p(clip.fadeOutTo, 0);
  if (!(clip.fadeIn > 0) || !(inTo > inFrom + PEPS)) { inFrom = 0; inTo = 1; }
  if (!(clip.fadeOut > 0) || !(outFrom > outTo + PEPS)) { outFrom = 1; outTo = 0; }
  return { inFrom, inTo, outFrom, outTo };
}

/**
 * The non-default fade progress fields of a clip (for saving, copying, sources sent to the
 * server): {} for plain fades.
 */
export function fadeProgressFields(clip) {
  const { inFrom, inTo, outFrom, outTo } = fadeProgress(clip);
  const out = {};
  if (inFrom > PEPS) out.fadeInFrom = inFrom;
  if (inTo < 1 - PEPS) out.fadeInTo = inTo;
  if (outFrom < 1 - PEPS) out.fadeOutFrom = outFrom;
  if (outTo > PEPS) out.fadeOutTo = outTo;
  return out;
}

/** Field values that reset one side's progress to a plain fade (assign onto a clip). */
export function plainFadeProgress(which) {
  return which === 'in' ? { fadeInFrom: undefined, fadeInTo: undefined } : { fadeOutFrom: undefined, fadeOutTo: undefined };
}

/**
 * The effective envelope of a clip for fadeGainAt: fade spans after de-click and overlap
 * scaling, the progress fields, extra de-click ramps (dcIn/dcOut) for mid-curve edges, and
 * where the gain stops/starts varying (inEnd, outStart; clip seconds).
 * `declickIn` / `declickOut` false = that edge is a seamless seam (no de-click).
 * `xfadeIn` / `xfadeOut` (seconds, crossfadeEdges): this clip's share of a crossfade, with its
 * progress (`xfadeInFrom`/`xfadeInTo`, `xfadeOutFrom`/`xfadeOutTo`; partial when the clip is
 * one piece of a seamless chain). It replaces a plain edge whose own fade is shorter than the
 * crossfade's whole curve; an edge with its own partial fade keeps it.
 */
export function clipEnvelope(clip, declick = DECLICK, {
  declickIn = true, declickOut = true,
  xfadeIn = 0, xfadeOut = 0, xfadeInFrom = 0, xfadeInTo = 1, xfadeOutFrom = 1, xfadeOutTo = 0,
} = {}) {
  const length = clipLength(clip);
  let { inFrom, inTo, outFrom, outTo } = fadeProgress(clip);
  let fi = clip.fadeIn > 0 ? clip.fadeIn : 0;
  let fo = clip.fadeOut > 0 ? clip.fadeOut : 0;
  // Crossfades replace plain edges only (a partial fade keeps its curve), when their whole
  // curve (length / progress span) is longer than the clip's own fade.
  const plainIn = fi === 0 || (inFrom <= PEPS && inTo >= 1 - PEPS);
  const plainOut = fo === 0 || (outTo <= PEPS && outFrom >= 1 - PEPS);
  if (xfadeIn > 0 && plainIn && xfadeIn / Math.max(PEPS, xfadeInTo - xfadeInFrom) > fi + PEPS) {
    fi = xfadeIn;
    inFrom = xfadeInFrom;
    inTo = xfadeInTo;
  }
  if (xfadeOut > 0 && plainOut && xfadeOut / Math.max(PEPS, xfadeOutFrom - xfadeOutTo) > fo + PEPS) {
    fo = xfadeOut;
    outFrom = xfadeOutFrom;
    outTo = xfadeOutTo;
  }
  const env = { fadeIn: 0, fadeOut: 0, length, inFrom, inTo, outFrom, outTo, dcIn: 0, dcOut: 0, inEnd: 0, outStart: length > 0 ? length : 0, scaled: false };
  if (!(length > 0)) return env;
  // Does an explicit fade still vary at the opposite edge (a fade longer than the clip, or
  // a partial fade cut at that edge)? Then that edge is mid-curve, not silent.
  const inCoversEnd = fi > 0 && inFrom + ((inTo - inFrom) * length) / fi < 1 - PEPS;
  const outCoversStart = fo > 0 && outTo + ((outFrom - outTo) * length) / fo < 1 - PEPS;
  const midStart = (fi > 0 && inFrom > PEPS) || outCoversStart;
  const midEnd = (fo > 0 && outTo > PEPS) || inCoversEnd;
  let dcIn = 0;
  let dcOut = 0;
  if (declickIn) {
    if (fi > 0 && inFrom <= PEPS) fi = Math.max(fi, declick); // a fade from silence: at least the de-click
    else if (midStart) dcIn = declick;                        // starts mid-curve: extra ramp
    else fi = declick;                                        // no fade: the de-click ramp
  }
  if (declickOut) {
    if (fo > 0 && outTo <= PEPS) fo = Math.max(fo, declick);
    else if (midEnd) dcOut = declick;
    else fo = declick;
  }
  let scaled = false;
  if (!midStart && !midEnd && fi + fo > length) {
    const k = length / (fi + fo);
    fi *= k;
    fo *= k;
    scaled = true;
  }
  const kIn = fi > 0 ? (inTo - inFrom) / fi : 0;
  const kOut = fo > 0 ? (outFrom - outTo) / fo : 0;
  const inVar = fi > 0 ? Math.min(length, (1 - inFrom) / kIn) : 0;
  const outVar = fo > 0 ? Math.min(length, (1 - outTo) / kOut) : 0;
  return {
    ...env, fadeIn: fi, fadeOut: fo, dcIn, dcOut, scaled,
    inEnd: Math.min(length, Math.max(inVar, dcIn)),
    outStart: Math.max(0, length - Math.max(outVar, dcOut)),
  };
}

/** Envelope value at clip time τ for an effective envelope (clipEnvelope, or {fadeIn, fadeOut, length}). */
export function fadeGainAt(tau, env) {
  const { fadeIn, fadeOut, length } = env;
  const inFrom = env.inFrom ?? 0;
  const inTo = env.inTo ?? 1;
  const outFrom = env.outFrom ?? 1;
  const outTo = env.outTo ?? 0;
  let g = 1;
  if (fadeIn > 0) {
    const x = inFrom + ((inTo - inFrom) * tau) / fadeIn;
    if (x < 1) g *= equalPower(x);
  }
  if (fadeOut > 0) {
    const x = outTo + ((outFrom - outTo) * (length - tau)) / fadeOut;
    if (x < 1) g *= equalPower(x);
  }
  if (env.dcIn > 0 && tau < env.dcIn) g *= equalPower(tau / env.dcIn);
  if (env.dcOut > 0 && length - tau < env.dcOut) g *= equalPower((length - tau) / env.dcOut);
  return g;
}

// ── Seams ────────────────────────────────────────────────────────────────────

const modPos = (a, n) => ((a % n) + n) % n;

/**
 * Whether `right` seamlessly continues `left` on the same track: both audible, same file,
 * contiguous in time (right starts where left ends), and contiguous in the source, either
 * in the file (right's first sample follows left's last one) or in the loop (same segment,
 * right's phase continues left's). Such a seam gets no de-click ramp, so a split is
 * transparent. Both clips need the same clip gain (a level step would click).
 * services/audio.py `is_seamless` applies the same rule on export.
 */
export function isSeamless(left, right) {
  if (!left || !right || left === right) return false;
  if (left.filename !== right.filename) return false;
  if (left.mute || right.mute || left.missing || right.missing) return false;
  if (sanitizeClipGain(left.gain) !== sanitizeClipGain(right.gain)) return false;
  const dl = left.duration;
  const dr = right.duration;
  if (!(dl > 0) || !(dr > 0) || !(left.loopCount > 0) || !(right.loopCount > 0)) return false;
  if (Math.abs(clipEnd(left) - right.startTime) > SEAM_EPS) return false;
  const offL = left.offset || 0;
  const offR = right.offset || 0;
  let q = modPos((left.phase || 0) + clipLength(left), dl);
  if (dl - q <= SEAM_EPS) q = 0;
  const next = offL + (q <= SEAM_EPS ? dl : q); // source position after left's last sample
  const startR = offR + modPos(right.phase || 0, dr);
  const near = (x, y) => Math.abs(x - y) <= SEAM_EPS;
  // File continuity: right's first sample follows left's last one.
  if (near(next, startR)) return true;
  // Loop continuity: left ends at its segment end and right starts at its segment start.
  if (q <= SEAM_EPS && near(offL, startR)) return true;
  // ... or left reaches the end of right's loop segment and right continues from the wrap.
  if (next >= offR - SEAM_EPS && next <= offR + dr + SEAM_EPS) {
    let w = modPos(next - offR, dr);
    if (dr - w <= SEAM_EPS) w = 0;
    if (near(offR + w, startR)) return true;
  }
  return false;
}

/**
 * Seamless edges of a track's clips: Map(clip id -> {in, out}), true where the edge is a
 * seamless seam (see isSeamless). Clips not in the map have none.
 */
export function seamEdges(clips) {
  const out = new Map();
  const list = (clips || []).filter((c) => c && c.duration > 0 && c.loopCount > 0);
  if (list.length < 2) return out;
  const byStart = [...list].sort((a, b) => a.startTime - b.startTime);
  const starts = byStart.map((c) => c.startTime);
  for (const left of list) {
    const end = clipEnd(left);
    // First clip starting at or after end − eps (binary search).
    let lo = 0;
    let hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] < end - SEAM_EPS) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < byStart.length && starts[i] <= end + SEAM_EPS; i++) {
      const right = byStart[i];
      if (!isSeamless(left, right)) continue;
      out.set(left.id, { in: out.get(left.id)?.in || false, out: true });
      out.set(right.id, { in: true, out: out.get(right.id)?.out || false });
    }
  }
  return out;
}

// ── Crossfades ───────────────────────────────────────────────────────────────

const audible = (c) => c && !c.mute && !c.missing && c.duration > 0 && c.loopCount > 0;

/**
 * Crossfades of a track's clips: Map(clip id -> {in, out, inFrom, inTo, outFrom, outTo}),
 * lengths in seconds with the fade progress over them.
 *
 * Audible clips joined by seamless seams (isSeamless: the halves of a split, a loop continued
 * by a copy) form one chain that sounds like one clip. A staggered overlap of two chains (the
 * right one starts after the left one starts, before it ends, and ends after it) gives the
 * left chain a fade-out and the right chain a fade-in as long as the overlap. Each piece of a
 * chain gets its share of that curve: the whole curve on a single clip (progress 0..1), a
 * partial fade on a piece that holds only part of it. A chain inside another, chains starting
 * together, and muted or missing clips get none. services/audio.py `crossfade_specs` applies
 * the same rule.
 */
export function crossfadeEdges(clips) {
  const out = new Map();
  const list = (clips || []).filter(audible).map((c) => ({ c, start: c.startTime, end: clipEnd(c), next: null, prev: null }));
  if (list.length < 2) return out;
  list.sort((a, b) => a.start - b.start);
  // Link seamless neighbours into chains (each piece has at most one next and one prev).
  for (const left of list) {
    for (const right of list) {
      if (right === left || right.prev || left.next) continue;
      if (Math.abs(right.start - left.end) <= SEAM_EPS && isSeamless(left.c, right.c)) {
        left.next = right;
        right.prev = left;
      }
    }
  }
  const chains = list.filter((p) => !p.prev).map((head) => {
    const members = [];
    for (let p = head; p; p = p.next) members.push(p);
    return { members, start: head.start, end: members[members.length - 1].end, fin: 0, fout: 0 };
  });
  chains.sort((a, b) => a.start - b.start);
  for (let i = 0; i < chains.length; i++) {
    const A = chains[i];
    for (let j = i + 1; j < chains.length && chains[j].start < A.end - SEAM_EPS; j++) {
      const B = chains[j];
      if (B.start <= A.start + SEAM_EPS || B.end <= A.end + SEAM_EPS) continue;
      const overlap = A.end - B.start;
      A.fout = Math.max(A.fout, overlap);
      B.fin = Math.max(B.fin, overlap);
    }
  }
  for (const ch of chains) {
    if (!(ch.fin > 0) && !(ch.fout > 0)) continue;
    for (const m of ch.members) {
      const e = { in: 0, out: 0, inFrom: 0, inTo: 1, outFrom: 1, outTo: 0 };
      if (ch.fin > 0) {
        const hi = Math.min(m.end, ch.start + ch.fin);
        if (hi > m.start + SEAM_EPS) {
          e.in = hi - m.start;
          e.inFrom = (m.start - ch.start) / ch.fin;
          e.inTo = (hi - ch.start) / ch.fin;
        }
      }
      if (ch.fout > 0) {
        const lo = Math.max(m.start, ch.end - ch.fout);
        if (m.end > lo + SEAM_EPS) {
          e.out = m.end - lo;
          e.outFrom = (ch.end - lo) / ch.fout;
          e.outTo = (ch.end - m.end) / ch.fout;
        }
      }
      if (e.in > 0 || e.out > 0) out.set(m.c.id, e);
    }
  }
  return out;
}

/** Everything seamEdges() and crossfadeEdges() read from a track's clips, as one string. */
export function edgeSignature(clips) {
  let key = '';
  for (const c of clips || []) {
    if (!c) continue;
    key += `${c.id}:${c.filename}:${c.startTime}:${c.offset || 0}:${c.duration}:${c.loopCount}:`
      + `${c.phase || 0}:${c.mute ? 1 : 0}${c.missing ? 1 : 0}:${sanitizeClipGain(c.gain)}|`;
  }
  return key;
}

/**
 * A memo of seamEdges() + crossfadeEdges() per track, recomputed only when the track's clip
 * structure (edgeSignature) changed: the scheduler asks every window, the timeline every
 * redraw. Returns `(track) => {seams, xfades}`; the maps are shared, read them only.
 */
export function makeEdgeMemo() {
  const memo = new WeakMap(); // track object -> {key, seams, xfades}
  return (track) => {
    const key = edgeSignature(track.clips);
    let m = memo.get(track);
    if (!m || m.key !== key) {
      m = { key, seams: seamEdges(track.clips), xfades: crossfadeEdges(track.clips) };
      memo.set(track, m);
    }
    return m;
  };
}

/**
 * clipEnvelope options for a clip from seamEdges() (seamless edges get no de-click) and,
 * optionally, crossfadeEdges() (overlaps fade over at least the overlap).
 */
export function declickOptions(seams, clip, xfades = null) {
  const s = seams && seams.get(clip.id);
  const opts = { declickIn: !(s && s.in), declickOut: !(s && s.out) };
  if (!xfades) return opts;
  const x = xfades.get(clip.id);
  if (!x) return { ...opts, xfadeIn: 0, xfadeOut: 0 };
  return {
    ...opts, xfadeIn: x.in, xfadeOut: x.out,
    xfadeInFrom: x.inFrom ?? 0, xfadeInTo: x.inTo ?? 1, xfadeOutFrom: x.outFrom ?? 1, xfadeOutTo: x.outTo ?? 0,
  };
}

/**
 * envelopeEvents options for one playback pass (loop.js passesInWindow): the clip's seams and
 * crossfades, plus DECLICK ramps where the pass is cut by, or resumes after, a loop-region wrap.
 */
export function passEnvelopeOptions(seams, clip, pass, xfades = null) {
  return { ...declickOptions(seams, clip, xfades), rampIn: pass.wrapIn ? DECLICK : 0, rampOut: pass.wrapOut ? DECLICK : 0 };
}

// ── Split ────────────────────────────────────────────────────────────────────

/** Progress line of a clip's fades: in = {x0, k} (x at τ=0, per second), out = {y0, k} (x at the end, per second before it). */
function fadeLines(clip, opts) {
  const env = clipEnvelope(clip, DECLICK, opts);
  let fi = clip.fadeIn > 0 ? clip.fadeIn : 0;
  let fo = clip.fadeOut > 0 ? clip.fadeOut : 0;
  let { inFrom, inTo, outFrom, outTo } = fadeProgress(clip);
  if (env.scaled) {
    // Plain fades scaled to meet: split the curve that is actually heard.
    if (fi > 0) fi = env.fadeIn;
    if (fo > 0) fo = env.fadeOut;
  }
  return {
    inLine: fi > 0 ? { x0: inFrom, k: (inTo - inFrom) / fi } : null,
    outLine: fo > 0 ? { y0: outTo, k: (outFrom - outTo) / fo } : null,
  };
}

/** Fade-in fields of a clip `len` seconds long whose fade-in progress line is `line`. */
function inFields(line, len) {
  const none = { fadeIn: 0, fadeInFrom: undefined, fadeInTo: undefined };
  if (!line || !(line.k > 0) || line.x0 >= 1 - PEPS) return none;
  const end = (1 - line.x0) / line.k;
  const span = Math.min(end, len);
  const to = span >= end ? 1 : line.x0 + line.k * span;
  return {
    fadeIn: span,
    fadeInFrom: line.x0 > PEPS ? line.x0 : undefined,
    fadeInTo: to < 1 - PEPS ? to : undefined,
  };
}

/** Fade-out fields of a clip `len` seconds long whose fade-out progress line is `line`. */
function outFields(line, len) {
  const none = { fadeOut: 0, fadeOutFrom: undefined, fadeOutTo: undefined };
  if (!line || !(line.k > 0) || line.y0 >= 1 - PEPS) return none;
  const end = (1 - line.y0) / line.k;
  const span = Math.min(end, len);
  const from = span >= end ? 1 : line.y0 + line.k * span;
  return {
    fadeOut: span,
    fadeOutFrom: from < 1 - PEPS ? from : undefined,
    fadeOutTo: line.y0 > PEPS ? line.y0 : undefined,
  };
}

/**
 * Fade fields of the two halves when a clip is split `d` seconds after its start: the left
 * half keeps the first part of each fade curve and the right half continues it, so the
 * halves (with the seamless seam between them) reproduce the unsplit envelope. `opts` are
 * the clip's clipEnvelope options (its own seams). Default progress comes back as undefined.
 */
export function splitFadeFields(clip, d, opts = {}) {
  const len = clipLength(clip);
  const { inLine, outLine } = fadeLines(clip, opts);
  const shiftIn = inLine && { x0: inLine.x0 + inLine.k * d, k: inLine.k };
  const shiftOut = outLine && { y0: outLine.y0 + outLine.k * (len - d), k: outLine.k };
  return {
    left: { ...inFields(inLine, d), ...outFields(shiftOut, d) },
    right: { ...inFields(shiftIn, len - d), ...outFields(outLine, len - d) },
  };
}

/** Points per curve so linear interpolation stays within ~2e-5 of the sine: 128 per `timescale`. */
function curvePoints(duration, timescale) {
  return Math.max(128, Math.min(8192, Math.ceil((duration * 128) / Math.max(timescale, 1e-6))));
}

/**
 * What varies in a clip's envelope, in clip seconds: [{s, e, ts, dc}] (ts = shortest
 * timescale, for the point density; dc = a de-click ramp).
 */
function envelopeComponents(env) {
  const L = env.length;
  const comps = [];
  if (env.dcIn > 0) comps.push({ s: 0, e: env.dcIn, ts: env.dcIn, dc: true });
  if (env.fadeIn > 0) {
    const k = (env.inTo - env.inFrom) / env.fadeIn;
    comps.push({ s: 0, e: Math.min(L, (1 - env.inFrom) / k), ts: 1 / k, dc: false });
  }
  if (env.fadeOut > 0) {
    const k = (env.outFrom - env.outTo) / env.fadeOut;
    comps.push({ s: Math.max(0, L - (1 - env.outTo) / k), e: L, ts: 1 / k, dc: false });
  }
  if (env.dcOut > 0) comps.push({ s: L - env.dcOut, e: L, ts: env.dcOut, dc: true });
  return comps;
}

/**
 * Pieces of [lo, hi] where any component varies: [{s, e, ts, dc}] sorted, the gain constant
 * between them. Adjacent pieces without a de-click ramp merge (fade-in meeting fade-out =
 * one curve); ramps stay separate so their curves get enough points.
 */
function varyingPieces(comps, lo, hi) {
  const cuts = [...new Set([lo, hi, ...comps.flatMap((c) => [c.s, c.e])])]
    .filter((x) => x >= lo && x <= hi).sort((a, b) => a - b);
  const pieces = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const s = cuts[i];
    const e = cuts[i + 1];
    if (e - s <= 1e-9) continue;
    const active = comps.filter((c) => c.s < e - 1e-12 && c.e > s + 1e-12);
    if (!active.length) continue;
    const piece = { s, e, ts: Math.min(...active.map((c) => c.ts)), dc: active.some((c) => c.dc) };
    const last = pieces[pieces.length - 1];
    if (last && !last.dc && !piece.dc && Math.abs(last.e - s) <= 1e-12) {
      last.e = e;
      last.ts = Math.min(last.ts, piece.ts);
    } else {
      pieces.push(piece);
    }
  }
  return pieces;
}

/**
 * Gain automation for the part [a, b) of a clip that one playback pass covers, in timeline
 * seconds: [{type:'set', time, value}] and [{type:'curve', time, duration, values}] for
 * AudioParam.setValueAtTime / setValueCurveAtTime. Curves are in time order and never
 * overlap (envelopeParamOps keeps them apart in AudioContext time); between them the gain
 * holds. `declickIn` / `declickOut` false = seamless seam (see seamEdges). `rampIn` /
 * `rampOut` (seconds) add playback-only de-click ramps at a and b (the loop-region wrap).
 */
export function envelopeEvents(clip, a, b, {
  declick = DECLICK, declickIn = true, declickOut = true, rampIn = 0, rampOut = 0, ...xfade
} = {}) {
  const env = clipEnvelope(clip, declick, { declickIn, declickOut, ...xfade });
  const S = clip.startTime;
  const at = (t) => {
    let g = fadeGainAt(t - S, env);
    if (rampIn > 0 && t < a + rampIn) g *= equalPower((t - a) / rampIn);
    if (rampOut > 0 && t > b - rampOut) g *= equalPower((b - t) / rampOut);
    return g;
  };
  const comps = envelopeComponents(env).map((c) => ({ ...c, s: S + c.s, e: S + c.e }));
  if (rampIn > 0) comps.push({ s: a, e: Math.min(b, a + rampIn), ts: rampIn, dc: true });
  if (rampOut > 0) comps.push({ s: Math.max(a, b - rampOut), e: b, ts: rampOut, dc: true });
  const events = [];
  const minSpan = 1e-6;
  let cursor = a; // events describe [a, cursor)
  for (const p of varyingPieces(comps, a, b)) {
    const { s, e } = p;
    if (e - s <= minSpan) continue;
    if (s > cursor + minSpan) events.push({ type: 'set', time: cursor, value: at(cursor) }); // hold until it
    const n = curvePoints(e - s, p.ts);
    const values = new Float32Array(n);
    for (let i = 0; i < n; i++) values[i] = at(s + ((e - s) * i) / (n - 1));
    events.push({ type: 'curve', time: s, duration: e - s, values });
    cursor = e;
  }
  if (!events.length) events.push({ type: 'set', time: a, value: at(a) });
  return events;
}


/** Linear interpolation inside a curve event's values at progress x in 0..1. */
function curveValueAt(values, x) {
  const n = values.length;
  const pos = Math.max(0, Math.min(1, x)) * (n - 1);
  const i = Math.min(n - 2, Math.floor(pos));
  return values[i] + (values[i + 1] - values[i]) * (pos - i);
}

/** Gap kept between consecutive scheduled curves (seconds, far below one sample). */
export const CURVE_GAP = 1e-7;

/**
 * AudioParam calls for envelope events (envelopeEvents) in AudioContext time, robust against
 * the two ways setValueCurveAtTime can throw or misplace a curve:
 *  - ctx-time rounding: ctxOf(t) is a float sum, so a curve may start a hair before the
 *    previous one ends. Each curve starts at least CURVE_GAP after the previous curve's end
 *    (and every set is at or after it).
 *  - a late window (audio clock already past the curve start): the curve is trimmed to the
 *    part still ahead (`now` .. end), resampled from the same values, instead of being
 *    shifted later at full length.
 * Returns [{method:'set', value, time}] and [{method:'curve', values, time, duration}].
 */
export function envelopeParamOps(events, ctxOf, now = -Infinity) {
  const ops = [];
  let lastEnd = -Infinity;
  for (const ev of events) {
    if (ev.type === 'set') {
      ops.push({ method: 'set', value: ev.value, time: Math.max(ctxOf(ev.time), lastEnd) });
      continue;
    }
    const start = ctxOf(ev.time);
    const end = start + ev.duration;
    const s = Math.max(start, lastEnd + CURVE_GAP, now);
    const remaining = end - s;
    const n = ev.values.length;
    if (remaining <= 1e-6) {
      // Nothing (audible) left of this curve: hold its final value from its end on.
      ops.push({ method: 'set', value: ev.values[n - 1], time: Math.max(end, lastEnd) });
      lastEnd = Math.max(end, lastEnd);
      continue;
    }
    let values = ev.values;
    if (s > start) {
      const from = (s - start) / ev.duration;
      const m = Math.max(2, Math.ceil(n * (1 - from)));
      values = new Float32Array(m);
      for (let i = 0; i < m; i++) values[i] = curveValueAt(ev.values, from + ((1 - from) * i) / (m - 1));
    }
    ops.push({ method: 'curve', values, time: s, duration: remaining });
    lastEnd = end;
  }
  return ops;
}

/**
 * Linear-ramp approximation of a curve op (`segments` ramps), for the fallback when the
 * browser still refuses a curve: it follows the shape instead of stepping to the end value.
 */
export function curveAsRamps(op, segments = 32) {
  const ramps = [];
  for (let k = 1; k <= segments; k++) {
    const x = k / segments;
    ramps.push({ value: curveValueAt(op.values, x), time: op.time + op.duration * x });
  }
  return ramps;
}

/**
 * Gain the scheduled events produce at timeline time t (linear interpolation inside curves,
 * hold elsewhere), the way an AudioParam evaluates them. For tests and diagnostics.
 */
export function evaluateEvents(events, t) {
  let value = 1;
  for (const ev of events) {
    if (ev.time > t) break;
    if (ev.type === 'set') {
      value = ev.value;
    } else {
      const n = ev.values.length;
      const pos = Math.min(1, (t - ev.time) / ev.duration) * (n - 1);
      const i = Math.min(n - 2, Math.floor(pos));
      value = ev.values[i] + (ev.values[i + 1] - ev.values[i]) * (pos - i);
    }
  }
  return value;
}
