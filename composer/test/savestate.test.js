import { describe, it, expect } from 'vitest';
import { SaveState, hashString, isValidProjectName, formatSavedAt } from '../src/model/savestate.js';
import { History } from '../src/model/history.js';

describe('hashString', () => {
  it('is stable and distinguishes small changes', () => {
    expect(hashString('{"a":1}')).toBe(hashString('{"a":1}'));
    expect(hashString('{"a":1}')).not.toBe(hashString('{"a":2}'));
    expect(hashString('')).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe('SaveState', () => {
  it('is dirty until saved, clean again when the document returns to the saved state', () => {
    const s = new SaveState();
    expect(s.isDirty('A')).toBe(true);
    s.markSaved('A');
    expect(s.isDirty('A')).toBe(false);
    expect(s.isDirty('B')).toBe(true);
    expect(s.isDirty('A')).toBe(false); // e.g. undo back to the saved state
  });

  it('non-document changes (rename, key) mark it dirty until the next save', () => {
    const s = new SaveState();
    s.markSaved('A');
    s.markExtraDirty();
    expect(s.isDirty('A')).toBe(true);
    s.markSaved('A');
    expect(s.isDirty('A')).toBe(false);
  });

  it('can be restored from a stored hash (autosave restore)', () => {
    const s = new SaveState();
    s.restore({ hash: hashString('A') });
    expect(s.isDirty('A')).toBe(false);
    s.restore(null);
    expect(s.isDirty('A')).toBe(true);
    expect(s.record()).toEqual({ hash: null });
  });

  it('works with the undo history position', () => {
    const h = new History();
    h.reset({ v: 0 });
    const s = new SaveState();
    s.markSaved(h.current());
    h.commit('edit', { v: 1 });
    expect(s.isDirty(h.current())).toBe(true);
    h.undo();
    expect(s.isDirty(h.current())).toBe(false);
  });
});

describe('project names', () => {
  it('follows the server rule', () => {
    expect(isValidProjectName('My song 2')).toBe(true);
    expect(isValidProjectName('a-b_c.d')).toBe(true);
    expect(isValidProjectName('')).toBe(false);
    expect(isValidProjectName('.hidden')).toBe(false);
    expect(isValidProjectName('a/b')).toBe(false);
    expect(isValidProjectName('x'.repeat(65))).toBe(false);
    expect(isValidProjectName('CON')).toBe(false);
    expect(isValidProjectName('nul.txt')).toBe(false);
  });

  it('formats the save time as HH:MM', () => {
    expect(formatSavedAt(new Date(2026, 0, 1, 9, 5))).toBe('Saved 09:05');
  });
});
