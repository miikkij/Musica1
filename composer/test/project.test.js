import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  serializeProject, deserializeProject, normalizeFilename, referencedFiles, legacyView, PROJECT_VERSION,
} from '../src/model/project.js';

const fixture = (name) => JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8'));

const v2Sample = () => ({
  version: 2,
  name: 'demo',
  bpm: 124,
  timeSignature: [3, 4],
  masterVolume: 0.9,
  loopRegion: { start: 2, end: 10 },
  generationOpts: { steps: 50 },
  keyNote: 'A',
  futureTopLevel: { nested: true },
  tracks: [{
    id: 't1', name: 'Drums', color: '#fff', volume: 0.5, pan: -0.25, mute: false, solo: true,
    automation: [{ time: 0, value: 1 }, { time: 4, value: 0.5 }],
    trackFuture: 42,
    clips: [{
      id: 'c1', filename: 'Loops/beat.wav', startTime: 4, offset: 0.25, duration: 3.75, loopCount: 2,
      meta: { bpm: 124, key: 'A minor', source: 'foundation' }, clipFuture: 'x',
    }],
  }],
});

describe('project v2', () => {
  it('round-trips a v2 project unchanged, including unknown fields', () => {
    const json = v2Sample();
    const out = serializeProject(deserializeProject(json));
    expect(out).toEqual(json);
  });

  it('is stable across repeated round trips', () => {
    const once = serializeProject(deserializeProject(v2Sample()));
    const twice = serializeProject(deserializeProject(JSON.parse(JSON.stringify(once))));
    expect(twice).toEqual(once);
  });

  it('drops runtime-only fields when serializing', () => {
    const doc = deserializeProject(v2Sample());
    const clip = doc.tracks[0].clips[0];
    Object.assign(clip, { buffer: {}, peaks: new Float32Array(2), missing: true, trackId: 't1' });
    const out = serializeProject(doc).tracks[0].clips[0];
    expect(out).not.toHaveProperty('buffer');
    expect(out).not.toHaveProperty('peaks');
    expect(out).not.toHaveProperty('missing');
    expect(out).not.toHaveProperty('trackId');
  });

  it('history snapshots omit non-undoable fields', () => {
    const doc = deserializeProject(v2Sample());
    doc.tracks[0].automationVisible = true;
    const snap = serializeProject(doc, { history: true });
    expect(snap).not.toHaveProperty('name');
    expect(snap).not.toHaveProperty('generationOpts');
    expect(snap).not.toHaveProperty('keyNote');
    expect(snap.tracks[0]).not.toHaveProperty('automationVisible');
    expect(snap.loopRegion).toEqual({ start: 2, end: 10 });
  });

  it('normalizes filenames to POSIX relative paths', () => {
    expect(normalizeFilename('Loops\\a b.wav')).toBe('Loops/a b.wav');
    expect(normalizeFilename('./x.wav')).toBe('x.wav');
    expect(normalizeFilename('/One_Shots/k.wav')).toBe('One_Shots/k.wav');
    expect(normalizeFilename(undefined)).toBe('');
  });
});

