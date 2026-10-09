/**
 * Custom Canvas-based DAW timeline engine.
 * Supports multiple clips per track, drag/move, loop-extend, and Web Audio playback.
 */

import { toast, dialogPrompt } from './toast.js';
import { snapTime, timeToX as tbTimeToX, xToTime as tbXToTime, formatTime, rulerTickSeconds, barDuration } from './model/timebase.js';
import { clipLength, clipEnd, clipContains, contentEnd, resizeLoopCount } from './model/loop.js';
import { valueAt, insertPoint, deletePoint } from './model/automation.js';
import { computePeaks as computeChannelPeaks } from './model/peaks.js';
import { newId } from './model/ids.js';
import { TRACK_COLORS, FALLBACK_CLIP_BARS } from './model/project.js';
import { DEFAULT_TIME_SIGNATURE } from './model/timebase.js';
import { audioCtx } from './audio/context.js';
import { loadAudioBuffer, clearBufferCache } from './audio/buffers.js';

// ── State ────────────────────────────────────────────────────────────────────
// Document model (project format v2, see model/project.js):
//   track: { id, name, color, volume, pan, mute, solo, automation: [{time, value}], automationVisible, extra, clips[] }
//   clip:  { id, filename, startTime, offset, duration, loopCount, meta, extra }
// Runtime-only clip fields: trackId, buffer, peaks, missing.
let tracks = [];
let timeSignature = [...DEFAULT_TIME_SIGNATURE];
let loopRegion = null; // { start, end } | null
let restoring = false;

let pixelsPerSecond = 80;
let scrollX = 0;
let playheadTime = 0;
let isPlaying = false;
let playStartWallTime = 0;
let playStartOffset = 0;
let scheduledSources = [];
let animFrameId = null;

let snapToBpm = true;
let projectBpm = 120;
let masterVolume = 1;
let masterGain = null;

// Interaction state
let mode = 'cursor';  // 'cursor' | 'move' | 'select'
let selectedClip = null;
let selectedTrack = null;
let dragState = null;  // { type: 'move'|'resize'|'loop', clip, track, offsetX, originalStart, originalDuration }
let selectRegion = null; // { start, end }
let selectedAutomationPoint = null; // { trackId, pointIndex } or null
let hoveredAutomationPoint = null;  // { trackId, pointIndex } or null
let onSelectCallback = null;
let onChangeCallback = null;

// Layout constants
const TRACK_HEIGHT = 90;
const TRACK_HEADER_WIDTH = 160;
const TRACK_GAP = 2;
const RULER_HEIGHT = 28;
const CLIP_PADDING = 2;
const RESIZE_HANDLE_WIDTH = 8;
const AUTOMATION_LANE_HEIGHT = 40;

function getTrackHeight(track) {
  return TRACK_HEIGHT + (track.automationVisible ? AUTOMATION_LANE_HEIGHT : 0);
}

function trackYOffset(index) {
  let y = 0;
  for (let i = 0; i < index; i++) {
    y += getTrackHeight(tracks[i]) + TRACK_GAP;
  }
  return y;
}


// DOM elements
let container = null;
let canvas = null;
let ctx = null;
let headerCanvas = null;
let headerCtx = null;

// ── Audio Buffer Loading ─────────────────────────────────────────────────────
function computePeaks(buffer, samplesPerPixel = 512) {
  return computeChannelPeaks(buffer.getChannelData(0), samplesPerPixel);
}

// ── Snap ─────────────────────────────────────────────────────────────────────
function snap(time) {
  return snapTime(time, { enabled: snapToBpm, bpm: projectBpm });
}

// ── Track/Clip Management ────────────────────────────────────────────────────
export function addTrack(name) {
  const track = {
    id: newId(),
    name: name || `Track ${tracks.length + 1}`,
    color: TRACK_COLORS[(tracks.length) % TRACK_COLORS.length],
    volume: 1,
    pan: 0,
    mute: false,
    solo: false,
    automation: [],
    automationVisible: false,
    extra: {},
    clips: [],
  };
  tracks.push(track);
  notifyChange();
  draw();
  return track;
}

export async function addClipToTrack(trackId, filename, startTime = 0, meta = {}) {
  const track = tracks.find(t => t.id === trackId);
  if (!track) return null;

  try {
    const buffer = await loadAudioBuffer(filename);
    const peaks = computePeaks(buffer);
    const clip = {
      id: newId(),
      trackId,
      filename,
      startTime: snap(startTime),
      offset: 0,
      duration: buffer.duration,
      loopCount: 1,
      meta: { ...meta },
      extra: {},
      buffer,
      peaks,
    };
    track.clips.push(clip);
    notifyChange();
    draw();
    return clip;
  } catch (err) {
    toast(`Failed to load ${filename}: ${err.message}`, 'error');
    return null;
  }
}

export function removeClip(clipId) {
  for (const track of tracks) {
    const idx = track.clips.findIndex(c => c.id === clipId);
    if (idx !== -1) {
      track.clips.splice(idx, 1);
      if (selectedClip?.id === clipId) selectedClip = null;
      notifyChange();
      draw();
      return;
    }
  }
}

export function removeTrack(trackId) {
  const idx = tracks.findIndex(t => t.id === trackId);
  if (idx !== -1) {
    tracks.splice(idx, 1);
    if (selectedTrack?.id === trackId) selectedTrack = null;
    notifyChange();
    draw();
  }
}

