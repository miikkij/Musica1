import { describe, it, expect } from 'vitest';
import { exportRanges, exportFileName, exportParams, LOUDNESS_TARGETS, trackStemExports } from '../src/model/exportopts.js';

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

  it('sends the WAV sample format (not 16-bit, the default) and limit=false for stems', () => {
    expect(exportParams({ format: 'wav', subtype: 'PCM_24' })).toEqual({ format: 'wav', subtype: 'PCM_24' });
    expect(exportParams({ format: 'wav', subtype: 'PCM_16' })).toEqual({ format: 'wav' });
    expect(exportParams({ format: 'mp3', subtype: 'FLOAT' })).toEqual({ format: 'mp3' });
    expect(exportParams({ format: 'wav', subtype: 'FLOAT', limit: false })).toEqual({ format: 'wav', subtype: 'FLOAT', limit: 'false' });
  });

  it('offers Off and the three loudness targets', () => {
    expect(LOUDNESS_TARGETS.map((t) => t.value)).toEqual([null, -14, -16, -9]);
  });
});

describe('trackStemExports', () => {
  const clip = { filename: 'a.wav', startTime: 0 };
  const project = {
    version: 2, masterVolume: 0.8,
    tracks: [
      { id: '1', name: 'Drums', clips: [clip] },
      { id: '2', name: 'Bass', mute: true, clips: [clip] },
      { id: '3', name: 'Drums', clips: [clip] },
      { id: '4', name: 'Empty', clips: [] },
      { id: '5', name: 'Muted clip only', clips: [{ ...clip, mute: true }] },
      { id: '6', name: 'Pad/Keys', clips: [clip] },
    ],
  };

  it('one single-track project per heard track, named after it, duplicates numbered', () => {
    const out = trackStemExports(project, 'song.wav', 'wav');
    expect(out.map((o) => o.fileName)).toEqual(['song - Drums.wav', 'song - Drums 2.wav', 'song - Pad_Keys.wav']);
    expect(out[0].project.masterVolume).toBe(0.8);
    expect(out[0].project.tracks).toHaveLength(1);
    expect(out[0].project.tracks[0]).toMatchObject({ id: '1', mute: false, solo: false });
  });

  it('follows solo like playback', () => {
    const soloed = { ...project, tracks: project.tracks.map((t) => (t.id === '6' ? { ...t, solo: true } : t)) };
    expect(trackStemExports(soloed, 'x', 'mp3').map((o) => o.fileName)).toEqual(['x - Pad_Keys.mp3']);
  });
});