describe('migration', () => {
  it('migrates a v1 project file (no tracks) and keeps its extra keys', () => {
    const v1 = fixture('v1-project.json');
    const doc = deserializeProject(v1);
    expect(doc.version).toBe(PROJECT_VERSION);
    expect(doc.tracks).toEqual([]);
    expect(doc.bpm).toBe(120);
    expect(doc.extras).toMatchObject({ keyNote: 'C', keyScale: 'major', targetLength: 210 });
    const out = serializeProject(doc);
    expect(out).toMatchObject({
      version: 2, bpm: 120, timeSignature: [4, 4], masterVolume: 1, loopRegion: null,
      keyNote: 'C', keyScale: 'major', targetLength: 210,
      generationOpts: v1.generationOpts, tracks: [],
    });
  });

  it('migrates a v1 autosave with engine tracks', () => {
    const v1 = fixture('v1-autosave.json');
    const doc = deserializeProject(v1);
    expect(doc.bpm).toBe(128);
    expect(doc.masterVolume).toBe(0.8);
    expect(doc.extras).toEqual({ keyNote: 'F', keyScale: 'minor', targetLength: 180 });
    expect(doc.tracks).toHaveLength(2);

    const [t1, t2] = doc.tracks;
    expect(typeof t1.id).toBe('string');
    expect(t1.id).not.toBe(t2.id);
    expect(t1).toMatchObject({ name: 'Bell_Pluck_Bright', volume: 0.75, pan: 0, mute: false, automationVisible: true });
    expect(t1.automation).toEqual([{ time: 0, value: 0.2 }, { time: 7.5, value: 1 }]);
    expect(t1.extra).toEqual({});
    expect(t2.mute).toBe(true);
    expect(t2.automation).toEqual([]);

    const ids = doc.tracks.flatMap(t => t.clips.map(c => c.id));
    expect(new Set(ids).size).toBe(3);
    expect(t1.clips[1]).toMatchObject({ startTime: 15, loopCount: 2.5, offset: 0, duration: 0, meta: {} });

    const out = serializeProject(doc);
    expect(out).not.toHaveProperty('engine');
    expect(out.tracks[0]).not.toHaveProperty('muted');
    expect(out.tracks[1].mute).toBe(true);
    expect(legacyView(v1)).toEqual({ pixelsPerSecond: 104 });
  });

  it('migrates the oldest clip format (file/startBar)', () => {
    const doc = deserializeProject({
      bpm: 120,
      tracks: [{ id: '1', name: 'Drums', clips: [{ file: 'drums.wav', startBar: 3 }], volume: 1, muted: false }],
    });
    expect(doc.tracks[0].clips[0]).toMatchObject({ filename: 'drums.wav', startTime: 4 });
  });

  it('assigns fresh ids to duplicates and repairs bad values', () => {
    const doc = deserializeProject({
      version: 2, bpm: 'fast', timeSignature: [4, 0], masterVolume: 3, loopRegion: { start: 5, end: 2 },
      tracks: [
        { id: 'same', volume: -1, pan: 9, automation: [{ time: 3, value: 2 }, { time: 1, value: 0.5 }, { bogus: 1 }],
          clips: [{ id: 'same', filename: 'a.wav' }, { filename: '' }, 'junk'] },
      ],
    });
    expect(doc.bpm).toBe(120);
    expect(doc.timeSignature).toEqual([4, 4]);
    expect(doc.masterVolume).toBe(1);
    expect(doc.loopRegion).toBeNull();
    const t = doc.tracks[0];
    expect(t.name).toBe('Track 1');
    expect(t.volume).toBe(0);
    expect(t.pan).toBe(1);
    expect(t.automation).toEqual([{ time: 1, value: 0.5 }, { time: 3, value: 1 }]);
    expect(t.clips).toHaveLength(1);
    expect(t.clips[0].id).not.toBe('same');
  });

  it('tolerates garbage input', () => {
    expect(deserializeProject(null).tracks).toEqual([]);
    expect(deserializeProject('nope').bpm).toBe(120);
  });
});

describe('missing clips', () => {
  it('keeps clips flagged missing through a save', () => {
    const doc = deserializeProject(v2Sample());
    doc.tracks[0].clips[0].missing = true;
    doc.tracks[0].clips[0].buffer = null;
    const out = serializeProject(doc);
    expect(out.tracks[0].clips).toHaveLength(1);
    expect(out.tracks[0].clips[0]).toMatchObject({ filename: 'Loops/beat.wav', duration: 3.75, startTime: 4 });
    expect(referencedFiles(doc)).toEqual(['Loops/beat.wav']);
  });
});

