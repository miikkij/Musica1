import { describe, it, expect } from 'vitest';
import {
  clipSource, mixSource, regionInClip, repaintPlan, extendPlan, addPartPlan, extractPlan, projectParams, actionStates,
  retakePlan, coverPlan, editTargets, editPartPlan, trackSource, clipsSource, bounceName,
} from '../src/model/regionai.js';

const clip = { id: 'c', filename: 'Loops/a.wav', startTime: 8, offset: 1, duration: 4, loopCount: 2, meta: {}, buffer: {} };

describe('regionai', () => {
  it('renders a clip exactly as placed, at unity gain', () => {
    expect(clipSource(clip)).toEqual({
      project: { masterVolume: 1, tracks: [{ volume: 1, pan: 0, mute: false, solo: false, automation: [],
        clips: [{ filename: 'Loops/a.wav', startTime: 8, offset: 1, duration: 4, loopCount: 2 }] }] },
      start: 8,
      end: 16,
    });
  });

  it('renders the audible mix and skips missing clips', () => {
    const doc = { masterVolume: 0.8, tracks: [
      { volume: 0.5, pan: -0.2, mute: true, solo: false, automation: [{ time: 0, value: 1 }],
        clips: [clip, { ...clip, id: 'm', missing: true }] },
    ] };
    const src = mixSource(doc, 2, 6);
    expect(src.start).toBe(2);
    expect(src.project.masterVolume).toBe(0.8);
    expect(src.project.tracks[0]).toMatchObject({ volume: 0.5, pan: -0.2, mute: true });
    expect(src.project.tracks[0].clips).toHaveLength(1);
    expect(src.project.tracks[0].clips[0].buffer).toBeUndefined();
  });

  it('intersects the loop region with the clip', () => {
    expect(regionInClip(clip, { start: 6, end: 10 })).toEqual({ start: 8, end: 10 });
    expect(regionInClip(clip, { start: 15.8, end: 30 })).toBeNull();      // < 0.5 s overlap
    expect(regionInClip(clip, null)).toBeNull();
  });

  it('repaint: region relative to the clip render, only the region is placed', () => {
    const plan = repaintPlan(clip, { start: 10, end: 12.5 });
    expect(plan.params).toMatchObject({ region_start: 2, region_end: 4.5 });
    expect(plan.params.source.start).toBe(8);
    expect(plan.place).toEqual({ startTime: 10, offset: 2, duration: 2.5 });
  });

  it('extend: N bars appended after the clip, skipping the original part of the result', () => {
    const plan = extendPlan(clip, 4, 120, [4, 4]);
    expect(plan.params.extend_seconds).toBe(8);
    expect(plan.place).toEqual({ startTime: 16, offset: 8, duration: 8 });
    expect(extendPlan(clip, 2, 120, [3, 4]).params.extend_seconds).toBe(3);
  });

  it('add part and extract align to the region / clip start', () => {
    const doc = { masterVolume: 1, tracks: [{ volume: 1, clips: [clip] }] };
    expect(addPartPlan(doc, { start: 4, end: 12 }).place).toEqual({ startTime: 4, offset: 0, duration: 8 });
    expect(addPartPlan(doc, { start: 4, end: 12 }).params.source).toMatchObject({ start: 4, end: 12 });
    expect(extractPlan(clip).place).toEqual({ startTime: 8, offset: 0, duration: 8 });
  });

  it('sends project tempo, key and time signature', () => {
    expect(projectParams({ bpm: 121.6, keyNote: 'F#', keyScale: 'major', timeSignature: [6, 8] }))
      .toEqual({ bpm: 122, key: 'F# major', time_signature: '6/8' });
  });

  it('enables actions only when an available generator has the capability', () => {
    const states = actionStates([
      { id: 'rc', name: 'RC', capabilities: ['loop'], available: true },
      { id: 'ace', name: 'ACE', capabilities: ['song', 'repaint'], available: false, reason: 'not running' },
    ]);
    expect(states['ai-repaint']).toMatchObject({ enabled: false, title: 'ACE: not running' });
    expect(states['ai-add-part'].title).toMatch(/No generator supports this/);
    const up = actionStates([{ id: 'ace', name: 'ACE', capabilities: ['repaint'], available: true }]);
    expect(up['ai-repaint']).toMatchObject({ enabled: true, title: 'Uses ACE' });
    expect(up['ai-repaint'].generator.id).toBe('ace');
  });
});

