/**
 * Audio tools on clips: BPM/key badges (timeline + library; clicking a key badge corrects
 * the key, stored server-side) and the clip context menu actions Analyze, Set Key,
 * Match project tempo, Transpose and Split to stems.
 *
 * Badges read clip.meta (saved with the project) and fall back to the library's
 * cached analysis for the same file, which is display-only (no document edit).
 * Every document change made here is one undoable store commit.
 */
import { analyzeClip, stretchClip, splitStems, fetchStemPresets, overrideClipKey } from '../api.js';
import { trackJob } from './jobs.js';
import { addContextMenuItems } from '../context-menu.js';
import { setClipDecorator, requestDraw, getSelectedClip, getRenderVersion, hitTest } from '../engine.js';
import { setClipRowDecorator, refreshClipLibrary } from '../sidebar.js';
import {
  doc, commit, subscribe, findClip, trackOfClip, createTrack, endGesture, documentGeneration, isRestoring,
} from '../store.js';
import { newId } from '../model/ids.js';
import { fadeProgressFields } from '../model/fades.js';
import { loadAudioBuffer } from '../audio/buffers.js';
import { toast, dialogSelect } from '../toast.js';
import {
  clipBadge, shortKey, spellKey, formatBpm, transposeKey, bpmMismatch, keyDescription, keyChoices, parseKeyChoice,
  clipKeyStates, keyOverrideResync,
} from '../model/musickey.js';
import { displayName } from '../model/clipname.js';
import { planRender, rescaleClip } from '../model/derived.js';

const WARN = '#f59e0b';
const libraryMeta = new Map(); // filename -> meta from GET /api/clips (analysis cache)
let projectKey = () => null;

export function clipName(filename) {
  return filename.split('/').pop().replace(/\.wav$/i, '');
}

/** clip.meta wins; analysis of the same file in the library fills the gaps. */
export function effectiveMeta(clip) {
  const lib = libraryMeta.get(clip.filename) || {};
  const own = clip.meta || {};
  return {
    ...lib,
    ...Object.fromEntries(Object.entries(own).filter(([, v]) => v != null && v !== '')),
  };
}

function badgeFor(meta) {
  return clipBadge(meta, { projectBpm: doc.bpm, projectKey: projectKey() });
}

// ── Timeline badges ─────────────────────────────────────────────────────────

/** clip id -> key badge rect (canvas px) from the last static redraw, for clicks/tooltips. */
const keyBadgeRects = new Map();

function drawClipBadge(ctx, clip, { x, y, w }) {
  keyBadgeRects.delete(clip.id);
  const badge = badgeFor(effectiveMeta(clip));
  if (!badge) return;
  ctx.font = 'bold 10px sans-serif';
  const parts = [];
  if (badge.bpmText) parts.push({ text: badge.bpmText, warn: badge.bpmWarn });
  if (badge.keyText) parts.push({ text: badge.keyText, warn: badge.keyWarn });
  const gap = 6;
  const widths = parts.map((p) => ctx.measureText(p.text).width);
  const total = widths.reduce((a, b) => a + b, 0) + gap * (parts.length - 1) + 8;
  if (w < total + 60) return; // leave room for the name label and the resize handle
  const bx = x + w - total - 12;
  const by = y + 3;
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(bx, by, total, 13);
  let tx = bx + 4;
  ctx.textAlign = 'left';
  parts.forEach((p, i) => {
    ctx.fillStyle = p.warn ? WARN : '#cfd8e3';
    ctx.fillText(p.text, tx, by + 10);
    if (p.text === badge.keyText && i === parts.length - 1) {
      keyBadgeRects.set(clip.id, { x: tx - 3, y: by, w: widths[i] + 6, h: 13, version: getRenderVersion() });
    }
    tx += widths[i] + gap;
  });
}

/** The timeline clip whose key badge is under the client position (current drawing only). */
function keyBadgeAt(clientX, clientY) {
  const canvas = document.getElementById('timeline-canvas');
  if (!canvas) return null;
  const hit = hitTest(clientX, clientY);
  if (hit.area !== 'clip' || !hit.clip) return null;
  const rect = keyBadgeRects.get(hit.clip.id);
  if (!rect || rect.version !== getRenderVersion()) return null;
  const r = canvas.getBoundingClientRect();
  const x = clientX - r.left;
  const y = clientY - r.top;
  return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h ? hit.clip : null;
}

