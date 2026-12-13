/**
 * Recording: the transport's ● Rec button (Alt+R) records the microphone while the project
 * plays from the playhead (after the count-in, loop off for the take), then imports the take
 * (POST /api/clips/import, Imported/Recording….wav) and places it where it was played:
 * compensated by the browser's input + output latency and a manual offset (palette), on the
 * selected track, as a take lane when clips already play there (comp it like any take), else
 * on a new "Recording" track. A recorded idea can then feed Generate's style transfer (RC
 * Gradio "use selected clip"). One undo step.
 */
import { importAudioFile } from '../api.js';
import * as player from '../audio/player.js';
import { audioCtx } from '../audio/context.js';
import { startRecording, stopRecording, isRecording } from '../audio/recorder.js';
import { getSelectedClip, getSelectedTrack, requestDraw, selectClips } from '../engine.js';
import { placeRecording, documentGeneration, trackOfClip } from '../store.js';
import { dialogPrompt, toast } from '../toast.js';
import { encodeWav, recordingPlacement } from '../model/wav.js';

const OFFSET_KEY = 'composer_rec_offset_ms';
let take = null; // { timelineStart, trackId, loopWas, generation }

function manualOffset() {
  const v = Number(localStorage.getItem(OFFSET_KEY));
  return Number.isFinite(v) ? v / 1000 : 0;
}

function paint() {
  const b = document.getElementById('btn-rec');
  if (!b) return;
  const on = isRecording();
  b.classList.toggle('recording', on);
  b.setAttribute('aria-pressed', String(on));
  b.textContent = on ? '■ Stop rec' : '● Rec';
}

export async function toggleRecording() {
  if (isRecording()) return finishRecording();
  if (!navigator.mediaDevices?.getUserMedia) return toast('This browser can\'t record (no microphone access)', 'error');
  const timelineStart = player.getPlayhead();
  let started;
  try {
    started = await startRecording();
  } catch (err) {
    return toast(`Can't record: ${err.name === 'NotAllowedError' ? 'the microphone was not allowed' : err.message}`, 'error');
  }
  // The selected track, else the track of the selected clip (e.g. the last take).
  const sel = getSelectedClip();
  const trackId = getSelectedTrack()?.id || (sel ? trackOfClip(sel.id)?.id : null) || null;
  take = { timelineStart, trackId, loopWas: player.isLoopEnabled(), generation: documentGeneration(), started };
  player.setLoopEnabled(false); // one straight pass: a wrap would scramble the take's placement
  player.setHoldOpen(true); // keep playing past the end of the content while recording
  player.play(timelineStart);
  take.origin = player.playbackOrigin();
  paint();
  toast('Recording… press ● again (Alt+R) to stop', 'info', 3000);
}

async function finishRecording() {
  const t = take;
  take = null;
  const rec = stopRecording();
  player.setHoldOpen(false);
  player.stop();
  player.setLoopEnabled(t?.loopWas ?? false);
  paint();
  if (!rec || !t?.origin) return;
  const frames = rec.channels[0].length;
  const latency = rec.inputLatency + (audioCtx.outputLatency || audioCtx.baseLatency || 0) + manualOffset();
  const where = recordingPlacement({
    timelineStart: t.origin.timeline, playCtx: t.origin.ctx, recordCtx: rec.startCtx, latency, frames, sampleRate: rec.sampleRate,
  });
  if (!where) return toast('The recording was too short', 'warning');
  try {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
    const file = new File([encodeWav(rec.channels, rec.sampleRate)], `Recording ${stamp}.wav`, { type: 'audio/wav' });
    const imported = await importAudioFile(file);
    const placed = await placeRecording({ trackId: t.trackId, filename: imported.filename, ...where, expectGeneration: t.generation });
    selectClips([placed.clip.id]);
    requestDraw();
    toast(placed.take ? `Recorded into ${placed.take.name} (double-click it to use it)` : `Recorded ${where.duration.toFixed(1)} s`, 'success', 4000);
  } catch (err) {
    if (err?.stale) toast('The project changed while recording; the take is in the library (Imported/)', 'warning', 6000);
    else toast(`Could not save the recording: ${err.message}`, 'error');
  }
}

async function setOffset() {
  const now = Math.round(manualOffset() * 1000);
  const v = await dialogPrompt('Extra recording latency in ms (positive moves takes earlier)', String(now), { suggestions: ['0', '10', '20', '50'] });
  if (v == null) return;
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > 1000) return toast(`"${v}" is not a number of milliseconds (−1000..1000)`, 'error');
  localStorage.setItem(OFFSET_KEY, String(Math.round(n)));
  toast(`Recording offset ${Math.round(n)} ms`, 'success', 2000);
}

export function recordingCommands() {
  return [
    { id: 'record', label: 'Record from the microphone (start / stop)', group: 'Transport', keys: ['Alt+R'], keywords: 'mic hum sing take audio input', run: toggleRecording },
    { id: 'record-offset', label: 'Set the recording latency offset...', group: 'Transport', keywords: 'mic latency delay compensation', run: setOffset },
  ];
}

export function initRecording() {
  document.getElementById('btn-rec')?.addEventListener('click', () => toggleRecording());
  paint();
}