describe('rewrite a Flash song from the playhead (retake)', () => {
  const song = { id: 's', filename: 'ACE-Music/Songs/s.wav', startTime: 10, offset: 0, duration: 30, loopCount: 1,
    meta: { aceMusicSession: 'a'.repeat(32) } };

  it('keeps the song up to the playhead (seconds into the file) and places the take like the clip', () => {
    expect(retakePlan(song, 22.5)).toEqual({
      keep: 12.5,
      params: { source_session: 'a'.repeat(32), keep_seconds: 12.5 },
      place: { startTime: 10, offset: 0, duration: 30 },
    });
    const trimmed = { ...song, offset: 4, duration: 20 };   // left-trimmed: file time = offset + t
    expect(retakePlan(trimmed, 15).params.keep_seconds).toBe(9);
    expect(retakePlan(trimmed, 15).place).toEqual({ startTime: 10, offset: 4, duration: 20 });
  });

  it('explains why it can\'t', () => {
    expect(retakePlan({ ...song, meta: {} }, 20).error).toMatch(/Only songs ACE Music Flash made/);
    expect(retakePlan(song, 5).error).toMatch(/inside the clip/);
    expect(retakePlan(song, 50).error).toMatch(/inside the clip/);
    expect(retakePlan(song, 10.5).error).toMatch(/at least 1 s/);
    expect(retakePlan(song, 39.5).error).toMatch(/at least 1 s/);
  });
});

describe('edit a part of a Flash song', () => {
  const session = 'a'.repeat(32);
  const song = { id: 's', filename: 'ACE-Music/Songs/s.wav', startTime: 10, offset: 4, duration: 30, loopCount: 1,
    meta: { aceMusicSession: session } };

  it('finds the part under the region and the insert point, in seconds of the file', () => {
    expect(editTargets(song, { start: 16, end: 20 }, 25)).toEqual({
      session, part: { start: 10, end: 14 }, insertAt: 19, partError: '', insertError: '',
    });
    expect(editTargets(song, { start: 0, end: 12 }, 0)).toMatchObject({ part: { start: 4, end: 6 }, insertAt: null });   // cut to the clip
    expect(editTargets(song, null, 25)).toMatchObject({ part: null, insertAt: 19 });
  });

  it('explains why it can\'t', () => {
    expect(editTargets({ ...song, meta: {} }, { start: 16, end: 20 }, 25).error).toMatch(/Only songs ACE Music Flash made/);
    expect(editTargets(song, null, 0).error).toMatch(/Draw a region.*playhead/);
    const looped = { ...song, loopCount: 2 };
    expect(editTargets(looped, { start: 38, end: 44 }, 0).error).toMatch(/one pass of the looped clip/);
    expect(editTargets(looped, { start: 42, end: 44 }, 0).part).toEqual({ start: 6, end: 8 });   // second pass
  });

  it('rewrites a part: the same length by default, or another one', () => {
    const targets = editTargets(song, { start: 16, end: 20 }, 25);
    expect(editPartPlan(song, targets, { op: 'rewrite', length: 4 })).toEqual({
      params: { source_session: session, part_start: 10, part_end: 14 },
      place: { startTime: 10, offset: 4, duration: 30 }, change: 0,
    });
    const longer = editPartPlan(song, targets, { op: 'rewrite', length: '6.5' });
    expect(longer.params.part_length).toBe(6.5);
    expect(longer.place.duration).toBe(32.5);
  });

  it('cuts a part out and inserts music at the playhead', () => {
    const targets = editTargets(song, { start: 16, end: 20 }, 25);
    expect(editPartPlan(song, targets, { op: 'cut' })).toMatchObject({
      params: { part_start: 10, part_end: 14, part_length: 0 }, place: { duration: 26 }, change: -4,
    });
    expect(editPartPlan(song, targets, { op: 'insert', length: 8 })).toMatchObject({
      params: { part_start: 19, part_end: 19, part_length: 8 }, place: { duration: 38 }, change: 8,
    });
  });

  it('refuses lengths and places ACE Music can\'t do', () => {
    const targets = editTargets(song, { start: 16, end: 20 }, 0);
    expect(editPartPlan(song, targets, { op: 'insert', length: 8 }).error).toMatch(/playhead/);
    for (const length of ['', 0, 0.2, 301, 'x']) expect(editPartPlan(song, targets, { op: 'rewrite', length }).error).toMatch(/seconds long/);
    const whole = { ...song, offset: 0 };
    const first = editTargets(whole, { start: 10, end: 14 }, 0);
    expect(editPartPlan(whole, first, { op: 'rewrite', length: 4 }).error).toMatch(/before it/);
    expect(editPartPlan(whole, first, { op: 'cut' }).params).toMatchObject({ part_start: 0, part_length: 0 });
    expect(editPartPlan(whole, editTargets(whole, { start: 10, end: 40 }, 0), { op: 'cut' }).error).toMatch(/Nothing of the clip/);
  });
});

