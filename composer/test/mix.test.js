import { describe, it, expect } from 'vitest';
import { isAudible, trackGain, effectiveGain, equalPowerPan, panLabel } from '../src/model/mix.js';

const t = (o = {}) => ({ volume: 1, mute: false, solo: false, automation: [], ...o });

describe('mix rules (contract 2)', () => {
  it('applies mute and solo', () => {
    const a = t(), b = t({ mute: true }), c = t({ solo: true });
    expect(isAudible(a, [a, b])).toBe(true);
    expect(isAudible(b, [a, b])).toBe(false);
    expect(isAudible(a, [a, c])).toBe(false);
    expect(isAudible(c, [a, c])).toBe(true);
    // muted beats solo
    const d = t({ solo: true, mute: true });
    expect(isAudible(d, [d])).toBe(false);
  });

  it('multiplies master, track volume and automation instead of replacing', () => {
    const a = t({ volume: 0.5, automation: [{ time: 0, value: 0.5 }, { time: 4, value: 1 }] });
    expect(trackGain(a, [a])).toBe(0.5);
    expect(effectiveGain(0.8, a, [a], 0)).toBeCloseTo(0.8 * 0.5 * 0.5);
    expect(effectiveGain(0.8, a, [a], 2)).toBeCloseTo(0.8 * 0.5 * 0.75);
    expect(effectiveGain(1, t({ volume: 0.3 }), [t()], 10)).toBeCloseTo(0.3);
  });

  it('is zero for inaudible tracks', () => {
    const a = t({ mute: true });
    expect(effectiveGain(1, a, [a], 0)).toBe(0);
  });

  it('pans with equal power', () => {
    const [l0, r0] = equalPowerPan(0);
    expect(l0).toBeCloseTo(Math.SQRT1_2);
    expect(r0).toBeCloseTo(Math.SQRT1_2);
    expect(equalPowerPan(-1)[0]).toBeCloseTo(1);
    expect(equalPowerPan(-1)[1]).toBeCloseTo(0);
    expect(equalPowerPan(1)[1]).toBeCloseTo(1);
    const [l, r] = equalPowerPan(0.37);
    expect(l * l + r * r).toBeCloseTo(1);
    expect(equalPowerPan(5)).toEqual(equalPowerPan(1));
  });

  it('labels pan values', () => {
    expect(panLabel(0)).toBe('C');
    expect(panLabel(-0.25)).toBe('L25');
    expect(panLabel(1)).toBe('R100');
  });
});