/** Click a timeline key badge to correct the key; hovering shows its description. */
function wireTimelineKeyBadges() {
  let down = null;
  let titled = false;
  document.addEventListener('pointerdown', (e) => {
    down = e.target?.id === 'timeline-canvas' ? { x: e.clientX, y: e.clientY } : null;
  }, true);
  document.addEventListener('click', (e) => {
    if (e.target?.id !== 'timeline-canvas' || !down) return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return; // a drag, not a click
    const clip = keyBadgeAt(e.clientX, e.clientY);
    if (clip) correctKey(clip.filename, effectiveMeta(clip));
  });
  document.addEventListener('mousemove', (e) => {
    if (e.target?.id !== 'timeline-canvas' || e.buttons) return;
    const clip = keyBadgeAt(e.clientX, e.clientY);
    if (clip) {
      e.target.title = `${keyDescription(effectiveMeta(clip))}\nClick to correct the key`;
      titled = true;
    } else if (titled) {
      e.target.removeAttribute('title');
      titled = false;
    }
  });
}

// ── Library badges ──────────────────────────────────────────────────────────

function describeTempo(meta) {
  const bits = [];
  if (meta.bpm) bits.push(`${formatBpm(meta.bpm)} BPM${meta.bpmSource === 'loop' ? ' (from loop length)' : ''}`);
  if (meta.lufs != null) bits.push(`${meta.lufs} LUFS`);
  return bits.join(' · ');
}

function decorateRow(li, clip) {
  const meta = clip.meta || {};
  if (meta.bpm || meta.key) libraryMeta.set(clip.filename, meta);
  else libraryMeta.delete(clip.filename);
  const badge = badgeFor(meta);
  if (!badge) return;
  const wrap = document.createElement('span');
  wrap.className = 'clip-badges';
  if (badge.bpmText) {
    const b = document.createElement('span');
    b.className = badge.bpmWarn ? 'clip-badge warn' : 'clip-badge';
    b.textContent = badge.bpmText;
    b.title = describeTempo(meta);
    wrap.appendChild(b);
  }
  if (badge.keyText) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `clip-badge clip-key-badge${badge.keyWarn ? ' warn' : ''}${meta.keySource === 'manual' ? ' manual' : ''}`;
    b.textContent = badge.keyText;
    b.title = `${keyDescription(meta)}\nClick to correct the key`;
    b.setAttribute('aria-label', `${keyDescription(meta)}. Correct the key`);
    b.draggable = false;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      correctKey(clip.filename, meta);
    });
    b.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.stopPropagation(); }); // not the row's preview
    wrap.appendChild(b);
  }
  li.querySelector('.clip-meta')?.appendChild(wrap);
}

// ── Key correction ──────────────────────────────────────────────────────────

/** Put an override response into the library's meta for `filename`; returns {key, manual}. */
function applyLibraryKey(filename, res) {
  const key = res.key ? `${res.key} ${res.scale}` : null;
  const manual = res.key_source === 'manual';
  const lib = { ...(libraryMeta.get(filename) || {}), key, keyConfidence: res.key_confidence ?? null };
  if (manual) lib.keySource = 'manual';
  else delete lib.keySource;
  libraryMeta.set(filename, lib);
  return { key, manual };
}

/**
 * Undo semantics of a key correction: "Set clip key" is a normal undo step, and the server
 * override (the source of truth for the library and analysis) follows it. After undo/redo
 * replaced the document, every file whose timeline key changed gets its override re-posted
 * to match the restored clip meta (key null = back to detection).
 */
let keyStates = new Map();
async function resyncKeyOverrides() {
  const before = keyStates;
  keyStates = clipKeyStates(doc.tracks);
  const plan = keyOverrideResync(before, keyStates);
  if (!plan.length) return;
  for (const o of plan) {
    try {
      applyLibraryKey(o.filename, await overrideClipKey(o.filename, o.key, o.scale));
    } catch (err) {
      toast(`Could not restore the key of ${displayName(o.filename, libraryMeta.get(o.filename) || {})}: ${err.message}`, 'error');
    }
  }
  requestDraw();
  refreshClipLibrary();
}