export function duplicateClip(clipId) {
  for (const track of tracks) {
    const clip = track.clips.find(c => c.id === clipId);
    if (clip) {
      const newClip = {
        ...clip,
        meta: structuredClone(clip.meta || {}),
        extra: structuredClone(clip.extra || {}),
        id: newId(),
        startTime: snap(clipEnd(clip)),
      };
      track.clips.push(newClip);
      selectedClip = newClip;
      notifyChange();
      draw();
      return newClip;
    }
  }
  return null;
}

export function moveClipToTrack(clipId, newTrackId) {
  let clip = null;
  for (const track of tracks) {
    const idx = track.clips.findIndex(c => c.id === clipId);
    if (idx !== -1) {
      clip = track.clips.splice(idx, 1)[0];
      break;
    }
  }
  if (clip) {
    const newTrack = tracks.find(t => t.id === newTrackId);
    if (newTrack) {
      clip.trackId = newTrackId;
      newTrack.clips.push(clip);
      notifyChange();
      draw();
    }
  }
}

// ── Getters / Setters ────────────────────────────────────────────────────────
export function getTracks() { return tracks; }
export function getSelectedClip() { return selectedClip; }
export function getSelectedTrack() { return selectedTrack; }

export function setMode(m) { mode = m; selectedAutomationPoint = null; hoveredAutomationPoint = null; draw(); }
export function setSnapBpm(enabled) { snapToBpm = enabled; }
export function setProjectBpm(bpm) { projectBpm = bpm; draw(); }
export function getProjectBpm() { return projectBpm; }
export function setTimeSignature(ts) { timeSignature = [...ts]; draw(); }
export function getTimeSignature() { return [...timeSignature]; }
export function getMasterVolume() { return masterVolume; }
export function getLoopRegion() { return loopRegion; }
export function isRestoring() { return restoring; }
export function setMasterVolume(v) { masterVolume = v; if (masterGain) masterGain.gain.value = v; }
export function getIsPlaying() { return isPlaying; }
export function setOnSelect(cb) { onSelectCallback = cb; }
export function setOnChange(cb) { onChangeCallback = cb; }

export function deleteSelectedAutomationPoint() {
  if (!selectedAutomationPoint) return false;
  const track = tracks.find(t => t.id === selectedAutomationPoint.trackId);
  if (track) {
    deletePoint(track.automation, selectedAutomationPoint.pointIndex);
    selectedAutomationPoint = null;
    notifyChange();
    draw();
    return true;
  }
  return false;
}

export function clearAutomationSelection() {
  selectedAutomationPoint = null;
  hoveredAutomationPoint = null;
  draw();
}

export function zoomIn() {
  pixelsPerSecond = Math.min(400, pixelsPerSecond * 1.3);
  draw();
}
export function zoomOut() {
  pixelsPerSecond = Math.max(10, pixelsPerSecond / 1.3);
  draw();
}

// ── Serialization (for autosave/restore) ─────────────────────────────────────
export function getPixelsPerSecond() { return pixelsPerSecond; }
export function setPixelsPerSecond(pps) { pixelsPerSecond = pps; draw(); }
export function getScrollX() { return scrollX; }
export function setScrollX(x) { scrollX = Math.max(0, x); draw(); }
export function getCanvasWidth() { return canvas ? canvas.clientWidth : 800; }
export function getTrackHeaderWidth() { return TRACK_HEADER_WIDTH; }

export function getTotalDuration() {
  return Math.max(10, contentEnd(tracks)); // minimum 10s
}

/**
 * Engine-owned part of the document (project v2 minus name/generationOpts/extras).
 * Tracks and clips are the live objects; serializeProject() strips runtime fields.
 */
export function getState() {
  return {
    bpm: projectBpm,
    timeSignature: [...timeSignature],
    masterVolume,
    loopRegion: loopRegion ? { ...loopRegion } : null,
    tracks,
  };
}

function fallbackDuration() {
  return FALLBACK_CLIP_BARS * barDuration(projectBpm, timeSignature);
}

/**
 * Replace the document with `doc` (output of deserializeProject).
 * Clips whose audio cannot be loaded are kept, flagged `missing`, drawn as placeholders
 * and skipped by playback; they are saved unchanged.
 * @returns {Promise<{missing: string[]}>}
 */
