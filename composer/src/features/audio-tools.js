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
import { setClipDecorator, requestDraw, getSelectedClip, getSelectedClips, getRenderVersion, hitTest } from '../engine.js';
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
  const from = { loop: ' (from loop length)', generator: ' (from the generator)' }[meta.bpmSource] || '';
  if (meta.bpm) bits.push(`${formatBpm(meta.bpm)} BPM${from}`);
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
    b.title = `${keyDescription(meta)}\nClick (or K on the focused row) to correct the key`;
    b.setAttribute('aria-label', `${keyDescription(meta)}. Correct the key`);
    b.draggable = false;
    b.tabIndex = -1; // the row is the keyboard target (K): the list stays one Tab stop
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
    ...(['manual', 'generator'].includes(a.key_source) ? { keySource: a.key_source } : {}),
  };
}

/** Analyze the selected clips' files (each file once) and update every clip of them in one step. */
async function analyzeSelected() {
  const files = [...new Set(getSelectedClips().map((c) => c.filename))];
  if (!files.length) return toast('Click a clip first', 'warning');
  const found = new Map();
  const failed = [];
  for (const filename of files) {
    try {
      const analysis = await analyzeFile(filename);
      const meta = metaFromAnalysis(analysis);
      libraryMeta.set(filename, { ...(libraryMeta.get(filename) || {}), ...meta, lufs: analysis.lufs });
      found.set(filename, { meta, lufs: analysis.lufs });
    } catch (err) {
      if (err.cancelled) return;
      if (!err.jobFailed) failed.push(`${clipName(filename)}: ${err.message}`);
    }
  }
  endGesture();
  let changed = false;
  for (const t of doc.tracks) {
    for (const c of t.clips) {
      const hit = found.get(c.filename);
      if (!hit) continue;
      c.meta = { ...(c.meta || {}), ...hit.meta };
      changed = true;
    }
  }
  if (changed) commit(found.size > 1 ? `Analyze ${found.size} clips` : 'Analyze clip');
  requestDraw();
  if (found.size === 1) {
    const [[filename, { meta, lufs }]] = [...found];
    const summary = [meta.bpm ? `${formatBpm(meta.bpm)} BPM` : 'no tempo', meta.key ? shortKey(meta.key) : 'no key'];
    if (lufs != null) summary.push(`${lufs} LUFS`);
    toast(`${clipName(filename)}: ${summary.join(' · ')}`, 'success', 5000);
  } else if (found.size > 1) {
    toast(`Analyzed ${found.size} files`, 'success', 3000);
  }
  if (failed.length) toast(`Analysis failed for ${failed.length}: ${failed.slice(0, 3).join('; ')}`, 'error', 8000);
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
 * Re-render a clip from its original file with the given total tempo/transposition (no
 * document writes yet): stretch on the server if needed and decode the result.
 */
async function prepareDerived(clip, { targetBpm, semitones, meta = {} }) {
  const plan = planRender(clip, { currentBpm: effectiveMeta(clip).bpm ?? null, targetBpm, semitones });
  let filename = plan.source;
  if (!plan.identity) {
    const res = await stretchClip(plan.source, {
      originalBpm: plan.sourceBpm, targetBpm: plan.sourceBpm ? plan.targetBpm : null, semitones: plan.semitones,
    });
    filename = res.output_filename;
  }
  return { clipId: clip.id, plan, filename, buffer: await loadAudioBuffer(filename), meta };
}

/** Swap a prepared render into its clip (same start and loop count; offset/length rescaled). */
function applyDerived({ clipId, plan, filename, buffer, meta }) {
  const live = findClip(clipId);
  if (!live) return false;
  Object.assign(live, rescaleClip(live, plan.ratio, buffer.duration, live.buffer?.duration ?? null));
  live.filename = filename;
  live.buffer = buffer;
  live.missing = false;
  live.meta = { ...(live.meta || {}), ...plan.meta, ...meta };
  return true;
}

/**
 * Render every `{clip, opts}` (one after another, so the server isn't flooded) and apply all
 * of them in ONE commit. Nothing is applied when the project changed meanwhile.
 * @returns {Promise<{applied: number, failed: string[]}>}
 */
async function renderDerivedMany(items, label) {
  const gen = documentGeneration();
  if (items.length > 1) toast(`${label}...`, 'info', 2000);
  const prepared = [];
  const failed = [];
  for (const { clip, opts } of items) {
    try {
      prepared.push(await prepareDerived(clip, opts));
    } catch (err) {
      if (err.cancelled) throw err;
      if (!err.jobFailed) failed.push(`${clipName(clip.filename)}: ${err.message}`);
    }
  }
  if (gen !== documentGeneration() || isRestoring()) {
    toast(`${label}: the project changed meanwhile, not applied`, 'warning');
    return { applied: 0, failed };
  }
  endGesture();
  let applied = 0;
  for (const p of prepared) if (applyDerived(p)) applied += 1;
  if (applied) commit(label);
  requestDraw();
  if (failed.length) toast(`${label}: ${failed.length} failed (${failed.slice(0, 3).join('; ')})`, 'error', 8000);
  return { applied, failed };
}

/** Stretch clips to the project tempo: the selection, or `clips` (e.g. every clip). One undo step. */
async function matchTempo(clips = getSelectedClips()) {
  const list = clips.filter((c) => !c.missing);
  if (!list.length) return toast(clips.length ? 'The clips are missing their audio' : 'Click a clip first', 'warning');
  try {
    const targets = [];
    let already = 0;
    let unknown = 0;
    for (const clip of list) {
      const bpm = await clipTempo(clip);
      if (!bpm) unknown += 1;
      else if (!bpmMismatch(bpm, doc.bpm, 0.01)) already += 1;
      else targets.push({ clip, bpm, opts: { targetBpm: doc.bpm, semitones: clip.meta?.semitones || 0 } });
    }
    if (!targets.length) {
      if (list.length === 1) return toast(unknown ? 'No tempo detected for this clip' : `Already at ${formatBpm(doc.bpm)} BPM`, unknown ? 'warning' : 'info');
      return toast(`Nothing to stretch: ${already} already at ${formatBpm(doc.bpm)} BPM${unknown ? `, ${unknown} without a tempo` : ''}`, 'info', 4000);
    }
    const label = targets.length === 1 ? 'Match project tempo' : `Match tempo (${targets.length} clips)`;
    const { applied } = await renderDerivedMany(targets, label);
    if (!applied) return;
    if (targets.length === 1) toast(`${formatBpm(targets[0].bpm)} → ${formatBpm(doc.bpm)} BPM`, 'success', 2500);
    else toast(`${applied} clip(s) stretched to ${formatBpm(doc.bpm)} BPM${already ? `, ${already} already there` : ''}${unknown ? `, ${unknown} without a tempo` : ''}`, 'success', 4000);
  } catch (err) {
    // Job failures (analysis or stretch run as jobs) are already toasted by the jobs panel.
    if (!err.cancelled && !err.jobFailed) toast(`Tempo match failed: ${err.message}`, 'error');
  }
}

/** Every clip in the project with audio: "Match All Clips to Project Tempo". */
function matchTempoAll() {
  return matchTempo(doc.tracks.flatMap((t) => t.clips));
}

/** Transpose the selected clips by the same number of semitones (one undo step). */
async function transpose() {
  const clips = getSelectedClips().filter((c) => !c.missing);
  if (!clips.length) return toast('Click a clip first', 'warning');
  const primary = getSelectedClip() && clips.includes(getSelectedClip()) ? getSelectedClip() : clips[0];
  const current = primary.meta?.semitones || 0;
  const anyShifted = clips.some((c) => c.meta?.semitones);
  const options = [];
  for (let n = 12; n >= -12; n--) if (n !== 0) options.push(n > 0 ? `+${n}` : `${n}`);
  if (anyShifted) options.push('Reset to original pitch');
  const key = effectiveMeta(primary).key;
  const what = clips.length > 1 ? `${clips.length} clips` : (key ? `now ${shortKey(key)}${current ? `, ${current > 0 ? '+' : ''}${current} st` : ''}` : '');
  const choice = await dialogSelect(what ? `Transpose (${what})` : 'Transpose by semitones', options);
  if (!choice) return;
  const reset = choice.startsWith('Reset');
  const delta = reset ? 0 : parseInt(choice, 10);
  try {
    const items = clips
      .map((clip) => {
        const now = clip.meta?.semitones || 0;
        const d = reset ? -now : delta;
        if (d === 0) return null;
        const k = effectiveMeta(clip).key;
        const newKey = k ? transposeKey(k, d) : null;
        return { clip, opts: { targetBpm: effectiveMeta(clip).bpm ?? null, semitones: now + d, meta: newKey ? { key: newKey } : {} } };
      })
      .filter(Boolean);
    if (!items.length) return;
    const { applied } = await renderDerivedMany(items, items.length > 1 ? `Transpose ${items.length} clips` : 'Transpose clip');
    if (!applied) return;
    if (reset) toast(`Back to the original pitch (${applied} clip${applied > 1 ? 's' : ''})`, 'success', 2500);
    else {
      const newKey = items.length === 1 ? items[0].opts.meta.key : null;
      toast(`Transposed ${delta > 0 ? '+' : ''}${delta} st${newKey ? ` → ${shortKey(newKey)}` : ''}${applied > 1 ? ` (${applied} clips)` : ''}`, 'success', 2500);
    }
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
/** Commands for the action registry (command palette): the clip menu's audio tools, plus
 * "Match all clips to project tempo". */
export function audioToolCommands() {
  const hasSelection = () => getSelectedClips().length > 0 || 'Select clips first';
  const hasClips = () => doc.tracks.some((t) => t.clips.length) || 'The project has no clips';
  const group = 'Tempo & Key';
  return [
    { id: 'analyze', label: 'Analyze the selected clips (BPM / key)', group, enabled: hasSelection, keywords: 'tempo detect', run: analyzeSelected },
    { id: 'match-tempo', label: 'Match the selected clips to the project tempo', group, enabled: hasSelection, keywords: 'stretch bpm conform', run: () => matchTempo() },
    { id: 'match-tempo-all', label: 'Match all clips to the project tempo', group, enabled: hasClips, keywords: 'stretch bpm conform everything', run: matchTempoAll },
    { id: 'transpose', label: 'Transpose the selected clips...', group, enabled: hasSelection, keywords: 'pitch semitones key', run: transpose },
    { id: 'set-key', label: 'Set the key of the selected clip...', group, enabled: hasSelection, run: setKeySelected },
    { id: 'stems', label: 'Split the selected clip to stems...', group: 'AI', enabled: hasSelection, keywords: 'demucs vocals drums separate', run: splitToStems },
  ];
}

export function initAudioTools({ getProjectKey }) {
  projectKey = getProjectKey;
  setClipDecorator(drawClipBadge);
  setClipRowDecorator(decorateRow);
  wireTimelineKeyBadges();

  addContextMenuItems('clip', [
    { action: 'analyze', label: 'Analyze (BPM / key)', onClick: analyzeSelected },
    { action: 'set-key', label: 'Set Key...', onClick: setKeySelected },
    { action: 'match-tempo', label: 'Match Project Tempo', onClick: () => matchTempo() },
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
