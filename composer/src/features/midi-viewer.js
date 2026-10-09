/**
 * Read-only MIDI viewer: a piano roll of a clip's basic-pitch MIDI (notes over pitch and
 * time, a bar grid at the clip's tempo, note names on the left) with a Download .mid link.
 * The file is fetched through GET /api/clips/{path} and parsed by model/midi.js.
 */
import { clipPathUrl } from '../audio/buffers.js';
import { parseMidi, noteName, midiPathOf } from '../model/midi.js';
import { barDuration, beatDuration } from '../model/timebase.js';
import { trapFocus, toast } from '../toast.js';

const KEYS_W = 44;
const ROW_MIN = 6;
const ROW_MAX = 14;
const BLACK = new Set([1, 3, 6, 8, 10]);

export { midiPathOf };

function drawRoll(canvas, midi, { bpm, timeSignature }) {
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth;
  const notes = midi.notes;
  const lo = Math.max(0, Math.min(...notes.map(n => n.pitch)) - 2);
  const hi = Math.min(127, Math.max(...notes.map(n => n.pitch)) + 2);
  const rows = hi - lo + 1;
  const rowH = Math.max(ROW_MIN, Math.min(ROW_MAX, Math.floor(420 / rows)));
  const cssH = rows * rowH + 18;
  canvas.style.height = `${cssH}px`;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const c = canvas.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);

  const bar = barDuration(bpm, timeSignature);
  const beat = beatDuration(bpm, timeSignature);
  const total = Math.max(bar, Math.ceil(midi.duration / bar - 1e-6) * bar);
  const pps = (cssW - KEYS_W - 4) / total;
  const x = (t) => KEYS_W + t * pps;
  const y = (p) => 18 + (hi - p) * rowH;

  c.fillStyle = '#0d0d1a';
  c.fillRect(0, 0, cssW, cssH);
  // Rows: black keys darker; note names on the left.
  for (let p = lo; p <= hi; p++) {
    c.fillStyle = BLACK.has(p % 12) ? '#0a0e18' : '#121a2e';
    c.fillRect(KEYS_W, y(p), cssW - KEYS_W, rowH);
    c.fillStyle = BLACK.has(p % 12) ? '#1d2540' : '#c9cfdc';
    c.fillRect(0, y(p), KEYS_W - 2, rowH - 1);
    if (p % 12 === 0 || rowH >= 11) {
      c.fillStyle = BLACK.has(p % 12) ? '#c9cfdc' : '#0d0d1a';
      c.font = `${Math.min(11, rowH)}px sans-serif`;
      c.textAlign = 'left';
      c.fillText(noteName(p), 3, y(p) + rowH - 2);
    }
  }
  // Bar grid (beats fainter), bar numbers on top.
  c.font = '11px sans-serif';
  for (let t = 0, i = 0; t <= total + 1e-6; t += beat, i++) {
    const isBar = i % timeSignature[0] === 0;
    c.fillStyle = isBar ? '#4a5068' : '#262b3d';
    c.fillRect(Math.round(x(t)), 18, 1, cssH - 18);
    if (isBar && t < total - 1e-6) {
      c.fillStyle = '#a3abbd';
      c.fillText(String(i / timeSignature[0] + 1), x(t) + 3, 13);
    }
  }
  // Notes: brightness follows velocity.
  for (const n of notes) {
    const a = 0.45 + 0.55 * (n.velocity / 127);
    c.fillStyle = `rgba(124, 242, 192, ${a.toFixed(3)})`;
    c.fillRect(x(n.start), y(n.pitch) + 1, Math.max(2, (n.end - n.start) * pps - 1), rowH - 2);
  }
  return { lo, hi, bars: Math.round(total / bar) };
}

let opened = false;

/**
 * Open the viewer for a timeline clip. `projectBpm` / `timeSignature` are used when the
 * clip has no tempo of its own.
 */
export async function openMidiViewer(clip, { projectBpm, timeSignature }) {
  const ref = midiPathOf(clip);
  if (!ref || opened) return;
  opened = true;
  let midi;
  const url = clipPathUrl(ref.path);
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(res.status === 404 ? 'the MIDI file is gone' : `HTTP ${res.status}`);
    midi = parseMidi(await res.arrayBuffer());
    if (!midi.notes.length) throw new Error('it contains no notes');
  } catch (err) {
    opened = false;
    toast(`Can't show the MIDI of this clip: ${err.message}`, 'error');
    return;
  }
  // A stretched take keeps the MIDI of its source, at the source tempo.
  const bpm = (ref.source ? clip.meta?.sourceBpm : clip.meta?.bpm) || projectBpm;
  const fileName = ref.path.split('/').pop();

  const overlay = document.createElement('div');
  overlay.className = 'dialog-overlay';
  const box = document.createElement('div');
  box.className = 'dialog-box dialog-wide midi-viewer';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', 'midi-viewer-title');
  const title = document.createElement('div');
  title.className = 'dialog-title';
  title.id = 'midi-viewer-title';
  title.textContent = `MIDI: ${fileName}`;
  const info = document.createElement('div');
  info.className = 'midi-info';
  const canvas = document.createElement('canvas');
  canvas.className = 'midi-roll';
  canvas.setAttribute('role', 'img');
  const buttons = document.createElement('div');
  buttons.className = 'dialog-buttons';
  const dl = document.createElement('a');
  dl.className = 'dialog-btn dialog-cancel midi-download';
  dl.href = url;
  dl.download = fileName;
  dl.textContent = 'Download .mid';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'dialog-btn dialog-ok';
  close.textContent = 'Close';
  buttons.append(dl, close);
  box.append(title, info, canvas, buttons);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  const release = trapFocus(box);

  // The grid follows the project's meter (basic-pitch always writes 4/4).
  const { lo, hi, bars } = drawRoll(canvas, midi, { bpm, timeSignature });
  info.textContent = `${midi.notes.length} notes · ${noteName(lo + 2)}–${noteName(hi - 2)} · ${bars} bar${bars === 1 ? '' : 's'} at ${Math.round(bpm * 100) / 100} BPM`
    + (ref.source ? ' (MIDI of the original take, before Match tempo)' : '');
  canvas.setAttribute('aria-label', `Piano roll: ${info.textContent}`);

  function done() {
    overlay.remove();
    release();
    opened = false;
  }
  close.addEventListener('click', done);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) done(); });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); done(); }
  });
  close.focus();
}
