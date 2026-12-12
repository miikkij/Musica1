import { describe, it, expect } from 'vitest';
import {
  folderCategory, searchTerms, matchesTerms, tempoFits, keyFits, filterClips, isFiltering, parseLibraryFilter,
  DEFAULT_FILTER, FOLDER_CHIPS,
} from '../src/model/libraryfilter.js';
import { displayName } from '../src/model/clipname.js';

const clip = (filename, meta = {}) => ({
  filename,
  folder: filename.includes('/') ? filename.split('/').slice(0, -1).join('/') : '',
  meta,
});

const CLIPS = [
  clip('Loops/20261009_181953_rhodes_piano_warm_a343ff7d.wav', { bpm: 128, key: 'F minor' }),
  clip('Loops/20261009_182015_pluck_bright_e4af7c93.wav', { bpm: 64, key: 'G# major' }),
  clip('One_Shots/20261009_182000_bell_bright_f5c91908.wav', { key: 'C major' }),
  clip('ACE/Songs/20261009_184946_synthwave_driving_bass_warm_pads.wav', { bpm: 120, key: 'A minor' }),
  clip('Stems/Loops__beat/4stem/drums.wav', { bpm: 256 }),
  clip('Batch_Generation/Loops/run1/pad_x.wav', { bpm: 127.6, key: 'Ab major' }),
  clip('Stretched/One_Shots/bell_125bpm_from128.wav', {}),
  clip('Reese_Bass_Dark_F_minor_8_bars_128BPM_-1.wav', { bpm: 128, key: 'C# major' }),
];
const ctx = { projectBpm: 128, projectKey: 'F minor', nameOf: (c) => displayName(c.filename) };
const names = (list) => list.map((c) => c.filename.split('/').pop());

describe('folderCategory', () => {
  it('maps generator folders to chips', () => {
    expect(folderCategory('Loops')).toBe('loops');
    expect(folderCategory('One_Shots')).toBe('oneshots');
    expect(folderCategory('ACE/Songs')).toBe('ace');
    expect(folderCategory('Stems/Loops__beat/4stem')).toBe('stems');
    expect(folderCategory('Batch_Generation/One_Shots/run')).toBe('oneshots');
    expect(folderCategory('Stretched/Loops')).toBe('loops');
    expect(folderCategory('')).toBe('other');
    expect(folderCategory(undefined)).toBe('other');
    expect(folderCategory('Misc')).toBe('other');
  });

  it('has a chip for every category', () => {
    expect(FOLDER_CHIPS.map((c) => c.id)).toEqual(['all', 'loops', 'oneshots', 'ace', 'stems', 'other']);
  });
});

describe('search', () => {
  it('splits into lower-case words', () => {
    expect(searchTerms('  Warm  PIANO ')).toEqual(['warm', 'piano']);
    expect(searchTerms('')).toEqual([]);
    expect(searchTerms(null)).toEqual([]);
  });

  it('requires every word (AND), case-insensitive', () => {
    expect(matchesTerms(['warm', 'piano'], 'Rhodes Piano Warm')).toBe(true);
    expect(matchesTerms(['warm', 'bell'], 'Rhodes Piano Warm')).toBe(false);
    expect(matchesTerms([], 'anything')).toBe(true);
    expect(matchesTerms(['x'], null, undefined)).toBe(false);
  });

  it('matches display name, filename, folder and prompt', () => {
    expect(names(filterClips(CLIPS, { query: 'rhodes WARM' }, ctx))).toEqual(['20261009_181953_rhodes_piano_warm_a343ff7d.wav']);
    expect(names(filterClips(CLIPS, { query: 'a343ff7d' }, ctx))).toHaveLength(1);            // filename hash
    expect(names(filterClips(CLIPS, { query: 'one_shots' }, ctx))).toHaveLength(2);          // folder
    expect(names(filterClips(CLIPS, { query: 'songs synthwave' }, ctx))).toHaveLength(1);    // folder + name
    const promptOf = (c) => (c.filename.endsWith('drums.wav') ? 'Jungle breakbeat, gritty' : '');
    expect(names(filterClips(CLIPS, { query: 'breakbeat' }, { ...ctx, promptOf }))).toEqual(['drums.wav']);
    expect(names(filterClips([clip('x.wav', { prompt: 'Kalimba Sparkly' })], { query: 'kalimba' }, ctx))).toEqual(['x.wav']);
    expect(filterClips(CLIPS, { query: 'nothing-like-this' }, ctx)).toEqual([]);
  });
});

describe('tempo and key fit', () => {
  it('accepts ±0.5 BPM and half/double time', () => {
    expect(tempoFits(128, 128)).toBe(true);
    expect(tempoFits(127.6, 128)).toBe(true);
    expect(tempoFits(127.4, 128)).toBe(false);
    expect(tempoFits(64, 128)).toBe(true);
    expect(tempoFits(256, 128)).toBe(true);
    expect(tempoFits(64.2, 128)).toBe(true);    // ×2 = 128.4
    expect(tempoFits(120, 128)).toBe(false);
    expect(tempoFits(null, 128)).toBe(false);
    expect(tempoFits(128, null)).toBe(false);
  });

  it('uses pitch-set compatibility; unknown keys never fit', () => {
    expect(keyFits('F minor', 'F minor')).toBe(true);
    expect(keyFits('G# major', 'F minor')).toBe(true);    // relative major (Ab)
    expect(keyFits('C major', 'F minor')).toBe(false);
    expect(keyFits(null, 'F minor')).toBe(false);
    expect(keyFits('F minor', null)).toBe(false);
  });
});

