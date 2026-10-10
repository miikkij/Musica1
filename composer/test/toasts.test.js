import { describe, it, expect } from 'vitest';
import { toastsToEvict, toastDuration, MAX_TOASTS, ERROR_MIN_MS } from '../src/model/toasts.js';

describe('toast stack policy', () => {
  it('keeps at most MAX_TOASTS, dropping the oldest non-errors first', () => {
    expect(MAX_TOASTS).toBe(4);
    expect(toastsToEvict(['info', 'info', 'info'])).toEqual([]);
    expect(toastsToEvict(['info', 'info', 'info', 'info', 'info'])).toEqual([0]);
    expect(toastsToEvict(['error', 'info', 'info', 'info', 'info'])).toEqual([1]);
    expect(toastsToEvict(['error', 'info', 'error', 'info', 'info', 'info'])).toEqual([1, 3]);
  });

  it('drops the oldest errors only when nothing else is left, never the newest toast', () => {
    expect(toastsToEvict(['error', 'error', 'error', 'error', 'info'])).toEqual([0]);
    expect(toastsToEvict(['error', 'error', 'error', 'error', 'error'])).toEqual([0]);
    expect(toastsToEvict(['info', 'info'], 1)).toEqual([0]);
  });

  it('keeps errors on screen longer', () => {
    expect(toastDuration('info', 3000)).toBe(3000);
    expect(toastDuration('error', 3000)).toBe(ERROR_MIN_MS);
    expect(toastDuration('error', 20000)).toBe(20000);
  });
});
