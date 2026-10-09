import { describe, it, expect } from 'vitest';
import {
  parseKey, shortKey, keysCompatible, transposeKey, bpmMismatch, formatBpm, clipBadge,
} from '../src/model/musickey.js';

describe('parseKey / shortKey', () => {
  it('parses analysis, project and short forms', () => {
    expect(parseKey('A minor')).toEqual({ tonic: 9, scale: 'minor' });
    expect(parseKey('F# major')).toEqual({ tonic: 6, scale: 'major' });
    expect(parseKey('Am')).toEqual({ tonic: 9, scale: 'minor' });
    expect(parseKey('Eb major')).toEqual({ tonic: 3, scale: 'major' });
    expect(parseKey('C')).toEqual({ tonic: 0, scale: 'major' });
    expect(parseKey('Bbm')).toEqual({ tonic: 10, scale: 'minor' });
    expect(parseKey('H minor')).toBeNull();
    expect(parseKey(null)).toBeNull();
  });

  it('formats badges', () => {
    expect(shortKey('A minor')).toBe('Am');
    expect(shortKey('F# major')).toBe('F#');
    expect(shortKey('nonsense')).toBe('');
  });
});

describe('key compatibility', () => {
  it('accepts the same key and relative major/minor', () => {
    expect(keysCompatible('A minor', 'A minor')).toBe(true);
    expect(keysCompatible('A minor', 'C major')).toBe(true);
    expect(keysCompatible('D# major', 'C minor')).toBe(true);
  });

  it('flags clashes, ignores unknowns', () => {
    expect(keysCompatible('A minor', 'F# major')).toBe(false);
    expect(keysCompatible('C major', 'C minor')).toBe(false);
    expect(keysCompatible(null, 'C minor')).toBe(true);
  });

  it('transposes with wrap-around', () => {
    expect(transposeKey('A minor', 3)).toBe('C minor');
    expect(transposeKey('C major', -1)).toBe('B major');
    expect(transposeKey('G major', 12)).toBe('G major');
    expect(transposeKey(undefined, 2)).toBeNull();
  });
});

describe('tempo', () => {
  it('flags differences beyond 0.5 BPM', () => {
    expect(bpmMismatch(120, 120)).toBe(false);
    expect(bpmMismatch(120.4, 120)).toBe(false);
    expect(bpmMismatch(121, 120)).toBe(true);
    expect(bpmMismatch(null, 120)).toBe(false);
    expect(formatBpm(128)).toBe('128');
    expect(formatBpm(127.66)).toBe('127.7');
  });
});

describe('clipBadge', () => {
  const project = { projectBpm: 128, projectKey: 'F minor' };

  it('builds text and warnings', () => {
    expect(clipBadge({ bpm: 128, key: 'G# major', keyConfidence: 0.8 }, project))
      .toEqual({ bpmText: '128', keyText: 'G#', bpmWarn: false, keyWarn: false });
    expect(clipBadge({ bpm: 120, key: 'E minor', keyConfidence: 0.8 }, project))
      .toEqual({ bpmText: '120', keyText: 'Em', bpmWarn: true, keyWarn: true });
  });

  it('suppresses key clashes for weak estimates and handles missing data', () => {
    expect(clipBadge({ key: 'E minor', keyConfidence: 0.2 }, project).keyWarn).toBe(false);
    expect(clipBadge({}, project)).toBeNull();
    expect(clipBadge(null, project)).toBeNull();
    expect(clipBadge({ bpm: 128 }, project)).toEqual({ bpmText: '128', keyText: '', bpmWarn: false, keyWarn: false });
  });
});