export async function restoreState(doc) {
  restoring = true;
  try {
    if (isPlaying) stopPlayback();
    projectBpm = doc.bpm ?? projectBpm;
    timeSignature = [...(doc.timeSignature || DEFAULT_TIME_SIGNATURE)];
    masterVolume = doc.masterVolume ?? 1;
    loopRegion = doc.loopRegion ? { ...doc.loopRegion } : null;
    selectedClip = null;
    selectedTrack = null;
    selectedAutomationPoint = null;
    hoveredAutomationPoint = null;
    selectRegion = null;
    dragState = null;

    const next = (doc.tracks || []).map(t => ({
      ...t,
      automation: (t.automation || []).map(p => ({ ...p })),
      extra: { ...(t.extra || {}) },
      clips: (t.clips || []).map(c => ({
        ...c, meta: { ...(c.meta || {}) }, extra: { ...(c.extra || {}) }, trackId: t.id,
      })),
    }));

    const files = [...new Set(next.flatMap(t => t.clips.map(c => c.filename)))];
    const results = await Promise.allSettled(files.map(f => loadAudioBuffer(f)));
    const buffers = new Map();
    const missing = [];
    files.forEach((f, i) => {
      if (results[i].status === 'fulfilled') buffers.set(f, results[i].value);
      else missing.push(f);
    });

    for (const t of next) {
      for (const c of t.clips) {
        const buffer = buffers.get(c.filename);
        if (buffer) {
          const available = Math.max(0, buffer.duration - (c.offset || 0));
          if (!(c.duration > 0) || c.duration > available + 1e-3) c.duration = available;
          c.buffer = buffer;
          c.peaks = computePeaks(buffer);
          c.missing = false;
        } else {
          if (!(c.duration > 0)) c.duration = fallbackDuration();
          c.buffer = null;
          c.peaks = null;
          c.missing = true;
        }
      }
    }
    tracks = next;
    draw();
    return { missing };
  } finally {
    restoring = false;
  }
}

/** New project: empty document and a cold buffer cache. */
export function clearProject() {
  if (isPlaying) stopPlayback();
  tracks = [];
  loopRegion = null;
  timeSignature = [...DEFAULT_TIME_SIGNATURE];
  selectedClip = null;
  selectedTrack = null;
  selectedAutomationPoint = null;
  selectRegion = null;
  playheadTime = 0;
  scrollX = 0;
  clearBufferCache();
  notifyChange();
  draw();
}

function notifyChange() {
  if (onChangeCallback) onChangeCallback();
}

// ── Playback (Web Audio API) ─────────────────────────────────────────────────
export function play(fromTime) {
  if (isPlaying) stopPlayback();
  audioCtx.resume();

  masterGain = audioCtx.createGain();
  masterGain.gain.value = masterVolume;
  masterGain.connect(audioCtx.destination);

  const anySolo = tracks.some(t => t.solo);
  const startFrom = fromTime ?? playheadTime;

  for (const track of tracks) {
    if (track.mute) continue;
    if (anySolo && !track.solo) continue;

    const trackGain = audioCtx.createGain();
    const autoPoints = track.automation;
    if (autoPoints.length > 0) {
      const startValue = valueAt(autoPoints, startFrom);
      trackGain.gain.setValueAtTime(startValue, audioCtx.currentTime);
      for (const point of autoPoints) {
        if (point.time > startFrom) {
          const when = audioCtx.currentTime + (point.time - startFrom);
          trackGain.gain.linearRampToValueAtTime(point.value, when);
        }
      }
    } else {
      trackGain.gain.setValueAtTime(track.volume, audioCtx.currentTime);
    }
    trackGain.connect(masterGain);

    for (const clip of track.clips) {
      if (clip.missing || !clip.buffer) continue;
      const end = clipEnd(clip);
      if (end <= startFrom) continue;

      // Schedule enough full/partial loops to fill totalDuration
      const fullLoops = Math.ceil(clip.loopCount);
      for (let loop = 0; loop < fullLoops; loop++) {
        const loopStart = clip.startTime + loop * clip.duration;
        // Don't play past the total clip end
        const loopEnd = Math.min(loopStart + clip.duration, end);
        const loopDur = loopEnd - loopStart;

        if (loopEnd <= startFrom || loopDur <= 0) continue;

        const source = audioCtx.createBufferSource();
        source.buffer = clip.buffer;
        source.connect(trackGain);

        const offset = Math.max(0, startFrom - loopStart);
        const when = Math.max(0, loopStart - startFrom);

        source.start(audioCtx.currentTime + when, offset, loopDur - offset);
        scheduledSources.push(source);
      }
    }
  }

  isPlaying = true;
  playStartWallTime = audioCtx.currentTime;
  playStartOffset = startFrom;
  animFrameId = requestAnimationFrame(updatePlayhead);
}

function updatePlayhead() {
  if (!isPlaying) return;
  playheadTime = playStartOffset + (audioCtx.currentTime - playStartWallTime);
  draw();
  animFrameId = requestAnimationFrame(updatePlayhead);
}

export function stopPlayback() {
  isPlaying = false;
  if (animFrameId) cancelAnimationFrame(animFrameId);
  for (const src of scheduledSources) {
    try { src.stop(); } catch {}
  }
  scheduledSources = [];
  if (masterGain) { masterGain.disconnect(); masterGain = null; }
  draw();
}

export function seek(time) {
  playheadTime = Math.max(0, time);
  if (isPlaying) {
    stopPlayback();
    play(playheadTime);
  } else {
    draw();
  }
}

// ── Drawing ──────────────────────────────────────────────────────────────────
function viewport() {
  return { pixelsPerSecond, scrollX, headerWidth: TRACK_HEADER_WIDTH };
}

function timeToX(time) {
  return tbTimeToX(time, viewport());
}

function xToTime(x) {
  return tbXToTime(x, viewport());
}

