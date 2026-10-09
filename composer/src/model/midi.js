/**
 * A small, dependency-free Standard MIDI File reader for the MIDI viewer: header, tracks,
 * note on/off (running status, velocity-0 note offs), tempo and time-signature meta events.
 * Notes come out paired, with tick and second positions from the tempo map.
 * Pure module: no DOM, no audio.
 */

export class MidiParseError extends Error {}

const DEFAULT_TEMPO = 500000; // µs per quarter note (120 BPM)
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function noteName(pitch) {
  return `${NAMES[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
}

/**
 * The MIDI file of a timeline clip: meta.midi (generated with the clip), else
 * meta.sourceMidi (a stretched take keeps the MIDI of its source, at the source tempo).
 * Only relative .mid paths without ".." are accepted.
 * @returns {{path: string, source: boolean}|null}
 */
export function midiPathOf(clip) {
  const meta = clip?.meta || {};
  for (const [key, source] of [['midi', false], ['sourceMidi', true]]) {
    const p = meta[key];
    if (typeof p !== 'string' || !/\.midi?$/i.test(p)) continue;
    const norm = p.replace(/\\/g, '/');
    if (norm.startsWith('/') || /^[a-z]:/i.test(norm) || norm.split('/').includes('..')) continue;
    return { path: norm, source };
  }
  return null;
}

class Reader {
  constructor(bytes, start, end) {
    this.b = bytes;
    this.pos = start;
    this.end = end;
  }

  need(n) {
    if (this.pos + n > this.end) throw new MidiParseError('Truncated MIDI data');
  }

  u8() {
    this.need(1);
    return this.b[this.pos++];
  }

  vlq() {
    let v = 0;
    for (let i = 0; i < 4; i++) {
      const c = this.u8();
      v = (v << 7) | (c & 0x7f);
      if (!(c & 0x80)) return v;
    }
    throw new MidiParseError('Bad variable-length quantity');
  }

  skip(n) {
    this.need(n);
    this.pos += n;
  }
}

const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const u16 = (b, i) => (b[i] << 8) | b[i + 1];
const tag = (b, i) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);

function parseTrack(bytes, start, end, index, sink) {
  const r = new Reader(bytes, start, end);
  const open = new Map(); // (channel << 7 | pitch) -> [{startTick, velocity}]
  let tick = 0;
  let status = 0;
  let name = '';
  let noteCount = 0;
  const close = (ch, pitch, at) => {
    const stack = open.get((ch << 7) | pitch);
    const on = stack?.shift();
    if (!on) return;
    sink.notes.push({ pitch, velocity: on.velocity, channel: ch, track: index, startTick: on.startTick, endTick: Math.max(at, on.startTick + 1) });
    noteCount++;
  };
  while (r.pos < r.end) {
    tick += r.vlq();
    let b = r.u8();
    if (b === 0xff) {
      const type = r.u8();
      const len = r.vlq();
      r.need(len);
      const d = bytes.subarray(r.pos, r.pos + len);
      r.pos += len;
      if (type === 0x51 && len === 3) sink.tempos.push({ tick, usPerQuarter: (d[0] << 16) | (d[1] << 8) | d[2] });
      else if (type === 0x58 && len >= 2 && !sink.timeSignature) sink.timeSignature = [d[0], 2 ** d[1]];
      else if (type === 0x03 && !name) name = String.fromCharCode(...d);
      else if (type === 0x2f) break;
      continue;
    }
    if (b === 0xf0 || b === 0xf7) {
      r.skip(r.vlq());
      continue;
    }
    let first;
    if (b & 0x80) {
      status = b;
      first = r.u8();
    } else {
      if (!status) throw new MidiParseError('Running status without a status byte');
      first = b; // running status: this byte is the first data byte
    }
    const kind = status & 0xf0;
    const ch = status & 0x0f;
    if (kind === 0xc0 || kind === 0xd0) continue; // one data byte
    const second = r.u8();
    if (kind === 0x90 && second > 0) {
      const key = (ch << 7) | first;
      if (!open.has(key)) open.set(key, []);
      open.get(key).push({ startTick: tick, velocity: second });
    } else if (kind === 0x80 || kind === 0x90) {
      close(ch, first, tick);
    }
  }
  for (const [key, stack] of open) {
    while (stack.length) close(key >> 7, key & 0x7f, tick); // hanging notes end with the track
  }
  sink.tracks.push({ name, noteCount });
}

/**
 * @param {Uint8Array|ArrayBuffer} data
 * @returns {{format, ticksPerQuarter, tracks: {name, noteCount}[], notes: object[], tempos: object[],
 *   timeSignature: [number, number]|null, duration: number}}
 */
export function parseMidi(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length < 14 || tag(bytes, 0) !== 'MThd') throw new MidiParseError('Not a MIDI file');
  const headerLen = u32(bytes, 4);
  if (headerLen < 6) throw new MidiParseError('Bad MIDI header');
  const format = u16(bytes, 8);
  const ntrks = u16(bytes, 10);
  const division = u16(bytes, 12);
  // SMPTE division (top bit set): ticks per second = fps × ticks per frame; treat as a
  // fixed tempo by expressing it per "quarter" of 0.5 s.
  const smpte = division & 0x8000;
  const ticksPerQuarter = smpte ? (256 - (division >> 8)) * (division & 0xff) / 2 : division;
  if (!(ticksPerQuarter > 0)) throw new MidiParseError('Bad MIDI time division');

  const sink = { notes: [], tempos: [], tracks: [], timeSignature: null };
  let pos = 8 + headerLen;
  for (let t = 0; t < ntrks; t++) {
    if (pos + 8 > bytes.length) throw new MidiParseError('Truncated MIDI file');
    const len = u32(bytes, pos + 4);
    if (tag(bytes, pos) !== 'MTrk') {
      pos += 8 + len; // unknown chunk
      t--;
      continue;
    }
    if (pos + 8 + len > bytes.length) throw new MidiParseError('Truncated MIDI track');
    parseTrack(bytes, pos + 8, pos + 8 + len, sink.tracks.length, sink);
    pos += 8 + len;
  }

  // Tempo map -> seconds.
  const tempos = sink.tempos.sort((a, b) => a.tick - b.tick);
  const segments = [];
  let acc = 0;
  let lastTick = 0;
  let us = DEFAULT_TEMPO;
  for (const tp of tempos) {
    acc += ((tp.tick - lastTick) * us) / ticksPerQuarter / 1e6;
    segments.push({ tick: tp.tick, seconds: acc, us: smpte ? DEFAULT_TEMPO : tp.usPerQuarter });
    lastTick = tp.tick;
    us = smpte ? DEFAULT_TEMPO : tp.usPerQuarter;
  }
  const toSeconds = (tick) => {
    let seg = { tick: 0, seconds: 0, us: DEFAULT_TEMPO };
    for (const s of segments) {
      if (s.tick <= tick) seg = s;
      else break;
    }
    return seg.seconds + ((tick - seg.tick) * seg.us) / ticksPerQuarter / 1e6;
  };
  const notes = sink.notes
    .map(n => ({ ...n, start: toSeconds(n.startTick), end: toSeconds(n.endTick) }))
    .sort((a, b) => a.startTick - b.startTick || a.pitch - b.pitch);
  return {
    format, ticksPerQuarter, tracks: sink.tracks, notes, tempos, timeSignature: sink.timeSignature,
    duration: notes.reduce((m, n) => Math.max(m, n.end), 0),
  };
}
