/**
 * Microphone recording on the shared AudioContext: getUserMedia (no echo cancellation,
 * noise suppression or auto gain: a musical take, not a call) -> an AudioWorklet tap that
 * collects the samples. start() resolves with the context time the first sample belongs
 * to; stop() returns the channels. The input latency the browser reports comes with it.
 */
import { audioCtx } from './context.js';

let session = null;

export function isRecording() { return !!session; }

export async function startRecording() {
  if (session) throw new Error('Already recording');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  await audioCtx.resume();
  await audioCtx.audioWorklet.addModule(new URL('./rec-worklet.js', import.meta.url));
  const source = audioCtx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(audioCtx, 'musica1-recorder', { numberOfOutputs: 1, outputChannelCount: [1] });
  const sink = audioCtx.createGain(); // keeps the tap in the rendered graph, silently
  sink.gain.value = 0;
  const blocks = [];
  node.port.onmessage = (e) => blocks.push(e.data);
  source.connect(node);
  node.connect(sink);
  sink.connect(audioCtx.destination);
  const track = stream.getAudioTracks()[0];
  const inputLatency = Number(track?.getSettings?.().latency) || 0;
  session = { stream, source, node, sink, blocks, startCtx: audioCtx.currentTime, inputLatency };
  return { startCtx: session.startCtx, inputLatency };
}

/** Stop and return {channels: Float32Array[], sampleRate, startCtx, inputLatency}. */
export function stopRecording() {
  const s = session;
  if (!s) return null;
  session = null;
  s.source.disconnect();
  s.node.disconnect();
  s.sink.disconnect();
  s.node.port.onmessage = null;
  for (const t of s.stream.getTracks()) t.stop();
  const nch = Math.max(1, ...s.blocks.map((b) => b.length));
  const frames = s.blocks.reduce((n, b) => n + (b[0]?.length || 0), 0);
  const channels = Array.from({ length: nch }, () => new Float32Array(frames));
  let at = 0;
  for (const b of s.blocks) {
    const n = b[0]?.length || 0;
    for (let c = 0; c < nch; c++) channels[c].set(b[Math.min(c, b.length - 1)], at);
    at += n;
  }
  return { channels, sampleRate: audioCtx.sampleRate, startCtx: s.startCtx, inputLatency: s.inputLatency };
}