describe('cover a Flash song in another style', () => {
  it('sends the clip (its score is next to it) and places the cover like the clip', () => {
    const song = { filename: 'ACE-Music/Songs/s.wav', startTime: 8, offset: 2, duration: 20,
      meta: { aceMusicSession: 'a'.repeat(32), score: 'ACE-Music/Songs/s.abc' } };
    expect(coverPlan(song)).toEqual({
      params: { source_clip: 'ACE-Music/Songs/s.wav', source_session: 'a'.repeat(32) },
      place: { startTime: 8, offset: 0 },
      transcribe: false,
    });
    expect(coverPlan({ ...song, meta: { score: 'x.abc' } }).params).toEqual({ source_clip: 'ACE-Music/Songs/s.wav' });
  });

  it('explains that other clips have no score', () => {
    expect(coverPlan({ filename: 'Loops/a.wav', meta: { prompt: 'x' } }).error).toMatch(/only Flash songs.*SheetSage2/);
  });

  it('covers any clip when the generator can transcribe it (SheetSage2)', () => {
    const loop = { filename: 'Loops/a.wav', startTime: 4, offset: 1.5, duration: 3, meta: { prompt: 'x' } };
    expect(coverPlan(loop, { coverAny: true })).toEqual({
      params: { source_clip: 'Loops/a.wav' }, place: { startTime: 4, offset: 0 }, transcribe: true,
    });
    // A Flash song made without Score first has a session but no score file: transcribed too.
    expect(coverPlan({ ...loop, meta: { aceMusicSession: 'b'.repeat(32) } }, { coverAny: true }).transcribe).toBe(true);
    expect(coverPlan({ meta: {} }, { coverAny: true }).error).toBeTruthy();
  });
});

describe('bounce sources', () => {
  const mk = (o) => ({ id: o.id, trackId: o.trackId || 't', filename: 'a.wav', startTime: 0, offset: 0, duration: 2, loopCount: 1, meta: {}, ...o });

  it('a track as heard, from its first clip to its last, without muted or missing clips', () => {
    const track = {
      volume: 0.5, pan: -0.3, automation: [{ time: 0, value: 1 }],
      clips: [mk({ id: 'a', startTime: 1 }), mk({ id: 'b', startTime: 4, loopCount: 2, gain: 3 }), mk({ id: 'm', startTime: 20, mute: true }), mk({ id: 'x', startTime: 30, missing: true })],
    };
    const src = trackSource(track);
    expect(src.start).toBe(1);
    expect(src.end).toBe(8);
    expect(src.project.tracks[0]).toMatchObject({ volume: 0.5, pan: -0.3, automation: [{ time: 0, value: 1 }] });
    expect(src.project.tracks[0].clips.map((c) => c.startTime)).toEqual([1, 4]);
    expect(src.project.tracks[0].clips[1].gain).toBe(3);
    expect(trackSource({ clips: [mk({ id: 'm', mute: true })] })).toBeNull();
  });

  it('selected clips at unity, grouped by their track, over their span', () => {
    const src = clipsSource([mk({ id: 'a', trackId: 't1', startTime: 2 }), mk({ id: 'b', trackId: 't2', startTime: 3 }), mk({ id: 'c', trackId: 't1', startTime: 5 })]);
    expect(src.start).toBe(2);
    expect(src.end).toBe(7);
    expect(src.project.tracks.map((t) => t.clips.length)).toEqual([2, 1]);
    expect(src.project.tracks.every((t) => t.volume === 1 && t.pan === 0)).toBe(true);
    expect(bounceName('Keys (rewrite)')).toBe('Keys rewrite bounce');
    expect(bounceName('')).toBe('Mix bounce');
  });
});
