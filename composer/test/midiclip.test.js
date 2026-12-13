import { describe, it, expect } from 'vitest';
import {
  sanitizeNotes, sanitizeSynth, notesForClip, snapNoteTime, noteAt, onNoteEnd, addNote, moveNote, resizeNote,
  removeNote, writeMidi, MIN_NOTE,
} from '../src/model/midiclip.js';
import { parseMidi } from '../src/model/midi.js';

const fileNote = (pitch, start, end) => ({ pitch, start, end, velocity: 90 });

describe('MIDI clips', () => {
  it('sanitises notes and the synth field', () => {
    expect(sanitizeNotes([{ pitch: 60.4, start: 1, duration: 0.5 }, { pitch: 200, start: 0, duration: 1 }, { pitch: 61, start: 0, duration: 1, velocity: 300 }]))
      .toEqual([{ pitch: 61, start: 0, duration: 1, velocity: 127 }, { pitch: 60, start: 1, duration: 0.5, velocity: 100 }]);
    expect(sanitizeSynth({ instrument: 'kazoo', notes: [] })).toBeNull();
    expect(sanitizeSynth({ instrument: 'pad', notes: 'x' })).toEqual({ instrument: 'pad', notes: [] });
  });

  it('takes the clip segment, tiles loop passes and cuts at the clip end', () => {
    const notes = [fileNote(60, 0.5, 1.0), fileNote(62, 1.5, 3.0), fileNote(64, 5, 6)];
    // Segment 1..3 s of the file, looped to 5 s.
    const clip = { startTime: 10, offset: 1, duration: 2, loopCount: 2.5, meta: {} };
    expect(notesForClip(notes, clip)).toEqual([
      { pitch: 62, start: 0.5, duration: 1.5, velocity: 90 },
      { pitch: 62, start: 2.5, duration: 1.5, velocity: 90 },
      { pitch: 62, start: 4.5, duration: 0.5, velocity: 90 }, // cut at the clip end
    ]);
    // A stretched take: the file's times scale by sourceBpm / bpm.
    const stretched = { startTime: 0, offset: 0, duration: 4, loopCount: 1, meta: { sourceMidi: 'x.mid', sourceBpm: 120, bpm: 60 } };
    expect(notesForClip([fileNote(60, 1, 1.5)], stretched)).toEqual([{ pitch: 60, start: 2, duration: 1, velocity: 90 }]);
  });

  it('piano roll edits stay inside the clip', () => {
    let notes = addNote([], { pitch: 60, start: 3.9, duration: 1 }, 4);
    expect(notes[0].start + notes[0].duration).toBeCloseTo(4);
    expect(noteAt(notes, 3.95, 60)).toBe(0);
    expect(noteAt(notes, 3.95, 61)).toBe(-1);
    expect(onNoteEnd(notes[0], 3.98, 0.05)).toBe(true);
    const orig = notes[0];
    notes = moveNote(notes, 0, orig, -1, 2, 4);
    expect(notes[0].pitch).toBe(62);
    notes = resizeNote(notes, 0, notes[0], notes[0].start - 1, 4);
    expect(notes[0].duration).toBe(MIN_NOTE);
    expect(removeNote(notes, 0)).toEqual([]);
    expect(snapNoteTime(0.37, 0.125)).toBeCloseTo(0.375);
    expect(snapNoteTime(0.37, 0)).toBe(0.37);
  });

  it('writes a .mid the parser reads back', () => {
    const notes = [{ pitch: 60, start: 0, duration: 0.5, velocity: 100 }, { pitch: 64, start: 0.5, duration: 1, velocity: 80 }];
    const parsed = parseMidi(writeMidi(notes, 120));
    expect(parsed.notes.map((n) => [n.pitch, +n.start.toFixed(3), +n.end.toFixed(3), n.velocity])).toEqual([[60, 0, 0.5, 100], [64, 0.5, 1.5, 80]]);
  });
});
