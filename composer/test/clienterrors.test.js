import { describe, it, expect } from 'vitest';
import { describeClientError, rateLimiter } from '../src/model/clienterrors.js';

describe('client errors', () => {
  it('describes errors and skips the ones already shown or browser noise', () => {
    const e = new TypeError('x is undefined');
    expect(describeClientError(e)).toMatchObject({ message: 'x is undefined' });
    expect(describeClientError(e).stack).toContain('x is undefined');
    expect(describeClientError('plain reason')).toEqual({ message: 'plain reason', stack: '' });
    expect(describeClientError(null, 'Script error.')).toEqual({ message: 'Script error.', stack: '' });
    expect(describeClientError(Object.assign(new Error('c'), { cancelled: true }))).toBeNull();
    expect(describeClientError(Object.assign(new Error('s'), { stale: true }))).toBeNull();
    expect(describeClientError(Object.assign(new Error('j'), { jobFailed: true }))).toBeNull();
    expect(describeClientError(new Error('ResizeObserver loop completed with undelivered notifications.'))).toBeNull();
    expect(describeClientError('x'.repeat(5000)).message).toHaveLength(2000);
  });

  it('rate limits over a sliding window', () => {
    let t = 0;
    const allow = rateLimiter(2, 1000, () => t);
    expect([allow(), allow(), allow()]).toEqual([true, true, false]);
    t = 999;
    expect(allow()).toBe(false);
    t = 1000;
    expect(allow()).toBe(true);
  });
});
