import { describe, it, expect } from 'vitest';
import {
  SIDEBAR_MIN, SIDEBAR_MAX, SIDEBAR_DEFAULT, clampSidebarWidth, dragWidth, keyboardWidth, parseSidebarPrefs,
} from '../src/model/sidebarlayout.js';

describe('sidebar width', () => {
  it('has the documented limits', () => {
    expect([SIDEBAR_MIN, SIDEBAR_DEFAULT, SIDEBAR_MAX]).toEqual([220, 280, 440]);
  });

  it('clamps and rounds', () => {
    expect(clampSidebarWidth(300)).toBe(300);
    expect(clampSidebarWidth(300.6)).toBe(301);
    expect(clampSidebarWidth(100)).toBe(220);
    expect(clampSidebarWidth(9999)).toBe(440);
    expect(clampSidebarWidth('320')).toBe(320);
  });

  it('falls back to the default for unusable input', () => {
    for (const bad of [NaN, null, undefined, '', 'wide', {}, Infinity]) expect(clampSidebarWidth(bad)).toBe(280);
  });

  it('follows a drag of the handle', () => {
    expect(dragWidth(280, 280, 380)).toBe(380);
    expect(dragWidth(280, 280, 100)).toBe(220);
    expect(dragWidth(280, 280, 1000)).toBe(440);
  });

  it('resizes from the keyboard', () => {
    expect(keyboardWidth(280, 'ArrowRight')).toBe(290);
    expect(keyboardWidth(280, 'ArrowLeft', { shift: true })).toBe(240);
    expect(keyboardWidth(225, 'ArrowLeft')).toBe(220);
    expect(keyboardWidth(300, 'Home')).toBe(220);
    expect(keyboardWidth(300, 'End')).toBe(440);
    expect(keyboardWidth(300, 'Enter')).toBeNull();
  });
});

describe('parseSidebarPrefs', () => {
  it('reads stored prefs', () => {
    expect(parseSidebarPrefs('{"width":350,"collapsed":true}')).toEqual({ width: 350, collapsed: true });
    expect(parseSidebarPrefs({ width: 500, collapsed: false })).toEqual({ width: 440, collapsed: false });
  });

  it('defaults anything else', () => {
    const def = { width: 280, collapsed: false };
    expect(parseSidebarPrefs(null)).toEqual(def);
    expect(parseSidebarPrefs('nope')).toEqual(def);
    expect(parseSidebarPrefs('[1]')).toEqual(def);
    expect(parseSidebarPrefs({ width: 'x', collapsed: 'yes' })).toEqual(def);
  });
});
