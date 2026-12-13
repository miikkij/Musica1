/**
 * MIDI clips (`clip.synth = {instrument, notes}`): notes from a clip's MIDI file, the piano
 * roll's edits, and a .mid writer. Pure, no DOM. The audio of a MIDI clip is a render of
 * its notes (services/synth.py), so playback and export never synthesize on their own.
 */
import { clipEnd } from './loop.js';

export const INSTRUMENTS = [
  { id: 'piano', name: 'Piano' }, { id: 'epiano', name: 'Electric piano' }, { id: 'bass', name: 'Bass' },
  { id: 'pad', name: 'Pad' }, { id: 'pluck', name: 'Pluck' }, { id: 'organ', name: 'Organ' },
];
export const MAX_NOTES = 20000;
export const MIN_NOTE = 0.02; // shortest note the piano roll makes (seconds)

const isInstrument = (id) => INSTRUMENTS.some((i) => i.id === id);
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const mod = (a, n) => ((a % n) + n) % n;

/** Untrusted notes -> sorted [{pitch, start, duration, velocity}] (services/synth.py clean_notes). */
export function sanitizeNotes(notes) {
  if (!Array.isArray(notes)) return [];
  const out = [];
  for (const n of notes.slice(0, MAX_NOTES)) {
    if (!n || typeof n !== 'object') continue;
    const pitch = Math.round(n.pitch);
    if (!fin(n.pitch) || pitch < 0 || pitch > 127 || !fin(n.start) || n.start < 0 || !fin(n.duration) || n.duration <= 0) continue;
    const velocity = fin(n.velocity) ? Math.min(127, Math.max(1, Math.round(n.velocity))) : 100;
    out.push({ pitch, start: +n.start.toFixed(6), duration: +n.duration.toFixed(6), velocity });
  }
  return out.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

/** `clip.synth` from untrusted input, or null. */
export function sanitizeSynth(s) {
  if (!s || typeof s !== 'object' || !isInstrument(s.instrument)) return null;
  return { instrument: s.instrument, notes: sanitizeNotes(s.notes) };
}

/**
 * The notes a clip plays, from its MIDI file's notes (seconds in the file, parseMidi):
 * the clip's segment [offset, offset+duration) with its phase, tiled over its loop passes,
 * relative to the clip start and cut at its end. A stretched clip (meta.sourceMidi with
 * sourceBpm/bpm) scales the file's times to the new tempo.
 */
export function notesForClip(fileNotes, clip) {
  const meta = clip.meta || {};
  const scale = meta.sourceMidi && meta.sourceBpm > 0 && meta.bpm > 0 ? meta.sourceBpm / meta.bpm : 1;
  const offset = clip.offset || 0;
  const dur = clip.duration;
  const length = clipEnd(clip) - clip.startTime;
  if (!(dur > 0) || !(length > 0)) return [];
  const out = [];
  for (const n of fileNotes || []) {
    const t = n.start * scale;
    if (t < offset - 1e-9 || t >= offset + dur) continue;
    const first = mod(t - offset - (clip.phase || 0), dur);
    for (let at = first; at < length - 1e-9; at += dur) {
      const d = Math.min((n.end - n.start) * scale, offset + dur - t, length - at);
      if (d > 1e-4) out.push({ pitch: n.pitch, start: at, duration: d, velocity: n.velocity || 100 });
      if (out.length >= MAX_NOTES) return sanitizeNotes(out);
    }
  }
  return sanitizeNotes(out);
}

// ── Piano roll edits (features/piano-roll.js) ─────────────────────────────────

/** Snap a time to a grid of `step` seconds (step 0: free). */
export function snapNoteTime(t, step) {
  return step > 0 ? Math.round(t / step) * step : t;
}

/** Index of the note under (time, pitch), last drawn first; -1 when none. */
export function noteAt(notes, t, pitch) {
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i];
    if (n.pitch === pitch && t >= n.start && t < n.start + n.duration) return i;
  }
  return -1;
}

/** Whether (time) is on the note's right edge (the last `edge` seconds, at most half the note). */
export function onNoteEnd(note, t, edge) {
  return t >= note.start + note.duration - Math.min(edge, note.duration / 2);
}

const within = (n, length) => ({
  ...n,
  pitch: Math.min(127, Math.max(0, n.pitch)),
  start: Math.max(0, Math.min(n.start, length - MIN_NOTE)),
  duration: Math.max(MIN_NOTE, Math.min(n.duration, length - Math.max(0, Math.min(n.start, length - MIN_NOTE)))),
});

export function addNote(notes, note, length) {
  return sanitizeNotes([...notes, within({ velocity: 100, ...note }, length)]);
}

/** The note at index i moved by dt seconds and dp semitones (from its state `orig`). */
export function moveNote(notes, i, orig, dt, dp, length) {
  const out = notes.slice();
  out[i] = within({ ...orig, start: orig.start + dt, pitch: orig.pitch + dp }, length);
  return out;
}

export function resizeNote(notes, i, orig, newEnd, length) {
  const out = notes.slice();
  out[i] = within({ ...orig, duration: newEnd - orig.start }, length);
  return out;
}

export function removeNote(notes, i) {
  return notes.filter((_, k) => k !== i);
}

// ── .mid writer ────────────────────────────────────────────────────────────────

function vlq(n) {
  const bytes = [n & 0x7f];
  while ((n >>= 7)) bytes.unshift((n & 0x7f) | 0x80);
  return bytes;
}

/** A type-0 Standard MIDI File of the notes (seconds) at `bpm` (480 ticks per quarter). */
export function writeMidi(notes, bpm = 120) {
  const tpq = 480;
  const ticks = (s) => Math.round((s * bpm / 60) * tpq);
  const events = [];
  for (const n of sanitizeNotes(notes)) {
    events.push({ tick: ticks(n.start), data: [0x90, n.pitch, n.velocity] });
    events.push({ tick: ticks(n.start + n.duration), data: [0x80, n.pitch, 0] });
  }
  events.sort((a, b) => a.tick - b.tick || (a.data[0] === 0x80 ? -1 : 1));
  const us = Math.round(60e6 / bpm);
  const track = [0, 0xff, 0x51, 3, (us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff];
  let last = 0;
  for (const e of events) {
    track.push(...vlq(e.tick - last), ...e.data);
    last = e.tick;
  }
  track.push(0, 0xff, 0x2f, 0);
  const u32 = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
  return new Uint8Array([
    0x4d, 0x54, 0x68, 0x64, ...u32(6), 0, 0, 0, 1, (tpq >> 8) & 0xff, tpq & 0xff,
    0x4d, 0x54, 0x72, 0x6b, ...u32(track.length), ...track,
  ]);
}