function trackAtY(y) {
  const ty = y - RULER_HEIGHT;
  if (ty < 0) return { track: null, index: -1, relY: 0, inAutomationLane: false };
  let cumY = 0;
  for (let i = 0; i < tracks.length; i++) {
    const h = getTrackHeight(tracks[i]);
    if (ty < cumY + h) {
      const relY = ty - cumY;
      const inAutomationLane = relY >= TRACK_HEIGHT && tracks[i].automationVisible;
      return { track: tracks[i], index: i, relY, inAutomationLane };
    }
    cumY += h + TRACK_GAP;
  }
  return { track: null, index: tracks.length, relY: 0, inAutomationLane: false };
}

function clipAtPos(x, y) {
  const { track, inAutomationLane } = trackAtY(y);
  if (!track || inAutomationLane) return null;
  const time = xToTime(x);
  for (const clip of track.clips) {
    if (clipContains(clip, time)) return clip;
  }
  return null;
}

function draw() {
  if (!canvas || !ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const dpr = window.devicePixelRatio || 1;
  const displayW = w / dpr;
  const displayH = h / dpr;

  ctx.clearRect(0, 0, displayW, displayH);

  // Ruler
  drawRuler(displayW);

  // Tracks
  for (let i = 0; i < tracks.length; i++) {
    drawTrack(tracks[i], i, displayW);
  }

  // "Add Track" drop zone
  const addTrackY = RULER_HEIGHT + trackYOffset(tracks.length);
  ctx.fillStyle = '#111';
  ctx.globalAlpha = 0.3;
  ctx.fillRect(TRACK_HEADER_WIDTH, addTrackY, displayW - TRACK_HEADER_WIDTH, TRACK_HEIGHT);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#555';
  ctx.font = '12px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Drop clip here to add new track', displayW / 2 + TRACK_HEADER_WIDTH / 2, addTrackY + TRACK_HEIGHT / 2 + 4);

  // Select region
  if (selectRegion && selectRegion.end > selectRegion.start) {
    const x1 = timeToX(selectRegion.start);
    const x2 = timeToX(selectRegion.end);
    ctx.fillStyle = 'rgba(76, 175, 130, 0.15)';
    ctx.fillRect(x1, RULER_HEIGHT, x2 - x1, displayH - RULER_HEIGHT);
    ctx.strokeStyle = '#4caf82';
    ctx.lineWidth = 1;
    ctx.strokeRect(x1, RULER_HEIGHT, x2 - x1, displayH - RULER_HEIGHT);
  }

  // Playhead
  const phX = timeToX(playheadTime);
  if (phX >= TRACK_HEADER_WIDTH && phX <= displayW) {
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(phX, 0);
    ctx.lineTo(phX, displayH);
    ctx.stroke();
    // Triangle
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.moveTo(phX - 5, 0);
    ctx.lineTo(phX + 5, 0);
    ctx.lineTo(phX, 8);
    ctx.fill();
  }
}

function drawRuler(displayW) {
  ctx.fillStyle = '#0d0d1a';
  ctx.fillRect(0, 0, displayW, RULER_HEIGHT);

  ctx.strokeStyle = '#333';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, RULER_HEIGHT);
  ctx.lineTo(displayW, RULER_HEIGHT);
  ctx.stroke();

  ctx.fillStyle = '#888';
  ctx.font = '10px sans-serif';
  ctx.textAlign = 'center';

  // Draw time markers
  const secPerTick = rulerTickSeconds(pixelsPerSecond);
  const startTime = Math.floor(xToTime(TRACK_HEADER_WIDTH) / secPerTick) * secPerTick;
  const endTime = xToTime(displayW);

  for (let t = Math.max(0, startTime); t <= endTime; t += secPerTick) {
    const x = timeToX(t);
    if (x < TRACK_HEADER_WIDTH) continue;
    ctx.beginPath();
    ctx.moveTo(x, RULER_HEIGHT - 8);
    ctx.lineTo(x, RULER_HEIGHT);
    ctx.stroke();

    ctx.fillText(formatTime(t), x, RULER_HEIGHT - 12);
  }

  // BPM bar markers
  if (projectBpm) {
    const barDur = barDuration(projectBpm);
    const startBar = Math.floor(xToTime(TRACK_HEADER_WIDTH) / barDur);
    const endBar = Math.ceil(endTime / barDur);
    ctx.strokeStyle = '#444';
    for (let b = Math.max(0, startBar); b <= endBar; b++) {
      const x = timeToX(b * barDur);
      if (x < TRACK_HEADER_WIDTH) continue;
      ctx.beginPath();
      ctx.moveTo(x, RULER_HEIGHT);
      ctx.lineTo(x, RULER_HEIGHT + trackYOffset(tracks.length));
      ctx.stroke();
    }
  }
}

