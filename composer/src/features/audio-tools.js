/**
 * Audio tools on clips: BPM/key badges (timeline + library) and the clip context
 * menu actions Analyze, Match project tempo, Transpose and Split to stems.
 *
 * Badges read clip.meta (saved with the project) and fall back to the library's
 * cached analysis for the same file, which is display-only (no document edit).
 * Every document change made here is one undoable store commit.
 */
import { analyzeClip, stretchClip, splitStems, fetchStemPresets } from '../api.js';
import { trackJob } from './jobs.js';
import { addContextMenuItems } from '../context-menu.js';
import { setClipDecorator, requestDraw, getSelectedClip } from '../engine.js';
import { setClipRowDecorator } from '../sidebar.js';
import { doc, commit, subscribe, findClip, trackOfClip, createTrack } from '../store.js';
import { newId } from '../model/ids.js';
import { loadAudioBuffer } from '../audio/buffers.js';
import { toast, dialogSelect } from '../toast.js';
import { clipBadge, shortKey, formatBpm, transposeKey, bpmMismatch } from '../model/musickey.js';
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

function drawClipBadge(ctx, clip, { x, y, w }) {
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
    tx += widths[i] + gap;
  });
}

// ── Library badges ──────────────────────────────────────────────────────────

function describe(meta) {
  const bits = [];
  if (meta.bpm) bits.push(`${formatBpm(meta.bpm)} BPM${meta.bpmSource === 'loop' ? ' (from loop length)' : ''}`);
  if (meta.key) bits.push(`${meta.key}${meta.keyConfidence != null ? ` (confidence ${meta.keyConfidence})` : ''}`);
  if (meta.lufs != null) bits.push(`${meta.lufs} LUFS`);
  return bits.join(' · ');
}

function decorateRow(li, clip) {
  const meta = clip.meta || {};
  if (meta.bpm || meta.key) libraryMeta.set(clip.filename, meta);
  const badge = badgeFor(meta);
  if (!badge) return;
  const wrap = document.createElement('span');
  wrap.className = 'clip-badges';
  wrap.title = describe(meta);
  for (const [text, warn] of [[badge.bpmText, badge.bpmWarn], [badge.keyText, badge.keyWarn]]) {
    if (!text) continue;
    const b = document.createElement('span');
    b.className = warn ? 'clip-badge warn' : 'clip-badge';
    b.textContent = text;
    wrap.appendChild(b);
  }
  li.querySelector('.clip-meta')?.appendChild(wrap);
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
  };
}

async function analyzeSelected() {
  const clip = getSelectedClip();
  if (!clip) return toast('Click a clip first', 'warning');
  try {
    const analysis = await analyzeFile(clip.filename);
    const meta = metaFromAnalysis(analysis);
    libraryMeta.set(clip.filename, { ...(libraryMeta.get(clip.filename) || {}), ...meta, lufs: analysis.lufs });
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
  const live = findClip(clip.id);
  if (!live) return toast('The clip was removed meanwhile', 'warning');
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
    if (!err.cancelled) toast(`Tempo match failed: ${err.message}`, 'error');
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
    if (!err.cancelled) toast(`Transpose failed: ${err.message}`, 'error');
  }
}

// ── Stems ───────────────────────────────────────────────────────────────────

/**
 * One new track per stem right below the source track, each clip at the source clip's
 * start/offset/duration/loopCount (meta.stemOf = source file); the source track is muted.
 * One commit.
 */
async function placeStems(clipId, result) {
  const buffers = await Promise.all(result.stems.map((s) => loadAudioBuffer(s.filename)));
  const src = findClip(clipId);
  const srcTrack = trackOfClip(clipId);
  if (!src || !srcTrack) return toast('The source clip was removed meanwhile', 'warning');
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
  try {
    const res = await splitStems(clip.filename, preset.id);
    const result = res.status === 'done' ? res.result : await trackJob(res.job, { label: `Stems: ${name}` });
    await placeStems(clip.id, result);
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

  addContextMenuItems('clip', [
    { action: 'analyze', label: 'Analyze (BPM / key)', onClick: analyzeSelected },
    { action: 'match-tempo', label: 'Match Project Tempo', onClick: matchTempo },
    { action: 'transpose', label: 'Transpose...', onClick: transpose },
    { action: 'stems', label: 'Split to Stems...', onClick: splitToStems },
  ]);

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
