import { describe, it, expect } from 'vitest';
import { DEFAULT_GEN_OPTS, SAMPLERS, sanitizeGenOpts } from '../src/model/genopts.js';

describe('sanitizeGenOpts', () => {
  it('keeps valid values', () => {
    const o = sanitizeGenOpts({ seed: 42, steps: 75, cfg_scale: 5.5, sampler_type: 'k-heun', sigma_min: 0.1,
      sigma_max: 300, cfg_rescale: 0.4, negative_prompt: 'noise', summaryMode: 'advanced' });
    expect(o).toEqual({ seed: 42, steps: 75, cfg_scale: 5.5, sampler_type: 'k-heun', sigma_min: 0.1,
      sigma_max: 300, cfg_rescale: 0.4, negative_prompt: 'noise', summaryMode: 'advanced' });
  });

  it('replaces anything invalid with the default, field by field', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const o = sanitizeGenOpts({ seed: evil, steps: '12', cfg_scale: NaN, sampler_type: evil, sigma_min: -1,
      sigma_max: Infinity, cfg_rescale: 7, negative_prompt: 5, summaryMode: evil, extra: evil });
    expect(o).toEqual({ ...DEFAULT_GEN_OPTS });
    expect(o.extra).toBeUndefined();
  });

  it('rounds integers, clamps steps, accepts seed 0, keeps strings as plain text', () => {
    const o = sanitizeGenOpts({ seed: 0, steps: 75.6, negative_prompt: '</textarea><b>x</b>' });
    expect(o.seed).toBe(0);
    expect(o.steps).toBe(76);
    expect(sanitizeGenOpts({ steps: 5000 }).steps).toBe(500);
    expect(o.negative_prompt).toBe('</textarea><b>x</b>');
    expect(sanitizeGenOpts({ negative_prompt: 'x'.repeat(5000) }).negative_prompt).toHaveLength(1000);
  });

  it('merges onto a base and ignores non-objects', () => {
    expect(sanitizeGenOpts({ steps: 50 }, { ...DEFAULT_GEN_OPTS, seed: 9 })).toMatchObject({ steps: 50, seed: 9 });
    expect(sanitizeGenOpts(null)).toEqual(DEFAULT_GEN_OPTS);
    expect(sanitizeGenOpts('x')).toEqual(DEFAULT_GEN_OPTS);
    expect(SAMPLERS).toContain(DEFAULT_GEN_OPTS.sampler_type);
  });
});