function drawTrack(track, index, displayW) {
  const y = RULER_HEIGHT + trackYOffset(index);

  // Track header background
  ctx.fillStyle = track === selectedTrack ? '#1e2a4a' : '#111828';
  ctx.fillRect(0, y, TRACK_HEADER_WIDTH, TRACK_HEIGHT);

  // Track color bar
  ctx.fillStyle = track.color;
  ctx.fillRect(0, y, 4, TRACK_HEIGHT);

  // Track name
  ctx.fillStyle = track.mute ? '#555' : '#ccc';
  ctx.font = 'bold 11px sans-serif';
  ctx.textAlign = 'left';
  const displayName = track.name.length > 16 ? track.name.slice(0, 14) + '...' : track.name;
  ctx.fillText(displayName, 10, y + 16);

  // Mute/Solo indicators
  ctx.font = '9px sans-serif';
  ctx.fillStyle = track.mute ? '#e94560' : '#555';
  ctx.fillText('M', 10, y + 32);
  ctx.fillStyle = track.solo ? '#4caf82' : '#555';
  ctx.fillText('S', 24, y + 32);

  // Volume bar
  ctx.fillStyle = '#333';
  ctx.fillRect(10, y + 38, TRACK_HEADER_WIDTH - 20, 4);
  ctx.fillStyle = track.color;
  ctx.fillRect(10, y + 38, (TRACK_HEADER_WIDTH - 20) * track.volume, 4);

  // Automation toggle
  const autoToggle = track.automationVisible ? '\u25BC' : '\u25B8';
  ctx.fillStyle = '#666';
  ctx.font = '10px sans-serif';
  ctx.fillText(autoToggle, 10, y + 58);
  ctx.fillStyle = '#555';
  ctx.font = '8px sans-serif';
  ctx.fillText('Auto', 22, y + 58);
  if (track.automation.length > 0) {
    ctx.fillStyle = '#4caf82';
    ctx.beginPath();
    ctx.arc(55, y + 55, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  // Track body background
  ctx.fillStyle = '#0d0d1a';
  ctx.fillRect(TRACK_HEADER_WIDTH, y, displayW - TRACK_HEADER_WIDTH, TRACK_HEIGHT);

  // Draw clips
  for (const clip of track.clips) {
    drawClip(clip, track, y);
  }

  // Automation lane (when expanded)
  if (track.automationVisible) {
    const autoY = y + TRACK_HEIGHT;
    ctx.strokeStyle = '#333';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, autoY);
    ctx.lineTo(displayW, autoY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, autoY, TRACK_HEADER_WIDTH, AUTOMATION_LANE_HEIGHT);
    ctx.fillStyle = '#4dabf7';
    ctx.font = '9px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('VOL', 10, autoY + 14);
    ctx.fillStyle = '#555';
    ctx.font = '8px sans-serif';
    ctx.fillText('100%', 10, autoY + 26);
    ctx.fillText('0%', 10, autoY + AUTOMATION_LANE_HEIGHT - 2);

    ctx.fillStyle = '#0a0f1a';
    ctx.fillRect(TRACK_HEADER_WIDTH, autoY, displayW - TRACK_HEADER_WIDTH, AUTOMATION_LANE_HEIGHT);

    drawAutomationEnvelope(track, autoY, displayW);
  }

  // Track bottom border (dynamic height)
  ctx.strokeStyle = '#222';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, y + getTrackHeight(track));
  ctx.lineTo(displayW, y + getTrackHeight(track));
  ctx.stroke();
}

