import { describe, it, expect } from 'vitest';
import {
  cleanMarkers, sortMarkers, sectionBounds, sectionAt, sectionList, clipsInSection,
  planDuplicateSection, nextPresetName, MARKER_PRESETS, MARKER_COLORS,
  duplicateSectionAutomation, shiftLoopRegion,
} from '../src/model/markers.js';

const m = (id, time, name = id, color = '#4dabf7') => ({ id, time, name, color });
const clip = (id, startTime, duration = 2, loopCount = 1) => ({ id, startTime, duration, loopCount, offset: 0 });

describe('cleanMarkers: unknown fields', () => {
  it('keeps unknown fields in `extra` (only when there are any)', () => {
    const [a, b] = cleanMarkers([
      { id: 'a', time: 0, name: 'Intro', color: '#4dabf7', lyric: 'hey', cue: { midi: 36 } },
      { id: 'b', time: 4, name: 'Verse', color: '#4dabf7' },
    ]);
    expect(a).toEqual({ id: 'a', time: 0, name: 'Intro', color: '#4dabf7', extra: { lyric: 'hey', cue: { midi: 36 } } });
    expect(b).toEqual({ id: 'b', time: 4, name: 'Verse', color: '#4dabf7' });
  });

  it('copies extras into duplicated section markers', () => {
    const markers = cleanMarkers([{ id: 'a', time: 0, name: 'Intro', color: '#4dabf7', lyric: 'hey' }, { id: 'b', time: 4, name: 'Verse', color: '#4dabf7' }]);
    const plan = planDuplicateSection([], markers, 'a', 8);
    expect(plan.copyMarkers).toEqual([{ name: 'Intro', color: '#4dabf7', time: 4, extra: { lyric: 'hey' } }]);
  });
});