/**
 * Ask for the right key of `filename` (or "Auto"), store it server-side
 * (POST /api/analyze/override) and update every timeline clip of that file (one commit;
 * undo/redo re-sync the override, see resyncKeyOverrides).
 */
export async function correctKey(filename, meta = {}) {
  const name = displayName(filename, meta);
  const now = meta.key ? `now ${shortKey(meta.key)}${meta.keySource === 'manual' ? ', set by hand' : ''}` : 'no key detected';
  const choice = parseKeyChoice(await dialogSelect(`Key of "${name}" (${now})`, keyChoices(meta.key)));
  if (!choice) return;
  let res;
  try {
    res = await overrideClipKey(filename, choice.auto ? null : choice.key, choice.auto ? null : choice.scale);
  } catch (err) {
    toast(`Could not set the key: ${err.message}`, 'error');
    return;
  }
  const { key, manual } = applyLibraryKey(filename, res);

  endGesture();
  let changed = false;
  for (const t of doc.tracks) {
    for (const c of t.clips) {
      if (c.filename !== filename) continue;
      const next = { ...(c.meta || {}), key, keyConfidence: res.key_confidence ?? null };
      if (manual) next.keySource = 'manual';
      else delete next.keySource;
      c.meta = next;
      changed = true;
    }
  }
  if (changed) commit('Set clip key');
  requestDraw();
  refreshClipLibrary();
  toast(choice.auto
    ? `${name}: back to the detected key${key ? ` (${shortKey(key)})` : ''}`
    : `${name}: key set to ${spellKey(key)}`, 'success', 3000);
}

async function setKeySelected() {
  const clip = getSelectedClip();
  if (!clip) return toast('Click a clip first', 'warning');
  await correctKey(clip.filename, effectiveMeta(clip));
}

/** Re-evaluate the tempo/key tints (e.g. after the project key changed). */
export function refreshClipBadges() {
  refreshBadges();
}

function refreshBadges() {
  setClipRowDecorator(decorateRow); // re-renders the library rows
  requestDraw();
}

// ── Analysis ────────────────────────────────────────────────────────────────

/** Analyse a file (inline or as a job). Resolves with the analysis object. */
export async function analyzeFile(filename, { force = false } = {}) {
  const res = await analyzeClip(filename, force);
  if (res.status === 'done') return res.analysis;
  const result = await trackJob(res.job, { label: `Analyze ${clipName(filename)}` });
  return result.analysis;
}

export function metaFromAnalysis(a) {
  return {
    bpm: a.bpm ?? null,
    key: a.key ? `${a.key} ${a.scale}` : null,
    keyConfidence: a.key_confidence ?? null,
    ...(a.key_source === 'manual' ? { keySource: 'manual' } : {}),
  };
}

async function analyzeSelected() {
  const clip = getSelectedClip();
  if (!clip) return toast('Click a clip first', 'warning');
  try {
    const analysis = await analyzeFile(clip.filename);
    const meta = metaFromAnalysis(analysis);
    libraryMeta.set(clip.filename, { ...(libraryMeta.get(clip.filename) || {}), ...meta, lufs: analysis.lufs });
    endGesture();
    let changed = false;
    for (const t of doc.tracks) {
      for (const c of t.clips) {
        if (c.filename !== clip.filename) continue;
        c.meta = { ...(c.meta || {}), ...meta };
        changed = true;
      }
    }
    if (changed) commit('Analyze clip');
    requestDraw();
    const summary = [meta.bpm ? `${formatBpm(meta.bpm)} BPM` : 'no tempo', meta.key ? shortKey(meta.key) : 'no key'];
    if (analysis.lufs != null) summary.push(`${analysis.lufs} LUFS`);
    toast(`${clipName(clip.filename)}: ${summary.join(' · ')}`, 'success', 5000);
  } catch (err) {
    if (!err.cancelled && !err.jobFailed) toast(`Analysis failed: ${err.message}`, 'error');
  }
}

// ── Tempo match / transpose ─────────────────────────────────────────────────

/** Tempo of a clip: meta/library, else analyse it now. */
async function clipTempo(clip) {
  const known = effectiveMeta(clip).bpm;
  if (known > 0) return known;
  const analysis = await analyzeFile(clip.filename);
  return analysis.bpm > 0 ? analysis.bpm : null;
}