describe('per-clip mute', () => {
  it('round-trips mute: true and omits it when not muted', () => {
    const json = {
      version: 2, bpm: 120, tracks: [{ id: 't', clips: [
        { id: 'a', filename: 'a.wav', startTime: 0, duration: 1, loopCount: 1, mute: true },
        { id: 'b', filename: 'b.wav', startTime: 1, duration: 1, loopCount: 1 },
        { id: 'c', filename: 'c.wav', startTime: 2, duration: 1, loopCount: 1, mute: 'yes' },
      ] }],
    };
    const model = deserializeProject(json);
    expect(model.tracks[0].clips.map((c) => c.mute)).toEqual([true, false, false]);
    expect(model.tracks[0].clips[0].extra.mute).toBeUndefined();
    const out = serializeProject(model);
    expect(out.tracks[0].clips[0].mute).toBe(true);
    expect('mute' in out.tracks[0].clips[1]).toBe(false);
    expect(serializeProject(model, { history: true }).tracks[0].clips[0].mute).toBe(true);
  });
});

describe('clip phase (loop start inside the segment)', () => {
  it('round-trips phase, omits it at 0 and reduces it into the segment', () => {
    const json = {
      version: 2, bpm: 120, tracks: [{ id: 't', clips: [
        { id: 'a', filename: 'a.wav', startTime: 0, duration: 4, loopCount: 2, phase: 1.5 },
        { id: 'b', filename: 'b.wav', startTime: 1, duration: 4, loopCount: 1 },
        { id: 'c', filename: 'c.wav', startTime: 2, duration: 4, loopCount: 2, phase: 9 },
        { id: 'd', filename: 'd.wav', startTime: 3, duration: 4, loopCount: 2, phase: -2 },
      ] }],
    };
    const model = deserializeProject(json);
    expect(model.tracks[0].clips.map((c) => c.phase)).toEqual([1.5, 0, 1, 0]);
    expect(model.tracks[0].clips[0].extra.phase).toBeUndefined();
    const out = serializeProject(model);
    expect(out.tracks[0].clips[0].phase).toBe(1.5);
    expect('phase' in out.tracks[0].clips[1]).toBe(false);
    expect(serializeProject(model, { history: true }).tracks[0].clips[0].phase).toBe(1.5);
  });
});

describe('clip fades', () => {
  it('round-trips fadeIn/fadeOut, omits zeros and migrates absent or bad values to 0', () => {
    const json = {
      version: 2, bpm: 120, tracks: [{ id: 't', clips: [
        { id: 'a', filename: 'a.wav', startTime: 0, duration: 4, loopCount: 1, fadeIn: 0.25, fadeOut: 1 },
        { id: 'b', filename: 'b.wav', startTime: 4, duration: 4, loopCount: 1 },
        { id: 'c', filename: 'c.wav', startTime: 8, duration: 4, loopCount: 1, fadeIn: -1, fadeOut: 'x' },
      ] }],
    };
    const model = deserializeProject(json);
    expect(model.tracks[0].clips.map((c) => [c.fadeIn, c.fadeOut])).toEqual([[0.25, 1], [0, 0], [0, 0]]);
    expect(model.tracks[0].clips[0].extra).toEqual({});
    const out = serializeProject(model);
    expect(out.tracks[0].clips[0]).toMatchObject({ fadeIn: 0.25, fadeOut: 1 });
    expect('fadeIn' in out.tracks[0].clips[1] || 'fadeOut' in out.tracks[0].clips[1]).toBe(false);
    expect('fadeIn' in out.tracks[0].clips[2]).toBe(false);
    expect(serializeProject(model, { history: true }).tracks[0].clips[0].fadeOut).toBe(1);
  });

  it('round-trips partial fades, saves only non-default progress, sanitises bad values', () => {
    const json = {
      version: 2, bpm: 120, tracks: [{ id: 't', clips: [
        { id: 'a', filename: 'a.wav', startTime: 0, duration: 1, loopCount: 1, fadeIn: 1, fadeInTo: 0.5 },
        { id: 'b', filename: 'a.wav', startTime: 1, duration: 3, loopCount: 1, fadeIn: 1, fadeInFrom: 0.5, fadeInTo: 1, fadeOut: 2, fadeOutFrom: 0.8, fadeOutTo: 0 },
        { id: 'c', filename: 'c.wav', startTime: 8, duration: 4, loopCount: 1, fadeInFrom: 0.3, fadeOut: 1, fadeOutTo: 2, fadeOutFrom: 'x' },
      ] }],
    };
    const model = deserializeProject(json);
    const [a, b, c] = model.tracks[0].clips;
    expect([a.fadeInFrom, a.fadeInTo]).toEqual([undefined, 0.5]);
    expect([b.fadeInFrom, b.fadeInTo, b.fadeOutFrom, b.fadeOutTo]).toEqual([0.5, undefined, 0.8, undefined]);
    // progress without a fade, out of range or not rising -> plain fade
    expect([c.fadeInFrom, c.fadeOutFrom, c.fadeOutTo]).toEqual([undefined, undefined, undefined]);
    expect(a.extra).toEqual({});
    const out = serializeProject(model).tracks[0].clips;
    expect(out[0]).toMatchObject({ fadeIn: 1, fadeInTo: 0.5 });
    expect('fadeInFrom' in out[0]).toBe(false);
    expect(out[1]).toMatchObject({ fadeInFrom: 0.5, fadeOutFrom: 0.8 });
    expect('fadeInTo' in out[1] || 'fadeOutTo' in out[1]).toBe(false);
    expect(Object.keys(out[2]).filter((k) => k.startsWith('fadeO') || k.startsWith('fadeInF'))).toEqual(['fadeOut']);
    expect(serializeProject(model, { history: true }).tracks[0].clips[0].fadeInTo).toBe(0.5); // part of undo
  });
});

