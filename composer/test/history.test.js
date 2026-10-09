import { describe, it, expect } from 'vitest';
import { History } from '../src/model/history.js';

function clock() {
  let t = 0;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

describe('History', () => {
  it('pushes, undoes and redoes', () => {
    const h = new History();
    h.reset({ v: 0 });
    expect(h.canUndo()).toBe(false);
    expect(h.commit('one', { v: 1 })).toBe(true);
    expect(h.commit('two', { v: 2 })).toBe(true);
    expect(h.undoLabel()).toBe('two');
    expect(h.undo()).toEqual({ v: 1 });
    expect(h.undo()).toEqual({ v: 0 });
    expect(h.undo()).toBeNull();
    expect(h.redoLabel()).toBe('one');
    expect(h.redo()).toEqual({ v: 1 });
    expect(h.redo()).toEqual({ v: 2 });
    expect(h.redo()).toBeNull();
  });

  it('ignores commits that do not change the state', () => {
    const h = new History();
    h.reset({ v: 0 });
    expect(h.commit('noop', { v: 0 })).toBe(false);
    expect(h.info().size).toBe(1);
  });

  it('returns copies, not shared references', () => {
    const h = new History();
    const s = { list: [1] };
    h.reset(s);
    h.commit('x', { list: [1, 2] });
    s.list.push(99);
    const back = h.undo();
    expect(back).toEqual({ list: [1] });
    back.list.push(5);
    expect(h.redo()).toEqual({ list: [1, 2] });
    expect(h.undo()).toEqual({ list: [1] });
  });

  it('truncates the redo branch on a new commit', () => {
    const h = new History();
    h.reset({ v: 0 });
    h.commit('a', { v: 1 });
    h.commit('b', { v: 2 });
    h.undo();
    h.commit('c', { v: 3 });
    expect(h.canRedo()).toBe(false);
    expect(h.info().labels).toEqual(['Open', 'a', 'c']);
    expect(h.undo()).toEqual({ v: 1 });
  });

  it('caps the number of entries', () => {
    const h = new History({ limit: 5 });
    h.reset({ v: 0 });
    for (let i = 1; i <= 10; i++) h.commit(`s${i}`, { v: i });
    expect(h.info().size).toBe(5);
    let last;
    while (h.canUndo()) last = h.undo();
    expect(last).toEqual({ v: 6 });
  });

  it('coalesces commits with the same key inside the window', () => {
    const now = clock();
    const h = new History({ now, coalesceMs: 500 });
    h.reset({ vol: 1 });
    h.commit('Volume', { vol: 0.9 }, { coalesceKey: 'vol:t1' });
    now.advance(100);
    h.commit('Volume', { vol: 0.8 }, { coalesceKey: 'vol:t1' });
    now.advance(100);
    h.commit('Volume', { vol: 0.7 }, { coalesceKey: 'vol:t1' });
    expect(h.info().size).toBe(2);
    expect(h.undo()).toEqual({ vol: 1 });
    expect(h.redo()).toEqual({ vol: 0.7 });
  });

  it('does not coalesce across keys, after the window, or into an undone state', () => {
    const now = clock();
    const h = new History({ now, coalesceMs: 500 });
    h.reset({ a: 0, b: 0 });
    h.commit('A', { a: 1, b: 0 }, { coalesceKey: 'a' });
    h.commit('B', { a: 1, b: 1 }, { coalesceKey: 'b' });
    now.advance(1000);
    h.commit('B', { a: 1, b: 2 }, { coalesceKey: 'b' });
    expect(h.info().size).toBe(4);
    h.undo();
    h.commit('B', { a: 1, b: 3 }, { coalesceKey: 'b' });
    expect(h.info().labels).toEqual(['Open', 'A', 'B', 'B']);
    expect(h.undo()).toEqual({ a: 1, b: 1 });
  });

  it('drops a coalesced run that ends where it started', () => {
    const h = new History();
    h.reset({ v: 1 });
    h.commit('Volume', { v: 0.5 }, { coalesceKey: 'v' });
    h.commit('Volume', { v: 1 }, { coalesceKey: 'v' });
    expect(h.canUndo()).toBe(false);
  });

  it('treats one gesture as one entry when committed once on release', () => {
    const h = new History();
    h.reset({ x: 0 });
    // A drag mutates the live model many times but commits only on pointerup.
    const live = { x: 0 };
    for (let i = 1; i <= 30; i++) live.x = i;
    h.commit('Move clip', live);
    expect(h.info().size).toBe(2);
    expect(h.undo()).toEqual({ x: 0 });
  });

  it('commit before reset seeds the base', () => {
    const h = new History();
    expect(h.commit('x', { v: 1 })).toBe(false);
    expect(h.canUndo()).toBe(false);
    expect(h.commit('y', { v: 2 })).toBe(true);
    expect(h.undo()).toEqual({ v: 1 });
  });
});
