/**
 * Level meters: a post-fader peak meter in each track header (drawn on the timeline
 * overlay) and the master meter in the transport bar (peak with hold per channel, a clip
 * light that latches until clicked, and an approximate short-term loudness readout).
 *
 * Analysers are read at most 30 times a second from the overlay animation loop, into
 * buffers preallocated by audio/mixer.js; nothing is allocated per frame. Meters idle
 * (blank) while stopped. Math: model/meter.js.
 */
import { doc, subscribe } from '../store.js';
import * as player from '../audio/player.js';
import { audioCtx } from '../audio/context.js';
import {
  PeakMeter, ShortTermLoudness, peakOf, meanSquare, dbToFraction, formatLufs, pruneTrackMeters,
} from '../model/meter.js';
import { addOverlayListener, setTrackMeterPainter } from '../engine.js';

const INTERVAL_MS = 1000 / 30;
const LUFS_TEXT_MS = 500;
const GREEN_TO = dbToFraction(-12);
const YELLOW_TO = dbToFraction(-3);

const trackMeters = new Map();     // trackId -> PeakMeter
const masterL = new PeakMeter();
const masterR = new PeakMeter();
const loudness = new ShortTermLoudness(3);

let active = false;
let lastRead = 0;
let lastLufsText = 0;
let canvas = null;
let mctx = null;
let lufsEl = null;
let cssW = 0;
let cssH = 0;

function resetAll() {
  for (const m of trackMeters.values()) m.reset();
  masterL.reset();
  masterR.reset();
  loudness.reset();
}

/** Bar from `x` with segments green / yellow / red, plus a hold tick. */
function drawBar(c, m, x, y, w, h) {
  const f = dbToFraction(m.levelDb);
  if (f > 0) {
    c.fillStyle = '#40c057';
    c.fillRect(x, y, Math.min(f, GREEN_TO) * w, h);
    if (f > GREEN_TO) {
      c.fillStyle = '#fab005';
      c.fillRect(x + GREEN_TO * w, y, (Math.min(f, YELLOW_TO) - GREEN_TO) * w, h);
    }
    if (f > YELLOW_TO) {
      c.fillStyle = '#fa5252';
      c.fillRect(x + YELLOW_TO * w, y, (f - YELLOW_TO) * w, h);
    }
  }
  const hf = dbToFraction(m.holdDb);
  if (hf > 0) {
    c.fillStyle = hf > YELLOW_TO ? '#ff8787' : '#e0e0e0';
    c.fillRect(x + hf * w - 1, y, 2, h);
  }
}

function drawMaster() {
  if (!mctx) return;
  const ledW = 10;
  const barW = cssW - ledW - 3;
  const barH = (cssH - 3) / 2;
  mctx.clearRect(0, 0, cssW, cssH);
  mctx.fillStyle = '#0a0e1a';
  mctx.fillRect(0, 0, barW, cssH);
  if (active) {
    drawBar(mctx, masterL, 0, 1, barW, barH);
    drawBar(mctx, masterR, 0, 2 + barH, barW, barH);
  }
  const clipped = masterL.clipped || masterR.clipped;
  mctx.fillStyle = clipped ? '#fa5252' : '#2a3150';
  mctx.fillRect(cssW - ledW, 0, ledW, cssH);
  if (canvas) {
    const label = clipped ? 'Master level meter: clipped (click to reset)' : 'Master level meter';
    if (canvas.getAttribute('aria-label') !== label) canvas.setAttribute('aria-label', label);
  }
}

function readTap(tap) {
  tap.analysers[0].getFloatTimeDomainData(tap.bufs[0]);
  tap.analysers[1].getFloatTimeDomainData(tap.bufs[1]);
}

/**
 * Overlay-loop hook: read the analysers (≤ 30 fps). Returns true when the meters changed
 * and must be repainted (also once when playback starts or stops).
 */
function tick(now) {
  const mixer = player.isPlaying() ? player.getMixer() : null;
  if (!mixer) {
    if (!active) return false;
    active = false;
    resetAll();
    drawMaster();
    if (lufsEl) lufsEl.textContent = formatLufs(-Infinity);
    return true;
  }
  if (!active) {
    active = true;
    resetAll();
    lastRead = now;
  }
  if (now - lastRead < INTERVAL_MS) return false;
  const dt = Math.min((now - lastRead) / 1000, 0.25);
  lastRead = now;

  const tracks = doc.tracks;
  for (let i = 0; i < tracks.length; i++) {
    const tap = mixer.meterTap(tracks[i].id);
    if (!tap) continue;
    let m = trackMeters.get(tracks[i].id);
    if (!m) {
      m = new PeakMeter(); // once per track, not per frame
      trackMeters.set(tracks[i].id, m);
    }
    readTap(tap);
    m.update(Math.max(peakOf(tap.bufs[0]), peakOf(tap.bufs[1])), now);
  }

  const mt = mixer.masterTap;
  readTap(mt);
  masterL.update(peakOf(mt.bufs[0]), now);
  masterR.update(peakOf(mt.bufs[1]), now);

  // Loudness: the K-weighted samples that arrived since the last read.
  const lt = mixer.loudnessTap;
  readTap(lt);
  const n = Math.min(lt.bufs[0].length, Math.round(dt * audioCtx.sampleRate));
  if (n > 0) loudness.push(meanSquare(lt.bufs[0], n) + meanSquare(lt.bufs[1], n), n / audioCtx.sampleRate);
  if (lufsEl && now - lastLufsText >= LUFS_TEXT_MS) {
    lastLufsText = now;
    const text = formatLufs(loudness.lufs());
    if (lufsEl.textContent !== text) lufsEl.textContent = text;
  }
  drawMaster();
  return true;
}

/** Track header meter (overlay painter). */
function paintTrack(c, track, x, y, w, h) {
  if (!active) return;
  const m = trackMeters.get(track.id);
  if (m) drawBar(c, m, x, y, w, h);
}

function sizeCanvas() {
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  cssW = canvas.clientWidth || 96;
  cssH = canvas.clientHeight || 16;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawMaster();
}

export function initMeters() {
  canvas = document.getElementById('master-meter');
  lufsEl = document.getElementById('master-lufs');
  if (canvas) {
    mctx = canvas.getContext('2d');
    sizeCanvas();
    window.addEventListener('resize', sizeCanvas);
    canvas.addEventListener('click', () => {
      masterL.clipped = false;
      masterR.clipped = false;
      drawMaster();
    });
  }
  addOverlayListener(tick);
  setTrackMeterPainter(paintTrack);
  // Deleted tracks (delete, undo, load, New) drop their meters.
  subscribe('change', () => pruneTrackMeters(trackMeters, doc.tracks.map(t => t.id)));
}

/** Read-only snapshot for tests and the console. */
export function meterState() {
  return {
    active,
    masterDb: [masterL.levelDb, masterR.levelDb],
    clipped: masterL.clipped || masterR.clipped,
    lufs: loudness.lufs(),
    tracks: Object.fromEntries([...trackMeters].map(([id, m]) => [id, m.levelDb])),
  };
}
