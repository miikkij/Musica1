/**
 * Piano-roll editor for a MIDI clip (`clip.synth`): click an empty cell to add a note (one
 * grid step; drag to lengthen), drag a note to move it, drag its right edge to resize,
 * right-click or Delete removes the selected note. Alt: no snapping. The grid is a 16th
 * note at the project tempo. OK renders the notes (POST /api/midi/render) and replaces the
 * clip's audio in one undo step; Download .mid saves the notes as a MIDI file.
 * Edits are pure functions of model/midiclip.js.
 */
import { renderMidi } from '../api.js';
import { setClipSynth, doc } from '../store.js';
import { trapFocus, toast } from '../toast.js';
import { noteName } from '../model/midi.js';
import { beatDuration, barDuration } from '../model/timebase.js';
import { clipEnd } from '../model/loop.js';
import {
  INSTRUMENTS, addNote, moveNote, resizeNote, removeNote, noteAt, onNoteEnd, snapNoteTime, writeMidi, MIN_NOTE,
} from '../model/midiclip.js';

const KEYS_W = 44;
const TOP = 18;
const BLACK = new Set([1, 3, 6, 8, 10]);
let open = false;

export async function openPianoRoll(clip) {
  if (open || !clip?.synth) return;
  open = true;
  const length = clipEnd(clip) - clip.startTime;
  let notes = clip.synth.notes.map((n) => ({ ...n }));
  let instrument = clip.synth.instrument;
  let selected = -1;
  const ps = notes.map((n) => n.pitch);
  let lo = Math.max(0, (ps.length ? Math.min(...ps) : 60) - 5);
  let hi = Math.min(127, (ps.length ? Math.max(...ps) : 72) + 5);
  if (hi - lo < 24) { const mid = Math.round((hi + lo) / 2); lo = Math.max(0, mid - 12); hi = Math.min(127, lo + 24); }
  const grid = beatDuration(doc.bpm, doc.timeSignature) / 4;

  const overlay = document.createElement('div');
  overlay.className = 'dialog-overlay';
  const box = document.createElement('div');
  box.className = 'dialog-box dialog-wide midi-viewer piano-roll';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', 'piano-roll-title');
  const title = document.createElement('div');
  title.className = 'dialog-title';
  title.id = 'piano-roll-title';
  title.textContent = 'Edit notes';
  const bar = document.createElement('div');
  bar.className = 'piano-roll-bar';
  const instLabel = document.createElement('label');
  instLabel.textContent = 'Instrument ';
  const inst = document.createElement('select');
  inst.id = 'piano-roll-instrument';
  for (const i of INSTRUMENTS) {
    const o = document.createElement('option');
    o.value = i.id;
    o.textContent = i.name;
    inst.appendChild(o);
  }
  inst.value = instrument;
  inst.addEventListener('change', () => { instrument = inst.value; });
  instLabel.appendChild(inst);
  const info = document.createElement('span');
  info.className = 'midi-info';
  bar.append(instLabel, info);
  const canvas = document.createElement('canvas');
  canvas.className = 'midi-roll piano-roll-canvas';
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'application');
  canvas.setAttribute('aria-label', 'Piano roll: click to add a note, drag to move, drag the right edge to resize, Delete removes the selected note');
  const buttons = document.createElement('div');
  buttons.className = 'dialog-buttons';
  const dl = document.createElement('button');
  dl.type = 'button';
  dl.className = 'dialog-btn dialog-cancel';
  dl.textContent = 'Download .mid';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'dialog-btn dialog-cancel';
  cancel.textContent = 'Cancel';
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'dialog-btn dialog-ok';
  ok.textContent = 'OK';
  buttons.append(dl, cancel, ok);
  box.append(title, bar, canvas, buttons);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  const release = trapFocus(box);

  const rowsN = hi - lo + 1;
  const rowH = Math.max(8, Math.min(16, Math.floor(440 / rowsN)));
  let pps = 1;
  const xOf = (t) => KEYS_W + t * pps;
  const yOf = (p) => TOP + (hi - p) * rowH;

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = rowsN * rowH + TOP;
    canvas.style.height = `${h}px`;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    pps = (w - KEYS_W - 4) / length;
    const c = canvas.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = '#0d0d1a';
    c.fillRect(0, 0, w, h);
    for (let p = lo; p <= hi; p++) {
      c.fillStyle = BLACK.has(p % 12) ? '#0a0e18' : '#121a2e';
      c.fillRect(KEYS_W, yOf(p), w - KEYS_W, rowH);
      c.fillStyle = BLACK.has(p % 12) ? '#1d2540' : '#c9cfdc';
      c.fillRect(0, yOf(p), KEYS_W - 2, rowH - 1);
      if (p % 12 === 0) {
        c.fillStyle = '#0d0d1a';
        c.font = `${Math.min(11, rowH)}px sans-serif`;
        c.fillText(noteName(p), 3, yOf(p) + rowH - 2);
      }
    }
    const beat = beatDuration(doc.bpm, doc.timeSignature);
    const barLen = barDuration(doc.bpm, doc.timeSignature);
    for (let t = 0; t <= length + 1e-6; t += grid) {
      const isBar = Math.abs(t / barLen - Math.round(t / barLen)) < 1e-6;
      const isBeat = Math.abs(t / beat - Math.round(t / beat)) < 1e-6;
      c.fillStyle = isBar ? '#4a5068' : isBeat ? '#262b3d' : '#181d2c';
      c.fillRect(Math.round(xOf(t)), TOP, 1, h - TOP);
    }
    notes.forEach((n, i) => {
      c.fillStyle = i === selected ? '#ffd166' : `rgba(124, 242, 192, ${(0.45 + 0.55 * n.velocity / 127).toFixed(3)})`;
      c.fillRect(xOf(n.start), yOf(n.pitch) + 1, Math.max(3, n.duration * pps - 1), rowH - 2);
    });
    info.textContent = `${notes.length} notes · grid 1/16 at ${Math.round(doc.bpm * 100) / 100} BPM · ${length.toFixed(2)} s`;
  }

  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    return { t: Math.max(0, Math.min(length, (x - KEYS_W) / pps)), pitch: hi - Math.floor((y - TOP) / rowH), x, y };
  };
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    const p = pos(e);
    if (p.x < KEYS_W || p.y < TOP || p.pitch < lo || p.pitch > hi) return;
    canvas.focus();
    const i = noteAt(notes, p.t, p.pitch);
    if (e.button === 2) {
      if (i >= 0) { notes = removeNote(notes, i); selected = -1; draw(); }
      return;
    }
    const step = e.altKey ? 0 : grid;
    if (i >= 0) {
      selected = i;
      drag = { i, orig: { ...notes[i] }, start: p, mode: onNoteEnd(notes[i], p.t, 6 / pps) ? 'resize' : 'move', step };
    } else {
      const start = Math.min(length - MIN_NOTE, step ? Math.floor(p.t / step) * step : p.t);
      notes = addNote(notes, { pitch: p.pitch, start, duration: step || 0.25 }, length);
      selected = noteAt(notes, start + 1e-6, p.pitch);
      drag = { i: selected, orig: { ...notes[selected] }, start: p, mode: 'resize', step };
    }
    canvas.setPointerCapture(e.pointerId);
    draw();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = pos(e);
    const step = e.altKey ? 0 : drag.step;
    if (drag.mode === 'move') {
      const dt = snapNoteTime(drag.orig.start + (p.t - drag.start.t), step) - drag.orig.start;
      notes = moveNote(notes, drag.i, drag.orig, dt, p.pitch - drag.start.pitch, length);
    } else {
      const end = Math.max(drag.orig.start + MIN_NOTE, snapNoteTime(p.t, step) || p.t);
      notes = resizeNote(notes, drag.i, drag.orig, end, length);
    }
    draw();
  });
  canvas.addEventListener('pointerup', () => { drag = null; });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('keydown', (e) => {
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected >= 0) {
      notes = removeNote(notes, selected);
      selected = -1;
      e.preventDefault();
      e.stopPropagation();
      draw();
    }
  });

  const close = () => {
    overlay.remove();
    release();
    open = false;
    document.removeEventListener('keydown', onKey, true);
  };
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  }
  document.addEventListener('keydown', onKey, true);
  cancel.addEventListener('click', close);
  dl.addEventListener('click', () => {
    const blob = new Blob([writeMidi(notes, doc.bpm)], { type: 'audio/midi' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(clip.meta?.prompt || 'midi clip').slice(0, 40).replace(/[^\w\- ]+/g, '_')}.mid`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  ok.addEventListener('click', async () => {
    ok.disabled = true;
    ok.textContent = 'Rendering…';
    try {
      const r = await renderMidi(notes, instrument, length);
      await setClipSynth(clip.id, { instrument, notes }, r.filename,
        instrument !== clip.synth.instrument && JSON.stringify(notes) === JSON.stringify(clip.synth.notes) ? 'Change instrument' : 'Edit notes');
      close();
    } catch (err) {
      toast(`Could not render the notes: ${err.message}`, 'error');
      ok.disabled = false;
      ok.textContent = 'OK';
    }
  });
  draw();
  canvas.focus();
}