describe('track height', () => {
  it('round-trips an optional height, clamps bad values and omits it when unset', () => {
    const model = deserializeProject({ tracks: [
      { id: 'a', height: 150 }, { id: 'b' }, { id: 'c', height: 5 }, { id: 'd', height: 'tall' },
    ] });
    expect(model.tracks.map((t) => t.height)).toEqual([150, undefined, 72, undefined]);
    expect(model.tracks[3].extra).toEqual({});
    const out = serializeProject(model);
    expect(out.tracks[0].height).toBe(150);
    expect('height' in out.tracks[1]).toBe(false);
    expect(serializeProject(model, { history: true }).tracks[0].height).toBe(150);
  });
});

describe('section markers', () => {
  it('round-trips markers sorted by time, in saves and history snapshots', () => {
    const json = {
      version: 2, bpm: 120, tracks: [],
      markers: [
        { id: 'm2', time: 8, name: 'Chorus', color: '#e94560' },
        { id: 'm1', time: 0, name: 'Intro', color: '#fbbc04' },
      ],
    };
    const model = deserializeProject(json);
    expect(model.markers.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(model.extras.markers).toBeUndefined();
    const out = serializeProject(model);
    expect(out.markers).toEqual([
      { id: 'm1', time: 0, name: 'Intro', color: '#fbbc04' },
      { id: 'm2', time: 8, name: 'Chorus', color: '#e94560' },
    ]);
    expect(serializeProject(model, { history: true }).markers).toHaveLength(2);
  });

  it('preserves unknown marker fields (like tracks and clips)', () => {
    const json = {
      version: 2, bpm: 120, tracks: [],
      markers: [{ id: 'm1', time: 4, name: 'Drop', color: '#e94560', lyric: 'la la', cue: { midi: 36 } }],
    };
    const model = deserializeProject(json);
    expect(model.markers[0].extra).toEqual({ lyric: 'la la', cue: { midi: 36 } });
    expect(serializeProject(model).markers).toEqual(json.markers);
    expect(serializeProject(model, { history: true }).markers).toEqual(json.markers);
  });

  it('migrates absent markers to [] and omits an empty list when saving', () => {
    const model = deserializeProject({ version: 2, bpm: 120, tracks: [] });
    expect(model.markers).toEqual([]);
    expect('markers' in serializeProject(model)).toBe(false);
  });

  it('sanitises untrusted markers', () => {
    const model = deserializeProject({ markers: [{ time: 'x' }, { id: 'a', time: 2, name: '<b>', color: 'javascript:' }] });
    expect(model.markers).toHaveLength(1);
    expect(model.markers[0].name).toBe('<b>'); // kept as text; the UI never renders it as HTML
    expect(model.markers[0].color).toMatch(/^#[0-9a-f]{6}$/i);
  });
});
