import { describe, it, expect } from 'vitest';
import { projectFiles, formatBytes } from '../src/model/cleanup.js';

describe('disk cleanup helpers', () => {
  it('keeps every file the open project plays or was derived from', () => {
    const doc = { tracks: [
      { clips: [{ filename: 'Stretched/a_120bpm.wav', meta: { derivedFrom: 'Loops/a.wav' } }, { filename: 'Loops/b.wav' }] },
      { clips: [{ filename: 'Loops/b.wav', meta: {} }] },
    ] };
    expect(projectFiles(doc).sort()).toEqual(['Loops/a.wav', 'Loops/b.wav', 'Stretched/a_120bpm.wav']);
    expect(projectFiles(null)).toEqual([]);
  });

  it('reads sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(12 * 1024 * 1024)).toBe('12 MB');
    expect(formatBytes(3.25 * 1024 ** 3)).toBe('3.3 GB');
  });
});