describe('cleanMarkers', () => {
  it('migrates absent or invalid input to an empty list', () => {
    expect(cleanMarkers(undefined)).toEqual([]);
    expect(cleanMarkers(null)).toEqual([]);
    expect(cleanMarkers({ a: 1 })).toEqual([]);
  });

  it('drops entries without a finite time, sorts, and fills defaults', () => {
    const out = cleanMarkers([
      { id: 'b', time: 8, name: 'Chorus', color: '#e94560' },
      { id: 'x', time: 'soon' },
      null,
      { time: -3, name: '' },
      { id: 'a', time: 0, name: 'Intro', color: 'red' },
    ]);
    expect(out.map(x => x.time)).toEqual([0, 0, 8]);
    expect(out[2]).toEqual({ id: 'b', time: 8, name: 'Chorus', color: '#e94560' });
    // invalid colours and names get defaults, negative times clamp to 0
    const intro = out.find(x => x.id === 'a');
    expect(intro.color).toMatch(/^#[0-9a-f]{6}$/i);
    const unnamed = out.find(x => x.id !== 'a' && x.id !== 'b');
    expect(unnamed.name).toBe('Marker');
    expect(typeof unnamed.id).toBe('string');
  });

  it('keeps ids unique and truncates long names', () => {
    const out = cleanMarkers([{ id: 'a', time: 1, name: 'x'.repeat(200) }, { id: 'a', time: 2 }]);
    expect(new Set(out.map(x => x.id)).size).toBe(2);
    expect(out[0].name.length).toBeLessThanOrEqual(40);
  });
});

describe('sections', () => {
  const markers = [m('v', 8, 'Verse'), m('i', 0, 'Intro'), m('c', 16, 'Chorus')];

  it('sorts by time without mutating', () => {
    expect(sortMarkers(markers).map(x => x.id)).toEqual(['i', 'v', 'c']);
    expect(markers[0].id).toBe('v');
  });

  it('a section spans until the next marker; the last one until the arrangement end', () => {
    expect(sectionBounds(markers, 'i', 30)).toMatchObject({ start: 0, end: 8 });
    expect(sectionBounds(markers, 'v', 30)).toMatchObject({ start: 8, end: 16 });
    expect(sectionBounds(markers, 'c', 30)).toMatchObject({ start: 16, end: 30 });
    expect(sectionBounds(markers, 'nope', 30)).toBeNull();
  });

  it('the last section is at least minLength long when the arrangement ends before it', () => {
    expect(sectionBounds(markers, 'c', 10, 2)).toMatchObject({ start: 16, end: 18 });
  });

  it('markers at the same time: the earlier one has an empty section skipped to the next distinct time', () => {
    const same = [m('a', 4), m('b', 4), m('c', 12)];
    expect(sectionBounds(same, 'a', 20)).toMatchObject({ start: 4, end: 12 });
  });

  it('sectionAt finds the section under a time', () => {
    expect(sectionAt(markers, 3, 30).marker.id).toBe('i');
    expect(sectionAt(markers, 8, 30).marker.id).toBe('v');
    expect(sectionAt(markers, 29, 30).marker.id).toBe('c');
    expect(sectionAt([m('v', 8)], 3, 30)).toBeNull();
  });

  it('sectionList lists every section in order', () => {
    expect(sectionList(markers, 30).map(s => [s.name, s.start, s.end])).toEqual([
      ['Intro', 0, 8], ['Verse', 8, 16], ['Chorus', 16, 30],
    ]);
  });

  it('clipsInSection returns clips that start inside [start, end)', () => {
    const tracks = [{ clips: [clip('a', 0), clip('b', 8), clip('c', 15.9)] }, { clips: [clip('d', 16), clip('e', 7.9999999999)] }];
    expect(clipsInSection(tracks, { start: 8, end: 16 }).sort()).toEqual(['b', 'c', 'e']);
  });
});

describe('planDuplicateSection', () => {
  it('copies the section clips and markers after it and shifts everything later', () => {
    const markers = [m('i', 0, 'Intro'), m('v', 4, 'Verse'), m('fill', 6, 'Fill', '#fbbc04'), m('c', 8, 'Chorus')];
    const tracks = [
      { clips: [clip('a', 0), clip('b', 4), clip('x', 9)] },
      { clips: [clip('d', 6, 1), clip('e', 12)] },
    ];
    const plan = planDuplicateSection(tracks, markers, 'v', 14);
    expect(plan).toMatchObject({ start: 4, end: 6, length: 2 });
    // The section of "v" ends at the next marker (Fill at 6).
    expect(plan.copyClipIds).toEqual(['b']);
    expect(plan.shiftClipIds.sort()).toEqual(['d', 'e', 'x']);
    expect(plan.copyMarkers).toEqual([{ name: 'Verse', color: '#4dabf7', time: 6 }]);
    expect(plan.shiftMarkerIds).toEqual(['fill', 'c']);
  });

  it('duplicating the last section uses the arrangement end', () => {
    const plan = planDuplicateSection([{ clips: [clip('a', 8, 4)] }], [m('c', 8, 'Chorus')], 'c', 12);
    expect(plan).toMatchObject({ start: 8, end: 12, length: 4, copyClipIds: ['a'], shiftClipIds: [], shiftMarkerIds: [] });
  });

  it('returns null for an unknown marker', () => {
    expect(planDuplicateSection([], [m('a', 0)], 'z', 10)).toBeNull();
  });
});

describe('Duplicate Section: automation and loop region', () => {
  const plan = { start: 0, end: 4, length: 4 };

  it('shifts automation points at or after the section end and copies the section points', () => {
    const points = [{ time: 1, value: 0.5 }, { time: 4, value: 1 }, { time: 9, value: 0.2 }, { time: 12, value: 0.2 }];
    expect(duplicateSectionAutomation(points, plan)).toEqual([
      { time: 1, value: 0.5 }, { time: 5, value: 0.5 }, { time: 8, value: 1 }, { time: 13, value: 0.2 }, { time: 16, value: 0.2 },
    ]);
    expect(points[2].time).toBe(9); // input untouched
    expect(duplicateSectionAutomation([], plan)).toEqual([]);
    expect(duplicateSectionAutomation(undefined, plan)).toEqual([]);
  });

  it('leaves points before the section alone', () => {
    const p = { start: 4, end: 8, length: 4 };
    expect(duplicateSectionAutomation([{ time: 2, value: 0.3 }, { time: 8, value: 0.9 }], p))
      .toEqual([{ time: 2, value: 0.3 }, { time: 12, value: 0.9 }]);
  });

  it('shifts a loop region that starts at or after the section end, leaves others', () => {
    expect(shiftLoopRegion({ start: 8, end: 12 }, plan)).toEqual({ start: 12, end: 16 });
    expect(shiftLoopRegion({ start: 4, end: 6 }, plan)).toEqual({ start: 8, end: 10 });
    expect(shiftLoopRegion({ start: 2, end: 6 }, plan)).toEqual({ start: 2, end: 6 }); // straddles
    expect(shiftLoopRegion({ start: 0, end: 2 }, plan)).toEqual({ start: 0, end: 2 }); // inside
    expect(shiftLoopRegion(null, plan)).toBeNull();
  });
});

describe('presets', () => {
  it('suggests the next unused preset name', () => {
    expect(nextPresetName([])).toBe('Intro');
    expect(nextPresetName([m('a', 0, 'Intro')])).toBe('Verse');
    expect(nextPresetName(MARKER_PRESETS.map((n, i) => m(String(i), i, n)))).toBe('Intro');
  });

  it('has a palette of hex colours', () => {
    for (const c of MARKER_COLORS) expect(c).toMatch(/^#[0-9a-f]{6}$/i);
  });
});

describe('section prompts', () => {
  it('are kept (trimmed, capped), saved, and copied by Duplicate Section', async () => {
    const { cleanMarkers: clean, planDuplicateSection: plan, MAX_SECTION_PROMPT } = await import('../src/model/markers.js');
    const { serializeProject, deserializeProject } = await import('../src/model/project.js');
    const ms = clean([{ id: 'v', time: 0, name: 'Verse', prompt: '  Rhodes, warm  ' }, { id: 'c', time: 8, name: 'Chorus', prompt: 'x'.repeat(400) }, { id: 'e', time: 16, name: 'End', prompt: 42 }]);
    expect(ms.map((m) => m.prompt)).toEqual(['Rhodes, warm', 'x'.repeat(MAX_SECTION_PROMPT), undefined]);
    expect(ms[2].extra).toBeUndefined();
    const json = serializeProject({ bpm: 120, markers: ms, tracks: [] });
    expect(json.markers.map((m) => m.prompt)).toEqual(['Rhodes, warm', 'x'.repeat(MAX_SECTION_PROMPT), undefined]);
    expect(deserializeProject(json).markers[0].prompt).toBe('Rhodes, warm');
    const tracks = [{ id: 't', clips: [{ id: 'a', filename: 'a.wav', startTime: 0, offset: 0, duration: 4, loopCount: 1 }] }];
    expect(plan(tracks, ms, 'v', 24).copyMarkers[0].prompt).toBe('Rhodes, warm');
  });
});