/**
 * Re-render a clip from its original file with the given total tempo/transposition
 * and swap it in place (same start, loop count; offset and length rescaled). One commit.
 */
async function renderDerived(clip, { targetBpm, semitones, label, meta = {} }) {
  const gen = documentGeneration();
  const plan = planRender(clip, { currentBpm: effectiveMeta(clip).bpm ?? null, targetBpm, semitones });
  let filename = plan.source;
  if (!plan.identity) {
    toast(`${label}...`, 'info', 2000);
    const res = await stretchClip(plan.source, {
      originalBpm: plan.sourceBpm, targetBpm: plan.sourceBpm ? plan.targetBpm : null, semitones: plan.semitones,
    });
    filename = res.output_filename;
  }
  const buffer = await loadAudioBuffer(filename);
  if (gen !== documentGeneration() || isRestoring()) return toast(`${label}: the project changed meanwhile, not applied`, 'warning');
  const live = findClip(clip.id);
  if (!live) return toast('The clip was removed meanwhile', 'warning');
  endGesture();
  Object.assign(live, rescaleClip(live, plan.ratio, buffer.duration, live.buffer?.duration ?? null));
  live.filename = filename;
  live.buffer = buffer;
  live.missing = false;
  live.meta = { ...(live.meta || {}), ...plan.meta, ...meta };
  commit(label);
  requestDraw();
}

async function matchTempo() {
  const clip = getSelectedClip();
  if (!clip) return toast('Click a clip first', 'warning');
  try {
    const bpm = await clipTempo(clip);
    if (!bpm) return toast('No tempo detected for this clip', 'warning');
    if (!bpmMismatch(bpm, doc.bpm, 0.01)) return toast(`Already at ${formatBpm(doc.bpm)} BPM`, 'info');
    await renderDerived(clip, {
      targetBpm: doc.bpm, semitones: clip.meta?.semitones || 0, label: 'Match project tempo',
    });
    toast(`${formatBpm(bpm)} → ${formatBpm(doc.bpm)} BPM`, 'success', 2500);
  } catch (err) {
    // Job failures (analysis or stretch run as jobs) are already toasted by the jobs panel.
    if (!err.cancelled && !err.jobFailed) toast(`Tempo match failed: ${err.message}`, 'error');
  }
}

async function transpose() {
  const clip = getSelectedClip();
  if (!clip) return toast('Click a clip first', 'warning');
  const current = clip.meta?.semitones || 0;
  const options = [];
  for (let n = 12; n >= -12; n--) if (n !== 0) options.push(n > 0 ? `+${n}` : `${n}`);
  if (current) options.push('Reset to original pitch');
  const key = effectiveMeta(clip).key;
  const title = key ? `Transpose (now ${shortKey(key)}${current ? `, ${current > 0 ? '+' : ''}${current} st` : ''})` : 'Transpose by semitones';
  const choice = await dialogSelect(title, options);
  if (!choice) return;
  const delta = choice.startsWith('Reset') ? -current : parseInt(choice, 10);
  try {
    const bpm = effectiveMeta(clip).bpm ?? null;
    const newKey = key ? transposeKey(key, delta) : null;
    await renderDerived(clip, {
      targetBpm: bpm, semitones: current + delta, label: 'Transpose clip', meta: newKey ? { key: newKey } : {},
    });
    toast(`Transposed ${delta > 0 ? '+' : ''}${delta} st${newKey ? ` → ${shortKey(newKey)}` : ''}`, 'success', 2500);
  } catch (err) {
    if (!err.cancelled && !err.jobFailed) toast(`Transpose failed: ${err.message}`, 'error');
  }
}

// ── Stems ───────────────────────────────────────────────────────────────────

/**
 * One new track per stem right below the source track, each clip at the source clip's
 * start/offset/duration/loopCount (meta.stemOf = source file); the source track is muted.
 * One commit.
 */
