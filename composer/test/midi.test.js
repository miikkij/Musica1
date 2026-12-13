import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseMidi, noteName, MidiParseError, midiPathOf } from '../src/model/midi.js';

const fixture = () => new Uint8Array(readFileSync(fileURLToPath(new URL('./fixtures/chord-progression.mid', import.meta.url))));

/** Build a format-0 file from raw track bytes. */
function smf(trackBytes, division = 96) {
  const len = trackBytes.length;
  return new Uint8Array([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, division >> 8, division & 0xff,
    0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 0xff, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff,
    ...trackBytes,
  ]);
}

describe('parseMidi: real basic-pitch file', () => {
  const m = parseMidi(fixture());

  it('reads the header and the tempo meta event', () => {
    expect(m.format).toBe(1);
    expect(m.tracks).toHaveLength(2);
    expect(m.ticksPerQuarter).toBe(220);
    expect(m.tempos[0]).toEqual({ tick: 0, usPerQuarter: 500000 });
    expect(m.timeSignature).toEqual([4, 4]);
  });

  it('pairs note on/off (running status, velocity-0 offs) into notes with times', () => {
    expect(m.notes.length).toBeGreaterThan(40);
    const first = m.notes[0];
    expect(first).toMatchObject({ pitch: 53, velocity: 0x34, channel: 0, startTick: 5 });
    expect(first.endTick).toBeGreaterThan(first.startTick);
    expect(first.start).toBeCloseTo(5 / 220 * 0.5, 9);
    for (const n of m.notes) {
      expect(n.end).toBeGreaterThan(n.start);
      expect(n.pitch).toBeGreaterThanOrEqual(0);
      expect(n.pitch).toBeLessThan(128);
    }
    expect(m.duration).toBeGreaterThan(10); // 8 bars
    expect(m.duration).toBeLessThan(20);
  });
});

describe('parseMidi: synthetic', () => {
  it('handles running status, 0x80 offs, multi-byte delta times and tempo changes', () => {
    const track = [
      0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20,       // 120 BPM
      0x00, 0x90, 60, 100,                            // C4 on
      0x00, 64, 90,                                   // E4 on (running status)
      0x60, 0x80, 60, 0,                              // C4 off after 96 ticks
      0x00, 0xff, 0x51, 0x03, 0x0f, 0x42, 0x40,       // 60 BPM from tick 96
      0x81, 0x40, 0x90, 64, 0,                        // E4 off (vel 0) after 192 ticks (VLQ 0x81 0x40)
      0x00, 0xff, 0x2f, 0x00,
    ];
    const m = parseMidi(smf(track));
    expect(m.notes.map((n) => [n.pitch, n.startTick, n.endTick])).toEqual([[60, 0, 96], [64, 0, 288]]);
    expect(m.notes[0].end).toBeCloseTo(0.5, 9);          // one beat at 120
    expect(m.notes[1].end).toBeCloseTo(0.5 + 2, 9);      // + two beats at 60
    expect(m.tempos).toHaveLength(2);
  });

  it('skips sysex and unknown meta events, closes hanging notes at the track end', () => {
    const track = [
      0x00, 0xf0, 0x03, 0x01, 0x02, 0xf7,             // sysex
      0x00, 0xff, 0x03, 0x04, 0x4b, 0x65, 0x79, 0x73, // track name "Keys"
      0x00, 0xc0, 0x05,                               // program change (1 data byte)
      0x00, 0x91, 72, 80,                             // ch 1 note on, never released
      0x60, 0xff, 0x2f, 0x00,
    ];
    const m = parseMidi(smf(track));
    expect(m.tracks[0].name).toBe('Keys');
    expect(m.notes).toEqual([expect.objectContaining({ pitch: 72, channel: 1, startTick: 0, endTick: 96 })]);
  });

  it('rejects garbage and truncated files', () => {
    expect(() => parseMidi(new Uint8Array([1, 2, 3]))).toThrow(MidiParseError);
    const ok = smf([0x00, 0x90, 60, 100, 0x60, 0x80, 60, 0, 0x00, 0xff, 0x2f, 0x00]);
    expect(() => parseMidi(ok.slice(0, ok.length - 6))).toThrow(MidiParseError);
  });
});

describe('helpers', () => {
  it('names notes (MIDI 60 = C4)', () => {
    expect(noteName(60)).toBe('C4');
    expect(noteName(61)).toBe('C#4');
    expect(noteName(21)).toBe('A0');
    expect(noteName(0)).toBe('C-1');
  });

  it('finds the MIDI file of a timeline clip', () => {
    expect(midiPathOf({ meta: { midi: 'Loops/a_basic_pitch.mid' } })).toEqual({ path: 'Loops/a_basic_pitch.mid', source: false });
    expect(midiPathOf({ meta: { sourceMidi: 'Loops/a.mid' } })).toEqual({ path: 'Loops/a.mid', source: true });
    expect(midiPathOf({ meta: {} })).toBeNull();
    expect(midiPathOf({ meta: { midi: '../../etc/passwd.mid' } })).toBeNull();
    expect(midiPathOf({ meta: { midi: 'x.wav' } })).toBeNull();
  });
});

describe('MIDI written from an ACE Music Flash score (composer/server/services/abc.py)', () => {
  it('parses: one track per voice plus chords, the planned tempo and metre, cut to the song', () => {
    const data = new Uint8Array(readFileSync(fileURLToPath(new URL('./fixtures/flash-score-waltz.mid', import.meta.url))));
    const midi = parseMidi(data);
    expect(midi.format).toBe(1);
    expect(midi.tracks.map((t) => [t.name, t.noteCount])).toEqual([['Score', 0], ['Vocal', 15], ['Ins', 13], ['Chords', 30]]);
    expect(Math.round(60e6 / midi.tempos[0].usPerQuarter)).toBe(90);
    expect(midi.timeSignature).toEqual([3, 4]);
    expect(midi.duration).toBeCloseTo(20, 2);
  });
});