describe('filterClips', () => {
  it('filters by folder chip', () => {
    expect(names(filterClips(CLIPS, { folder: 'loops' }, ctx)))
      .toEqual(['20261009_181953_rhodes_piano_warm_a343ff7d.wav', '20261009_182015_pluck_bright_e4af7c93.wav', 'pad_x.wav']);
    expect(names(filterClips(CLIPS, { folder: 'oneshots' }, ctx))).toHaveLength(2);
    expect(names(filterClips(CLIPS, { folder: 'ace' }, ctx))).toHaveLength(1);
    expect(names(filterClips(CLIPS, { folder: 'stems' }, ctx))).toEqual(['drums.wav']);
    expect(names(filterClips(CLIPS, { folder: 'other' }, ctx))).toEqual(['Reese_Bass_Dark_F_minor_8_bars_128BPM_-1.wav']);
    expect(filterClips(CLIPS, { folder: 'all' }, ctx)).toHaveLength(CLIPS.length);
    expect(filterClips(CLIPS, { folder: 'bogus' }, ctx)).toHaveLength(CLIPS.length);
  });

  it('filters by tempo and key, combined with search and folder', () => {
    expect(names(filterClips(CLIPS, { fitsTempo: true }, ctx))).toEqual([
      '20261009_181953_rhodes_piano_warm_a343ff7d.wav', '20261009_182015_pluck_bright_e4af7c93.wav', 'drums.wav',
      'pad_x.wav', 'Reese_Bass_Dark_F_minor_8_bars_128BPM_-1.wav',
    ]);
    expect(names(filterClips(CLIPS, { fitsKey: true }, ctx)))
      .toEqual(['20261009_181953_rhodes_piano_warm_a343ff7d.wav', '20261009_182015_pluck_bright_e4af7c93.wav', 'pad_x.wav']);
    expect(names(filterClips(CLIPS, { fitsTempo: true, fitsKey: true, folder: 'loops', query: 'pluck' }, ctx)))
      .toEqual(['20261009_182015_pluck_bright_e4af7c93.wav']);
  });

  it('ignores "fits key" while the project has no key', () => {
    expect(filterClips(CLIPS, { fitsKey: true }, { ...ctx, projectKey: null })).toHaveLength(CLIPS.length);
  });

  it('tolerates missing meta and inputs', () => {
    expect(filterClips([{ filename: 'a.wav' }], { fitsTempo: true }, ctx)).toEqual([]);
    expect(filterClips([{ filename: 'a.wav' }], { query: 'a' }, {})).toHaveLength(1);
    expect(filterClips(null, {}, ctx)).toEqual([]);
    expect(filterClips(CLIPS)).toHaveLength(CLIPS.length);
  });
});

describe('isFiltering / parseLibraryFilter', () => {
  it('knows when the list is narrowed', () => {
    expect(isFiltering(DEFAULT_FILTER)).toBe(false);
    expect(isFiltering({ ...DEFAULT_FILTER, query: ' ' })).toBe(false);
    expect(isFiltering({ ...DEFAULT_FILTER, query: 'x' })).toBe(true);
    expect(isFiltering({ ...DEFAULT_FILTER, folder: 'ace' })).toBe(true);
    expect(isFiltering({ ...DEFAULT_FILTER, fitsTempo: true })).toBe(true);
    expect(isFiltering({ ...DEFAULT_FILTER, fitsKey: true }, { projectKey: null })).toBe(false);
    expect(isFiltering({ ...DEFAULT_FILTER, fitsKey: true }, { projectKey: 'A minor' })).toBe(true);
  });

  it('parses stored state defensively', () => {
    expect(parseLibraryFilter('{"query":"warm","folder":"loops","fitsTempo":true,"fitsKey":true}'))
      .toEqual({ query: 'warm', folder: 'loops', fitsTempo: true, fitsKey: true, favorites: false });
    expect(parseLibraryFilter('not json')).toEqual(DEFAULT_FILTER);
    expect(parseLibraryFilter(null)).toEqual(DEFAULT_FILTER);
    expect(parseLibraryFilter('[]')).toEqual(DEFAULT_FILTER);
    expect(parseLibraryFilter({ query: 5, folder: '<img>', fitsTempo: 'yes', fitsKey: 1 })).toEqual(DEFAULT_FILTER);
    expect(parseLibraryFilter({ query: 'x'.repeat(500) }).query).toHaveLength(200);
  });
});

describe('favourites filter', () => {
  const clips = [
    { filename: 'Loops/a.wav', folder: 'Loops', favorite: true },
    { filename: 'Loops/b.wav', folder: 'Loops' },
    { filename: 'pad.wav', folder: '', favorite: true },
  ];
  it('keeps only starred takes, combined with the other chips', () => {
    expect(filterClips(clips, { ...DEFAULT_FILTER, favorites: true }).map((c) => c.filename)).toEqual(['Loops/a.wav', 'pad.wav']);
    expect(filterClips(clips, { ...DEFAULT_FILTER, favorites: true, folder: 'loops' }).map((c) => c.filename)).toEqual(['Loops/a.wav']);
    expect(filterClips(clips, DEFAULT_FILTER)).toHaveLength(3);
  });
  it('counts as filtering and survives a reload (validated)', () => {
    expect(isFiltering({ ...DEFAULT_FILTER, favorites: true })).toBe(true);
    expect(parseLibraryFilter(JSON.stringify({ favorites: true })).favorites).toBe(true);
    expect(parseLibraryFilter({ favorites: 'yes' }).favorites).toBe(false);
  });
});