async function placeStems(clipId, result, gen) {
  const buffers = await Promise.all(result.stems.map((s) => loadAudioBuffer(s.filename)));
  if (gen !== documentGeneration() || isRestoring()) {
    return toast('Stems are in the library; the project changed meanwhile, so no tracks were added', 'warning', 6000);
  }
  const src = findClip(clipId);
  const srcTrack = trackOfClip(clipId);
  if (!src || !srcTrack) return toast('The source clip was removed meanwhile', 'warning');
  endGesture();
  const base = clipName(src.filename).slice(0, 24);
  const { bpm, key, keyConfidence } = effectiveMeta(src);
  const created = result.stems.map((stem, i) => {
    const track = createTrack(`${base} – ${stem.name}`);
    track.clips.push({
      id: newId(),
      trackId: track.id,
      filename: stem.filename,
      startTime: src.startTime,
      offset: src.offset || 0,
      duration: src.duration,
      loopCount: src.loopCount,
      phase: src.phase || 0,
      fadeIn: src.fadeIn || 0,
      fadeOut: src.fadeOut || 0,
      ...fadeProgressFields(src),
      meta: {
        ...(bpm ? { bpm } : {}),
        ...(key && stem.name !== 'drums' ? { key, keyConfidence } : {}),
        stemOf: src.filename,
        stem: stem.name,
      },
      extra: {},
      buffer: buffers[i],
      missing: false,
    });
    return track;
  });
  // createTrack appends; move the new tracks right below the source.
  doc.tracks.splice(doc.tracks.length - created.length, created.length);
  doc.tracks.splice(doc.tracks.indexOf(srcTrack) + 1, 0, ...created);
  srcTrack.mute = true;
  commit('Split to stems');
  toast(`${created.length} stem tracks added; "${srcTrack.name}" muted`, 'success', 4000);
}

async function splitToStems() {
  const clip = getSelectedClip();
  if (!clip) return toast('Click a clip first', 'warning');
  let presets;
  try {
    presets = await fetchStemPresets();
  } catch (err) {
    return toast(`Stem presets unavailable: ${err.message}`, 'error');
  }
  const available = presets.filter((p) => p.available);
  if (available.length === 0) {
    return toast('Stem separation is not installed. Run: uv sync --extra audio-ml', 'error', 8000);
  }
  const name = clipName(clip.filename);
  const choice = await dialogSelect(`Split "${name}" to stems`, available.map((p) => p.label));
  const preset = available.find((p) => p.label === choice);
  if (!preset) return;
  const gen = documentGeneration();
  try {
    const res = await splitStems(clip.filename, preset.id);
    const result = res.status === 'done' ? res.result : await trackJob(res.job, { label: `Stems: ${name}` });
    await placeStems(clip.id, result, gen);
  } catch (err) {
    // Job failures are already shown by the jobs panel.
    if (!err.cancelled && !err.jobFailed) toast(`Stem separation failed: ${err.message}`, 'error');
  }
}

/**
 * @param {{getProjectKey: () => string|null}} opts  Project key, e.g. "C minor"
 */
export function initAudioTools({ getProjectKey }) {
  projectKey = getProjectKey;
  setClipDecorator(drawClipBadge);
  setClipRowDecorator(decorateRow);
  wireTimelineKeyBadges();

  addContextMenuItems('clip', [
    { action: 'analyze', label: 'Analyze (BPM / key)', onClick: analyzeSelected },
    { action: 'set-key', label: 'Set Key...', onClick: setKeySelected },
    { action: 'match-tempo', label: 'Match Project Tempo', onClick: matchTempo },
    { action: 'transpose', label: 'Transpose...', onClick: transpose },
    { action: 'stems', label: 'Split to Stems...', onClick: splitToStems },
  ]);

  // Key overrides follow undo/redo of "Set clip key" (resyncKeyOverrides).
  keyStates = clipKeyStates(doc.tracks);
  subscribe('applied', ({ reason } = {}) => {
    if (reason === 'history') resyncKeyOverrides();
    else keyStates = clipKeyStates(doc.tracks);
  });
  subscribe('change', (e) => { if (!e?.live) keyStates = clipKeyStates(doc.tracks); });

  // Warning tints follow the project tempo and key.
  let lastBpm = doc.bpm;
  subscribe('change', () => {
    if (doc.bpm !== lastBpm) {
      lastBpm = doc.bpm;
      refreshBadges();
    }
  });
  for (const id of ['select-key-note', 'select-key-scale']) {
    document.getElementById(id)?.addEventListener('change', refreshBadges);
  }
}
