import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The engine modules reach the audio player and the buffer cache (browser-only) on import.
vi.mock('../src/audio/player.js', () => ({ seek: vi.fn(), getPlayhead: () => 0, isPlaying: () => false, setOnTick: vi.fn() }));
vi.mock('../src/audio/buffers.js', () => ({ loadAudioBuffer: vi.fn(), getCachedBuffer: () => null, clearBufferCache: vi.fn() }));

const { DRAGS } = await import('../src/engine/drags.js');

describe('drag registry', () => {
  it('has a move and an end handler for every drag type onMouseDown starts', () => {
    const input = readFileSync(fileURLToPath(new URL('../src/engine/input.js', import.meta.url)), 'utf8');
    const started = new Set([...input.matchAll(/dragState = \{\s*type: '(\w+)'/g)].map((m) => m[1]));
    expect(started.size).toBeGreaterThanOrEqual(10);
    for (const type of started) {
      expect(DRAGS[type], type).toBeDefined();
      expect(typeof DRAGS[type].move, type).toBe('function');
      expect(typeof DRAGS[type].end, type).toBe('function');
    }
    // and no handler is dead code
    expect(Object.keys(DRAGS).sort()).toEqual([...started].sort());
  });
});
