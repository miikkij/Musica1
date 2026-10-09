import { describe, it, expect } from 'vitest';
import { exportRanges, exportFileName, exportParams, LOUDNESS_TARGETS } from '../src/model/exportopts.js';

describe('exportRanges', () => {
  it('always offers the whole song; the loop region and sections when they exist', () => {
    expect(exportRanges({ end: 30 }).map((r) => r.id)).toEqual(['all']);
    const ranges = exportRanges({
      end: 30,
      loopRegion: { start: 4, end: 12 },
      markers: [{ id: 'b', time: 16, name: 'Chorus' }, { id: 'a', time: 0, name: 'Intro' }],
    });
    expect(ranges.map((r) => [r.id, r.start, r.end])).toEqual([
      ['all', null, null], ['loop', 4, 12], ['section:a', 0, 16], ['section:b', 16, 30],
    ]);
    expect(ranges[1].label).toBe('Loop region (0:04–0:12)');
    expect(ranges[2].label).toBe('Section: Intro (0:00–0:16)');
  });
});

describe('exportFileName', () => {
  it('uses the project name, made safe for a download, with the extension', () => {
    expect(exportFileName('My Song', 'wav')).toBe('My Song.wav');
    expect(exportFileName('a/b:c*?', 'mp3')).toBe('a_b_c__.mp3');
    expect(exportFileName('', 'wav')).toBe('mix.wav');
    expect(exportFileName('song.wav', 'wav')).toBe('song.wav');
    expect(exportFileName('song.mp3', 'wav')).toBe('song.mp3.wav');
  });
});

describe('exportParams', () => {
  it('builds the export query (format, loudness target, range)', () => {
    expect(exportParams({ format: 'wav', targetLufs: null })).toEqual({ format: 'wav' });
    expect(exportParams({ format: 'mp3', targetLufs: -14, start: 4, end: 12 })).toEqual({
      format: 'mp3', target_lufs: '-14', true_peak_limit_db: '-1', start: '4', end: '12',
    });
  });

  it('offers Off and the three loudness targets', () => {
    expect(LOUDNESS_TARGETS.map((t) => t.value)).toEqual([null, -14, -16, -9]);
  });
});