function drawClip(clip, track, trackY) {
  const x1 = timeToX(clip.startTime);
  const x2 = timeToX(clipEnd(clip));
  const clipW = x2 - x1;
  if (clipW < 1) return;

  const isSelected = selectedClip?.id === clip.id;
  const clipY = trackY + CLIP_PADDING;
  const clipH = TRACK_HEIGHT - CLIP_PADDING * 2;

  if (clip.missing) {
    drawMissingClip(clip, x1, clipY, clipW, clipH, isSelected);
    return;
  }

  // Clip background
  ctx.fillStyle = isSelected ? '#1e3a5f' : '#141e30';
  ctx.fillRect(x1, clipY, clipW, clipH);

  // Clip border
  ctx.strokeStyle = isSelected ? '#4dabf7' : track.color;
  ctx.lineWidth = isSelected ? 2 : 1;
  ctx.strokeRect(x1, clipY, clipW, clipH);

  // Draw waveform for each loop iteration
  if (clip.peaks) {
    const oneDurPx = clip.duration * pixelsPerSecond;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x1, clipY, clipW, clipH);
    ctx.clip();

    const loopIterations = Math.ceil(clip.loopCount);
    for (let loop = 0; loop < loopIterations; loop++) {
      const loopX = x1 + loop * oneDurPx;

      // Loop divider line (after first)
      if (loop > 0) {
        ctx.strokeStyle = 'rgba(255,255,255,0.2)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(loopX, clipY);
        ctx.lineTo(loopX, clipY + clipH);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Draw waveform
      const peaksPerPixel = clip.peaks.length / 2 / oneDurPx;
      ctx.fillStyle = track.color;
      ctx.globalAlpha = loop === 0 ? 0.8 : 0.5;
      const mid = clipY + clipH / 2;
      const halfH = clipH / 2 - 4;

      for (let px = 0; px < oneDurPx && (loopX + px) < x2; px++) {
        const peakIdx = Math.floor(px * peaksPerPixel);
        if (peakIdx * 2 + 1 >= clip.peaks.length) break;
        const min = clip.peaks[peakIdx * 2];
        const max = clip.peaks[peakIdx * 2 + 1];
        const drawX = loopX + px;
        ctx.fillRect(drawX, mid + min * halfH, 1, (max - min) * halfH);
      }
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  // Right edge resize/loop handle
  ctx.fillStyle = isSelected ? '#4dabf7' : 'rgba(255,255,255,0.3)';
  ctx.fillRect(x2 - RESIZE_HANDLE_WIDTH, clipY, RESIZE_HANDLE_WIDTH, clipH);

  // Clip name
  if (clipW > 40) {
    ctx.fillStyle = '#ddd';
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'left';
    const name = clip.filename.replace('.wav', '');
    const maxChars = Math.floor((clipW - 10) / 6);
    const displayName = name.length > maxChars ? name.slice(0, maxChars - 2) + '..' : name;
    ctx.fillText(displayName, x1 + 4, clipY + 12);
  }
}

/** Placeholder for a clip whose audio file could not be loaded: red hatching + filename. */
function drawMissingClip(clip, x1, y, w, h, isSelected) {
  ctx.save();
  ctx.fillStyle = '#2a0d14';
  ctx.fillRect(x1, y, w, h);
  ctx.beginPath();
  ctx.rect(x1, y, w, h);
  ctx.clip();
  ctx.strokeStyle = 'rgba(233, 69, 96, 0.45)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let hx = x1 - h; hx < x1 + w; hx += 10) {
    ctx.moveTo(hx, y + h);
    ctx.lineTo(hx + h, y);
  }
  ctx.stroke();
  ctx.fillStyle = '#ffb3c0';
  ctx.font = 'bold 10px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('MISSING', x1 + 4, y + 12);
  ctx.font = '10px sans-serif';
  ctx.fillText(clip.filename, x1 + 4, y + 26);
  ctx.restore();
  ctx.strokeStyle = isSelected ? '#4dabf7' : '#e94560';
  ctx.lineWidth = isSelected ? 2 : 1;
  ctx.strokeRect(x1, y, w, h);
}

function drawAutomationEnvelope(track, autoY, displayW) {
  const points = track.automation;
  const laneTop = autoY + 2;
  const laneBottom = autoY + AUTOMATION_LANE_HEIGHT - 2;
  const laneH = laneBottom - laneTop;

  function valueToY(val) {
    return laneBottom - val * laneH;
  }

  if (points.length === 0) {
    ctx.fillStyle = '#444';
    ctx.font = '9px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Click to add points (Move mode)', (TRACK_HEADER_WIDTH + displayW) / 2, autoY + AUTOMATION_LANE_HEIGHT / 2 + 3);
    ctx.textAlign = 'left';
    return;
  }

  ctx.beginPath();
  const startX = Math.max(TRACK_HEADER_WIDTH, timeToX(0));
  ctx.moveTo(startX, laneBottom);
  if (points[0].time > 0) {
    ctx.lineTo(startX, valueToY(points[0].value));
  }
  for (const p of points) {
    ctx.lineTo(timeToX(p.time), valueToY(p.value));
  }
  ctx.lineTo(displayW, valueToY(points[points.length - 1].value));
  ctx.lineTo(displayW, laneBottom);
  ctx.closePath();
  ctx.fillStyle = 'rgba(76, 175, 130, 0.1)';
  ctx.fill();

  ctx.beginPath();
  if (points[0].time > 0) {
    ctx.moveTo(startX, valueToY(points[0].value));
  } else {
    ctx.moveTo(timeToX(points[0].time), valueToY(points[0].value));
  }
  for (const p of points) {
    ctx.lineTo(timeToX(p.time), valueToY(p.value));
  }
  ctx.lineTo(displayW, valueToY(points[points.length - 1].value));
  ctx.strokeStyle = '#4caf82';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const px = timeToX(p.time);
    const py = valueToY(p.value);
    const isSelected = selectedAutomationPoint?.trackId === track.id && selectedAutomationPoint?.pointIndex === i;
    const isHovered = hoveredAutomationPoint?.trackId === track.id && hoveredAutomationPoint?.pointIndex === i;
    const radius = (isHovered || isSelected) ? 6 : 4;

    ctx.beginPath();
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    ctx.fillStyle = isHovered ? '#5fc98e' : '#4caf82';
    ctx.fill();

    if (isSelected) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    if (isHovered || (dragState?.type === 'automation' && dragState.trackId === track.id && dragState.pointIndex === i)) {
      ctx.fillStyle = '#ddd';
      ctx.font = '9px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.round(p.value * 100)}%`, px, py - 10);
      ctx.textAlign = 'left';
    }
  }
}

function automationPointAtPos(x, y) {
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i];
    if (!track.automationVisible || track.automation.length === 0) continue;
    const trackY = RULER_HEIGHT + trackYOffset(i);
    const autoY = trackY + TRACK_HEIGHT;
    const laneTop = autoY + 2;
    const laneBottom = autoY + AUTOMATION_LANE_HEIGHT - 2;
    const laneH = laneBottom - laneTop;

    for (let j = 0; j < track.automation.length; j++) {
      const p = track.automation[j];
      const px = timeToX(p.time);
      const py = laneBottom - p.value * laneH;
      const dist = Math.sqrt((x - px) ** 2 + (y - py) ** 2);
      if (dist <= 8) {
        return { track, trackIndex: i, pointIndex: j, point: p };
      }
    }
  }
  return null;
}

// ── Mouse Interaction ────────────────────────────────────────────────────────
function setupInteraction() {
  canvas.addEventListener('mousedown', onMouseDown);
  canvas.addEventListener('mousemove', onMouseMove);
  canvas.addEventListener('mouseup', onMouseUp);
  canvas.addEventListener('dblclick', onDblClick);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('wheel', onWheel, { passive: false });

  // Drag & drop from sidebar
  canvas.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  canvas.addEventListener('drop', onDrop);
}

