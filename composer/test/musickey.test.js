import { describe, it, expect } from 'vitest';
import {
  parseKey, shortKey, keysCompatible, transposeKey, bpmMismatch, formatBpm, clipBadge,
  tonicName, spellKey, keyDescription, keyChoices, parseKeyChoice, AUTO_KEY_CHOICE,
  clipKeyStates, keyOverrideResync,
} from '../src/model/musickey.js';

describe('key override resync after undo/redo', () => {
  const track = (...clips) => ({ clips });
  const clip = (filename, meta) => ({ filename, meta });
  it('re-posts the key of files whose key changed; auto when it is no longer manual', () => {
    const before = clipKeyStates([track(clip('a.wav', { key: 'F minor', keySource: 'manual' }), clip('b.wav', { key: 'C major' }))]);
    const after = clipKeyStates([
      track(clip('a.wav', { key: 'D# major' })),
      track(clip('b.wav', { key: 'C major' }), clip('c.wav', { key: 'G major', keySource: 'manual' })),
    ]);
    expect(keyOverrideResync(before, after)).toEqual([{ filename: 'a.wav', key: null, scale: null }]);
    expect(keyOverrideResync(after, before)).toEqual([{ filename: 'a.wav', key: 'F', scale: 'minor' }]);
  });

  it('spells the manual key the way the backend expects (sharps)', () => {
    const before = clipKeyStates([track(clip('a.wav', { key: 'C major' }))]);
    const after = clipKeyStates([track(clip('a.wav', { key: 'Eb minor', keySource: 'manual' }))]);
    expect(keyOverrideResync(before, after)).toEqual([{ filename: 'a.wav', key: 'D#', scale: 'minor' }]);
    expect(keyOverrideResync(before, before)).toEqual([]);
  });
});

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
    expect(shortKey('F# minor')).toBe('F#m');
    expect(shortKey('nonsense')).toBe('');
  });
});

describe('conventional key spelling', () => {
  // Flats for F, Bb, Eb, Ab, Db, Gb major and D, G, C, F, Bb, Eb minor; sharps otherwise.
  const MAJOR = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const MINOR = ['Cm', 'C#m', 'Dm', 'Ebm', 'Em', 'Fm', 'F#m', 'Gm', 'G#m', 'Am', 'Bbm', 'Bm'];

  it('spells every major and minor key', () => {
    for (let t = 0; t < 12; t++) {
      expect(shortKey({ tonic: t, scale: 'major' })).toBe(MAJOR[t]);
      expect(shortKey({ tonic: t, scale: 'minor' })).toBe(MINOR[t]);
      expect(tonicName(t, 'major') + '').toBe(MAJOR[t]);
    }
  });

  it('respells the analysis (sharp) names', () => {
    expect(shortKey('D# major')).toBe('Eb');
    expect(shortKey('F# major')).toBe('Gb');
    expect(shortKey('A# minor')).toBe('Bbm');
    expect(shortKey('G# minor')).toBe('G#m');
    expect(shortKey('C# major')).toBe('Db');
    expect(shortKey('Db minor')).toBe('C#m');
    expect(spellKey('D# minor')).toBe('Eb minor');
    expect(spellKey('A minor')).toBe('A minor');
    expect(spellKey('x')).toBe('');
    expect(tonicName(-2, 'minor')).toBe('Bb');
  });

  it('describes the key for the badge tooltip', () => {
    expect(keyDescription({ key: 'D# major', keyConfidence: 0.8166 })).toBe('Key: Eb major (detected, confidence 0.82)');
    expect(keyDescription({ key: 'A minor' })).toBe('Key: A minor (detected)');
    expect(keyDescription({ key: 'F minor', keySource: 'manual', keyConfidence: 0.3 })).toBe('Key: F minor (set by hand)');
    expect(keyDescription({ key: 'A# minor', keySource: 'generator', keyConfidence: 1 })).toBe('Key: Bb minor (from the generator)');
    expect(keyDescription({ key: null })).toBe('');
    expect(keyDescription(null)).toBe('');
  });
});

describe('key correction choices', () => {
  it('lists Auto and the 24 spelled keys, marking the current one', () => {
    const list = keyChoices('D# major');
    expect(list).toHaveLength(25);
    expect(list[0]).toBe(AUTO_KEY_CHOICE);
    expect(list.slice(1, 7)).toEqual(['C major', 'C minor', 'Db major', 'C# minor', 'D major', 'D minor']);
    expect(list).toContain('Eb major ✓');
    expect(list.filter((l) => l.endsWith('✓'))).toHaveLength(1);
    expect(keyChoices(null).some((l) => l.endsWith('✓'))).toBe(false);
  });

  it('parses a picked option into the API body', () => {
    expect(parseKeyChoice(AUTO_KEY_CHOICE)).toEqual({ auto: true });
    expect(parseKeyChoice('Eb minor')).toEqual({ key: 'D#', scale: 'minor' });
    expect(parseKeyChoice('Eb major ✓')).toEqual({ key: 'D#', scale: 'major' });
    expect(parseKeyChoice('F# minor')).toEqual({ key: 'F#', scale: 'minor' });
    expect(parseKeyChoice('C major')).toEqual({ key: 'C', scale: 'major' });
    expect(parseKeyChoice('Cm')).toBeNull();
    expect(parseKeyChoice('H major')).toBeNull();
    expect(parseKeyChoice(null)).toBeNull();
    for (const label of keyChoices().slice(1)) expect(parseKeyChoice(label)).not.toBeNull();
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
      .toEqual({ bpmText: '128', keyText: 'Ab', bpmWarn: false, keyWarn: false });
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
