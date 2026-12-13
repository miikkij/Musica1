/**
 * WAV encoding for recordings (32-bit float, interleaved), and the recording placement
 * maths. Pure, no DOM.
 */

/** A 32-bit float WAV of the channels (Float32Array each, same length). */
export function encodeWav(channels, sampleRate) {
  const nch = channels.length;
  const frames = channels[0]?.length || 0;
  const dataBytes = frames * nch * 4;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + dataBytes, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 3, true); v.setUint16(22, nch, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * nch * 4, true); v.setUint16(32, nch * 4, true); v.setUint16(34, 32, true);
  str(36, 'data'); v.setUint32(40, dataBytes, true);
  let o = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < nch; c++) { v.setFloat32(o, channels[c][i], true); o += 4; }
  }
  return buf;
}

/**
 * Where a recording goes: what it captured at context time c was played (heard) at
 * timeline `timelineStart + (c − latency − playCtx)`, with latency = input + output latency
 * (+ a manual offset). So the clip starts at `timelineStart`, `offset` seconds into the file.
 * @returns {{startTime: number, offset: number, duration: number} | null} null when too short
 */
export function recordingPlacement({ timelineStart, playCtx, recordCtx, latency, frames, sampleRate }) {
  const offset = Math.max(0, playCtx + latency - recordCtx);
  const duration = frames / sampleRate - offset;
  return duration > 0.05 ? { startTime: timelineStart, offset, duration } : null;
}