function getCanvasPos(e) {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  return {
    x: (e.clientX - rect.left),
    y: (e.clientY - rect.top),
  };
}

function onMouseDown(e) {
  const pos = getCanvasPos(e);

  // Track header clicks (mute/solo/volume)
  if (pos.x < TRACK_HEADER_WIDTH) {
    const { track, relY } = trackAtY(pos.y);
    if (track) {
      if (relY >= 24 && relY <= 36 && pos.x >= 10 && pos.x < 20) {
        track.mute = !track.mute;
        notifyChange();
        draw();
      } else if (relY >= 24 && relY <= 36 && pos.x >= 24 && pos.x < 40) {
        track.solo = !track.solo;
        notifyChange();
        draw();
      } else if (relY >= 36 && relY <= 44) {
        // Volume
        track.volume = Math.max(0, Math.min(1, (pos.x - 10) / (TRACK_HEADER_WIDTH - 20)));
        notifyChange();
        draw();
      }
      if (relY >= 48 && relY <= 65 && pos.x < 60) {
        track.automationVisible = !track.automationVisible;
        notifyChange();
        draw();
        return;
      }
      selectedTrack = track;
    }
    return;
  }

  // Ruler click = seek
  if (pos.y < RULER_HEIGHT) {
    const time = xToTime(pos.x);
    seek(time);
    if (mode === 'select') {
      selectRegion = { start: time, end: time };
    }
    return;
  }

  // Automation point interaction (Move mode)
  if (mode === 'move') {
    const autoHit = automationPointAtPos(pos.x, pos.y);
    if (autoHit) {
      if (e.button === 2) {
        deletePoint(autoHit.track.automation, autoHit.pointIndex);
        if (selectedAutomationPoint?.trackId === autoHit.track.id && selectedAutomationPoint?.pointIndex === autoHit.pointIndex) {
          selectedAutomationPoint = null;
        }
        notifyChange();
        draw();
        return;
      }
      selectedAutomationPoint = { trackId: autoHit.track.id, pointIndex: autoHit.pointIndex };
      selectedClip = null;
      dragState = {
        type: 'automation',
        trackId: autoHit.track.id,
        pointIndex: autoHit.pointIndex,
      };
      draw();
      return;
    }

    const { track: clickTrack, inAutomationLane } = trackAtY(pos.y);
    if (clickTrack && inAutomationLane) {
      const time = snap(xToTime(pos.x));
      const trackY = RULER_HEIGHT + trackYOffset(tracks.indexOf(clickTrack));
      const autoY = trackY + TRACK_HEIGHT;
      const laneTop = autoY + 2;
      const laneBottom = autoY + AUTOMATION_LANE_HEIGHT - 2;
      const value = Math.max(0, Math.min(1, (laneBottom - pos.y) / (laneBottom - laneTop)));

      const newIdx = insertPoint(clickTrack.automation, time, value);
      selectedAutomationPoint = { trackId: clickTrack.id, pointIndex: newIdx };
      selectedClip = null;
      notifyChange();
      draw();
      return;
    }
  }

  // Clear automation selection when clicking elsewhere
  if (selectedAutomationPoint) {
    const { inAutomationLane } = trackAtY(pos.y);
    if (!inAutomationLane) {
      selectedAutomationPoint = null;
    }
  }

  const clip = clipAtPos(pos.x, pos.y);
  const { track } = trackAtY(pos.y);

  if (mode === 'cursor') {
    const time = xToTime(pos.x);
    seek(time);
    selectedClip = clip;
    selectedTrack = track;
    draw();
  } else if (mode === 'move') {
    if (clip) {
      selectedClip = clip;
      selectedTrack = track;

      // Check if clicking on resize handle (right edge)
      const clipEndX = timeToX(clipEnd(clip));
      if (pos.x >= clipEndX - RESIZE_HANDLE_WIDTH && pos.x <= clipEndX) {
        dragState = {
          type: 'loop',
          clip,
          track,
          originalLoopCount: clip.loopCount,
          startX: pos.x,
        };
      } else {
        dragState = {
          type: 'move',
          clip,
          track,
          offsetX: pos.x - timeToX(clip.startTime),
          originalStart: clip.startTime,
          originalTrack: track,
        };
      }
      draw();
    } else {
      selectedClip = null;
      selectedTrack = track;
      draw();
    }
  } else if (mode === 'select') {
    const time = xToTime(pos.x);
    selectRegion = { start: time, end: time };
    selectedClip = clip;
    selectedTrack = track;
    draw();
  }
}

