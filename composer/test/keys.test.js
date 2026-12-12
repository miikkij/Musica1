import { describe, it, expect } from 'vitest';
import { textEntryKind, shortcutAllowedIn, TYPING_SHORTCUTS } from '../src/model/keys.js';

describe('shortcuts while typing', () => {
  it('classifies focused elements', () => {
    expect(textEntryKind({ tagName: 'INPUT', type: 'text' })).toBe('text');
    expect(textEntryKind({ tagName: 'INPUT', type: 'search' })).toBe('text');
    expect(textEntryKind({ tagName: 'INPUT' })).toBe('text');
    expect(textEntryKind({ tagName: 'TEXTAREA' })).toBe('text');
    expect(textEntryKind({ tagName: 'DIV', isContentEditable: true })).toBe('text');
    expect(textEntryKind({ tagName: 'SELECT' })).toBe('select');
    expect(textEntryKind({ tagName: 'INPUT', type: 'range' })).toBeNull();
    expect(textEntryKind({ tagName: 'INPUT', type: 'checkbox' })).toBeNull();
    expect(textEntryKind({ tagName: 'BUTTON' })).toBeNull();
    expect(textEntryKind(null)).toBeNull();
  });

  it('lets only the whitelist through in text fields; undo/redo also from a select', () => {
    expect(TYPING_SHORTCUTS).toEqual(['Ctrl+S', 'Ctrl+K', 'Ctrl+Enter']);
    for (const k of ['Ctrl+S', 'Ctrl+K', 'Ctrl+Enter']) {
      expect(shortcutAllowedIn('text', k)).toBe(true);
      expect(shortcutAllowedIn('select', k)).toBe(true);
    }
    for (const k of ['Ctrl+Z', 'Ctrl+Shift+Z', 'Ctrl+Y']) {
      expect(shortcutAllowedIn('text', k)).toBe(false); // the field's own undo
      expect(shortcutAllowedIn('select', k)).toBe(true);
    }
    for (const k of ['Ctrl+B', 'Ctrl+A', 'Ctrl+C', 'Ctrl+V', 'Space', 'D', 'Delete', null]) {
      expect(shortcutAllowedIn('text', k)).toBe(false);
    }
    expect(shortcutAllowedIn(null, 'D')).toBe(true);
  });
});
