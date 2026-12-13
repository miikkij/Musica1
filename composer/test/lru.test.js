import { describe, it, expect } from 'vitest';
import { ByteLRU, audioBufferBytes } from '../src/model/lru.js';

const sized = (n) => ({ n });
const sizeOf = (v) => v.n;

describe('ByteLRU', () => {
  it('stores and returns values', () => {
    const c = new ByteLRU(100, sizeOf);
    c.set('a', sized(10));
    expect(c.get('a')).toEqual({ n: 10 });
    expect(c.get('zz')).toBeUndefined();
    expect(c.bytes).toBe(10);
  });

  it('evicts least recently used entries over the byte cap', () => {
    const evicted = [];
    const c = new ByteLRU(100, sizeOf, (k) => evicted.push(k));
    c.set('a', sized(40));
    c.set('b', sized(40));
    c.get('a'); // a is now most recent
    c.set('c', sized(40));
    expect(evicted).toEqual(['b']);
    expect(c.keys()).toEqual(['a', 'c']);
    expect(c.bytes).toBe(80);
  });

  it('keeps an oversized newest entry rather than evicting it', () => {
    const c = new ByteLRU(50, sizeOf);
    c.set('a', sized(10));
    c.set('big', sized(80));
    expect(c.keys()).toEqual(['big']);
    expect(c.bytes).toBe(80);
  });

  it('never evicts pinned keys and leaves them out of the budget', () => {
    const evicted = [];
    const c = new ByteLRU(100, sizeOf, (k) => evicted.push(k));
    c.setPinned(['timeline']);
    c.set('timeline', sized(90));
    c.set('p1', sized(60));
    c.set('p2', sized(60)); // p1 + p2 = 120 unpinned: p1 goes, the pinned oldest stays
    expect(evicted).toEqual(['p1']);
    expect(c.keys()).toEqual(['timeline', 'p2']);
    expect(c.budgetBytes).toBe(60);
    // Unpinned: back in the budget and counted as just used, so the older p2 is trimmed.
    c.setPinned([]);
    expect(evicted).toEqual(['p1', 'p2']);
    expect(c.keys()).toEqual(['timeline']);
  });

  it('replaces existing keys and tracks bytes on delete/clear', () => {
    const c = new ByteLRU(100, sizeOf);
    c.set('a', sized(10));
    c.set('a', sized(30));
    expect(c.bytes).toBe(30);
    expect(c.size).toBe(1);
    expect(c.delete('a')).toBe(true);
    expect(c.delete('a')).toBe(false);
    expect(c.bytes).toBe(0);
    c.set('x', sized(5));
    c.clear();
    expect(c.size).toBe(0);
    expect(c.bytes).toBe(0);
  });

  it('estimates AudioBuffer bytes', () => {
    expect(audioBufferBytes({ length: 44100, numberOfChannels: 2 })).toBe(44100 * 2 * 4);
    expect(audioBufferBytes(null)).toBe(0);
  });
});