function onMouseMove(e) {
  const pos = getCanvasPos(e);

  if (dragState) {
    if (dragState.type === 'move') {
      const newTime = xToTime(pos.x - dragState.offsetX);
      dragState.clip.startTime = snap(newTime);

      // Check if dragged to different track
      const { track: hoverTrack } = trackAtY(pos.y);
      if (hoverTrack && hoverTrack.id !== dragState.clip.trackId) {
        moveClipToTrack(dragState.clip.id, hoverTrack.id);
        dragState.track = hoverTrack;
      }

      draw();
    } else if (dragState.type === 'loop') {
      const deltaX = pos.x - dragState.startX;
      // Minimum 0.5s, no maximum — audio loops to fill
      dragState.clip.loopCount = resizeLoopCount(dragState.clip, dragState.originalLoopCount, deltaX / pixelsPerSecond);
      draw();
    } else if (dragState.type === 'automation') {
      const track = tracks.find(t => t.id === dragState.trackId);
      if (track) {
        const time = snap(xToTime(pos.x));
        const trackIdx = tracks.indexOf(track);
        const trackY = RULER_HEIGHT + trackYOffset(trackIdx);
        const autoY = trackY + TRACK_HEIGHT;
        const laneTop = autoY + 2;
        const laneBottom = autoY + AUTOMATION_LANE_HEIGHT - 2;
        const value = Math.max(0, Math.min(1, (laneBottom - pos.y) / (laneBottom - laneTop)));

        const pt = track.automation[dragState.pointIndex];
        pt.time = Math.max(0, time);
        pt.value = value;
        draw();
      }
    }
  } else if (selectRegion && mode === 'select') {
    selectRegion.end = xToTime(pos.x);
    draw();
  }

  // Cursor style and automation hover
  if (!dragState) {
    const autoHit = (mode === 'move') ? automationPointAtPos(pos.x, pos.y) : null;
    if (autoHit) {
      hoveredAutomationPoint = { trackId: autoHit.track.id, pointIndex: autoHit.pointIndex };
      canvas.style.cursor = 'pointer';
    } else {
      if (hoveredAutomationPoint) {
        hoveredAutomationPoint = null;
      }
      if (mode === 'move') {
        const clip = clipAtPos(pos.x, pos.y);
        if (clip) {
          const clipEndX = timeToX(clipEnd(clip));
          if (pos.x >= clipEndX - RESIZE_HANDLE_WIDTH && pos.x <= clipEndX) {
            canvas.style.cursor = 'ew-resize';
          } else {
            canvas.style.cursor = 'grab';
          }
        } else {
          const { inAutomationLane } = trackAtY(pos.y);
          canvas.style.cursor = inAutomationLane ? 'crosshair' : 'default';
        }
      } else {
        canvas.style.cursor = mode === 'cursor' ? 'default' : 'crosshair';
      }
    }
    draw();
  }
}

function onMouseUp(e) {
  if (dragState) {
    if (dragState.type === 'automation') {
      const track = tracks.find(t => t.id === dragState.trackId);
      if (track) {
        const point = track.automation[dragState.pointIndex];
        track.automation.sort((a, b) => a.time - b.time);
        const newIdx = track.automation.indexOf(point);
        if (selectedAutomationPoint?.trackId === track.id) {
          selectedAutomationPoint.pointIndex = newIdx;
        }
      }
    }
    notifyChange();
    dragState = null;
    draw();
  }
  if (selectRegion && mode === 'select') {
    if (selectRegion.end < selectRegion.start) {
      [selectRegion.start, selectRegion.end] = [selectRegion.end, selectRegion.start];
    }
    if (onSelectCallback && selectRegion.end > selectRegion.start) {
      onSelectCallback(selectRegion.start, selectRegion.end);
    }
  }
}

function onDblClick(e) {
  const pos = getCanvasPos(e);
  // Double-click track header to rename
  if (pos.x < TRACK_HEADER_WIDTH) {
    const { track } = trackAtY(pos.y);
    if (track) {
      dialogPrompt('Track name:', track.name).then(name => {
        if (name) { track.name = name; notifyChange(); draw(); }
      });
    }
  }
}

function onWheel(e) {
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    if (e.deltaY < 0) zoomIn();
    else zoomOut();
  } else {
    scrollX = Math.max(0, scrollX + e.deltaX + e.deltaY);
    draw();
  }
}

async function onDrop(e) {
  e.preventDefault();
  let clipData;
  try {
    clipData = JSON.parse(e.dataTransfer.getData('application/json'));
  } catch { return; }
  if (!clipData?.filename) return;

  const pos = getCanvasPos(e);
  const dropTime = Math.max(0, xToTime(pos.x));
  const { track, index } = trackAtY(pos.y);

  if (track) {
    // Drop on existing track
    await addClipToTrack(track.id, clipData.filename, dropTime);
    toast(`Added to ${track.name}`, 'success', 2000);
  } else if (index >= tracks.length) {
    // Drop below all tracks = new track
    const newTrack = addTrack(clipData.filename.replace('.wav', '').slice(0, 20));
    await addClipToTrack(newTrack.id, clipData.filename, dropTime);
    toast(`New track: ${newTrack.name}`, 'success', 2000);
  }
}

// ── Init ─────────────────────────────────────────────────────────────────────
export function initEngine(containerEl) {
  container = containerEl;

  // Create canvas
  canvas = document.createElement('canvas');
  canvas.id = 'timeline-canvas';
  container.innerHTML = '';
  container.appendChild(canvas);

  ctx = canvas.getContext('2d');

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const rect = container.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = Math.max(400, rect.height) * dpr;
    canvas.style.width = rect.width + 'px';
    canvas.style.height = Math.max(400, rect.height) + 'px';
    ctx.scale(dpr, dpr);
    draw();
  }

  new ResizeObserver(resize).observe(container);
  resize();

  setupInteraction();
}
