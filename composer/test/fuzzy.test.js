import { describe, it, expect } from 'vitest';
import { fuzzyMatch, fuzzyFilter } from '../src/model/fuzzy.js';
import { eventToKey, normalizeKey, formatKey } from '../src/model/keys.js';

describe('fuzzyMatch', () => {
  it('matches subsequences case-insensitively and returns the matched indices', () => {
    const m = fuzzyMatch('zf', 'Zoom to Fit');
    expect(m).not.toBeNull();
    expect(m.indices).toEqual([0, 8]);
    expect(fuzzyMatch('xyz', 'Zoom to Fit')).toBeNull();
    expect(fuzzyMatch('', 'anything')).toEqual({ score: 0, indices: [] });
  });

  it('prefers prefixes, word starts and consecutive runs', () => {
    const s = (q, t) => fuzzyMatch(q, t).score;
    expect(s('exp', 'Export mix')).toBeGreaterThan(s('exp', 'Duplicate selection expanded'));
    expect(s('sm', 'Save Mix')).toBeGreaterThan(s('sm', 'Assume'));
    expect(s('loop', 'Loop on/off')).toBeGreaterThan(s('loop', 'Lots of options'));
  });
});

describe('fuzzyFilter', () => {
  const items = ['Play / stop', 'Export mix...', 'Undo', 'Redo', 'Toggle loop', 'Add marker at playhead'];

  it('ranks the best matches first and drops non-matches', () => {
    const out = fuzzyFilter('loop', items, (x) => x).map((r) => r.item);
    expect(out[0]).toBe('Toggle loop');
    expect(out).not.toContain('Undo');
  });

  it('keeps the original order for an empty query', () => {
    expect(fuzzyFilter('', items, (x) => x).map((r) => r.item)).toEqual(items);
  });

  it('can search extra keywords without highlighting them', () => {
    const out = fuzzyFilter('bounce', [{ label: 'Export mix...', keywords: 'render bounce wav mp3' }], (x) => x.label, (x) => x.keywords);
    expect(out).toHaveLength(1);
    expect(out[0].indices).toEqual([]);
  });
});

describe('keys', () => {
  const ev = (key, mods = {}) => ({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });

  it('turns keyboard events into canonical shortcut strings', () => {
    expect(eventToKey(ev('z', { ctrlKey: true }))).toBe('Ctrl+Z');
    expect(eventToKey(ev('Z', { ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+Z');
    expect(eventToKey(ev('k', { metaKey: true }))).toBe('Ctrl+K');
    expect(eventToKey(ev(' '))).toBe('Space');
    expect(eventToKey(ev('D', { shiftKey: true }))).toBe('D'); // plain letters ignore Shift
    expect(eventToKey(ev('+', { shiftKey: true }))).toBe('+');
    expect(eventToKey(ev('Delete'))).toBe('Delete');
    expect(eventToKey(ev('Control', { ctrlKey: true }))).toBeNull();
  });

  it('normalises written shortcuts and formats them for display', () => {
    expect(normalizeKey('ctrl+shift+z')).toBe('Ctrl+Shift+Z');
    expect(normalizeKey('space')).toBe('Space');
    expect(normalizeKey('Del')).toBe('Delete');
    expect(formatKey('Delete')).toBe('Del');
    expect(formatKey('Ctrl+Shift+Z')).toBe('Ctrl+Shift+Z');
    expect(formatKey('Space')).toBe('Space');
  });
});
