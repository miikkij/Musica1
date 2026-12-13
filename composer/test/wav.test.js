import { describe, it, expect } from 'vitest';
import { encodeWav, recordingPlacement } from '../src/model/wav.js';

describe('recordings', () => {
  it('encodes a float WAV', () => {
    const buf = encodeWav([new Float32Array([0, 0.5]), new Float32Array([1, -1])], 48000);
    const v = new DataView(buf);
    expect(String.fromCharCode(...new Uint8Array(buf, 0, 4))).toBe('RIFF');
    expect(v.getUint16(20, true)).toBe(3);          // IEEE float
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(24, true)).toBe(48000);
    expect(v.getUint32(40, true)).toBe(16);
    expect([v.getFloat32(44, true), v.getFloat32(48, true), v.getFloat32(52, true), v.getFloat32(56, true)]).toEqual([0, 1, 0.5, -1]);
  });

  it('places the take where it was played, minus the latency', () => {
    // Recorder from ctx 10 s, playback of timeline 4 s at ctx 12 s (count-in), 30 ms latency.
    const p = recordingPlacement({ timelineStart: 4, playCtx: 12, recordCtx: 10, latency: 0.03, frames: 48000 * 6, sampleRate: 48000 });
    expect(p.startTime).toBe(4);
    expect(p.offset).toBeCloseTo(2.03, 9);
    expect(p.duration).toBeCloseTo(3.97, 9);
    expect(recordingPlacement({ timelineStart: 0, playCtx: 1, recordCtx: 0, latency: 0, frames: 4800, sampleRate: 48000 })).toBeNull();
  });
});
