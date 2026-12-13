/**
 * Clip gain (contract 2 `clip.gain`, dB) and Match Loudness.
 *
 * "Clip Gain..." sets one value for the selected clips; "Match Loudness" brings every
 * selected clip to the loudness the right-clicked (primary) clip is heard at, from the
 * analysed integrated LUFS of each file (analysed on demand). One undo step each.
 */
import { addContextMenuItems } from '../context-menu.js';
import { getSelectedClip, getSelectedClips } from '../engine.js';
import { setClipGains, documentGeneration } from '../store.js';
import { dialogPrompt, toast } from '../toast.js';
import {
  CLIP_GAIN_MIN, CLIP_GAIN_MAX, sanitizeClipGain, matchLoudnessGains, parseGainInput,
} from '../model/mix.js';
import { effectiveMeta, analyzeFile } from './audio-tools.js';

const PRESETS = ['-6', '-3', '0', '+3', '+6'];

async function clipGainDialog() {
  const clips = getSelectedClips();
  if (!clips.length) return toast('Select clips first', 'warning');
  const primary = getSelectedClip() || clips[0];
  const current = sanitizeClipGain(primary.gain);
  const title = clips.length > 1 ? `Clip gain for ${clips.length} clips (dB)` : 'Clip gain (dB)';
  const answer = await dialogPrompt(title, current ? String(current) : '0', { suggestions: PRESETS });
  if (answer == null) return;
  const db = parseGainInput(answer);
  if (db == null) return toast(`"${answer}" is not a gain in dB (e.g. -3 or +2.5)`, 'error');
  if (db < CLIP_GAIN_MIN || db > CLIP_GAIN_MAX) toast(`Clip gain is limited to ${CLIP_GAIN_MIN}..+${CLIP_GAIN_MAX} dB`, 'warning');
  const v = sanitizeClipGain(db);
  setClipGains(new Map(clips.map((c) => [c.id, v])), clips.length > 1 ? `Clip gain (${clips.length} clips)` : 'Clip gain');
}

function resetGain() {
  const clips = getSelectedClips();
  if (!clips.length) return toast('Select clips first', 'warning');
  if (!setClipGains(new Map(clips.map((c) => [c.id, 0])), 'Reset clip gain')) toast('No clip gain to reset', 'info', 2000);
}

/** The file's integrated loudness: library analysis, else analysed now. */
async function fileLufs(filename, clip) {
  const known = effectiveMeta(clip)?.lufs;
  if (Number.isFinite(known)) return known;
  const a = await analyzeFile(filename);
  return Number.isFinite(a?.lufs) ? a.lufs : null;
}

async function matchLoudness() {
  const clips = getSelectedClips();
  if (clips.length < 2) return toast('Select two or more clips: the others are matched to the one you right-clicked', 'warning');
  const ref = getSelectedClip() || clips[0];
  const generation = documentGeneration();
  const lufs = new Map();
  try {
    for (const f of [...new Set(clips.map((c) => c.filename))]) {
      lufs.set(f, await fileLufs(f, clips.find((c) => c.filename === f)));
    }
  } catch (err) {
    if (!err?.cancelled && !err?.jobFailed) toast(`Could not measure loudness: ${err.message}`, 'error');
    return;
  }
  if (generation !== documentGeneration()) return; // another project was opened meanwhile
  const gains = matchLoudnessGains(clips.map((c) => ({ id: c.id, lufs: lufs.get(c.filename), gain: c.gain })), ref.id);
  if (!gains.size) return toast('The reference clip has no loudness measurement (is it silent?)', 'error');
  const skipped = clips.length - gains.size;
  setClipGains(gains, `Match loudness (${gains.size} clips)`);
  const refLevel = (lufs.get(ref.filename) ?? 0) + sanitizeClipGain(ref.gain);
  toast(`Matched ${gains.size} clips to ${refLevel.toFixed(1)} LUFS${skipped ? ` (${skipped} without a measurement left alone)` : ''}`, 'success', 4000);
}

/** Palette commands (action registry). */
export function clipGainCommands() {
  const hasSelection = () => getSelectedClips().length > 0 || 'Select clips first';
  const group = 'Clip';
  return [
    { id: 'clip-gain', label: 'Set the gain of the selected clips...', group, enabled: hasSelection, keywords: 'volume level db louder quieter', run: clipGainDialog },
    { id: 'reset-gain', label: 'Reset the gain of the selected clips', group, enabled: hasSelection, keywords: 'volume level unity 0 db', run: resetGain },
    { id: 'match-loudness', label: 'Match the loudness of the selected clips', group, enabled: () => getSelectedClips().length > 1 || 'Select two or more clips', keywords: 'lufs level normalize balance', run: matchLoudness },
  ];
}

export function initClipGain() {
  addContextMenuItems('clip', [
    { action: 'clip-gain', label: 'Clip Gain...', onClick: clipGainDialog },
    { action: 'match-loudness', label: 'Match Loudness', onClick: matchLoudness },
    { action: 'reset-gain', label: 'Reset Gain', onClick: resetGain },
  ]);
}
