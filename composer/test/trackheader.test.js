import { describe, it, expect } from 'vitest';
import {
  volumeToDb, formatDb, panAfterDrag, clampTrackHeight, headerLayout, headerHitTest,
  TRACK_HEIGHT_DEFAULT, TRACK_HEIGHT_MIN, TRACK_HEIGHT_MAX, HEADER_WIDTH,
} from '../src/model/trackheader.js';

describe('volume in dB', () => {
  it('maps the stored 0..1 gain to dB without changing it', () => {
    expect(volumeToDb(1)).toBeCloseTo(0, 9);
    expect(volumeToDb(0.5)).toBeCloseTo(-6.0206, 3);
    expect(volumeToDb(0)).toBe(-Infinity);
  });

  it('formats a readout', () => {
    expect(formatDb(1)).toBe('0.0 dB');
    expect(formatDb(0.5)).toBe('-6.0 dB');
    expect(formatDb(0)).toBe('-∞ dB');
    expect(formatDb(0.00001)).toBe('-∞ dB'); // below -80 dB reads as silence
  });
});

describe('pan knob', () => {
  it('dragging up turns right, down turns left, clamped to -1..1', () => {
    expect(panAfterDrag(0, -50)).toBeCloseTo(0.5, 6);
    expect(panAfterDrag(0, 50)).toBeCloseTo(-0.5, 6);
    expect(panAfterDrag(0.8, -100)).toBe(1);
    expect(panAfterDrag(-0.8, 100)).toBe(-1);
  });

  it('has a detent at the centre', () => {
    expect(panAfterDrag(0.3, 28)).toBe(0);
    expect(panAfterDrag(0, 1)).toBe(0);
  });
});

describe('track height', () => {
  it('clamps to min/max and treats junk as the default', () => {
    expect(clampTrackHeight(10)).toBe(TRACK_HEIGHT_MIN);
    expect(clampTrackHeight(10000)).toBe(TRACK_HEIGHT_MAX);
    expect(clampTrackHeight(123.6)).toBe(124);
    expect(clampTrackHeight('x')).toBe(TRACK_HEIGHT_DEFAULT);
    expect(clampTrackHeight(undefined)).toBe(TRACK_HEIGHT_DEFAULT);
  });
});

describe('header layout', () => {
  const controls = ['swatch', 'del', 'mute', 'solo', 'auto', 'pan', 'volume'];

  it('every control is a hit target of at least 20 px and fits the header', () => {
    for (const h of [TRACK_HEIGHT_MIN, TRACK_HEIGHT_DEFAULT, TRACK_HEIGHT_MAX]) {
      const L = headerLayout(h);
      for (const k of controls) {
        expect(L[k], `${k} at ${h}`).toBeTruthy();
        expect(L[k].w).toBeGreaterThanOrEqual(20);
        expect(L[k].h).toBeGreaterThanOrEqual(20);
        expect(L[k].x + L[k].w).toBeLessThanOrEqual(HEADER_WIDTH);
        expect(L[k].y + L[k].h).toBeLessThanOrEqual(h);
      }
    }
  });

  it('shows the meter only when there is room', () => {
    expect(headerLayout(TRACK_HEIGHT_MIN).meter).toBeNull();
    expect(headerLayout(TRACK_HEIGHT_DEFAULT).meter).toBeTruthy();
  });

  it('hit-tests controls, the colour strip, the resize edge and the name', () => {
    const h = TRACK_HEIGHT_DEFAULT;
    const L = headerLayout(h);
    const mid = (r) => [r.x + r.w / 2, r.y + r.h / 2];
    for (const k of controls) expect(headerHitTest(L, ...mid(L[k]))).toBe(k === 'swatch' ? 'color' : k === 'del' ? 'delete' : k);
    expect(headerHitTest(L, 2, 60)).toBe('color');        // the colour strip on the left edge
    expect(headerHitTest(L, 80, h - 2)).toBe('resize');    // bottom edge
    expect(headerHitTest(L, 80, 14)).toBe('name');
  });
});
