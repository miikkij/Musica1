/**
 * Reference tracks and A/B listening.
 *
 * A track marked as reference (track menu, `track.reference`) is never part of the mix:
 * playback leaves it silent, and export, bounce and AI sources leave it out (the backend
 * skips it too). The transport's A/B button (R) switches what you hear: the mix, or only
 * the reference tracks at a level matched to the mix's integrated loudness (both measured
 * by POST /api/loudness, cached until the document changes). A/B is view state.
 */
import { measureLoudness } from '../api.js';
import { doc, findTrack, commit, subscribe, currentSnapshotJson } from '../store.js';
import * as player from '../audio/player.js';
import { toast } from '../toast.js';
import { serializeProject } from '../model/project.js';
import { referenceMatchGain } from '../model/mix.js';

let matched = null; // { key, gain, mixLufs, refLufs }
let measuring = null;

const hasReference = () => doc.tracks.some((t) => t.reference && t.clips.length);

function button() { return document.getElementById('btn-ab'); }

function paint() {
  const b = button();
  if (!b) return;
  b.hidden = !hasReference();
  const on = player.getReferenceMode().reference;
  b.setAttribute('aria-pressed', String(on));
  b.textContent = on ? 'A/B: Reference' : 'A/B: Mix';
  b.classList.toggle('active', on);
}

/** The level match for the current document (measured once per document state). */
async function levelMatch() {
  const key = currentSnapshotJson();
  if (matched?.key === key) return matched;
  if (measuring?.key === key) return measuring.promise;
  const project = serializeProject(doc);
  const refProject = {
    ...project,
    masterVolume: 1,
    tracks: project.tracks.filter((t) => t.reference).map((t) => ({ ...t, reference: false, mute: false, solo: false, volume: 1, automation: [] })),
  };
  const promise = (async () => {
    const [mix, ref] = await Promise.all([measureLoudness(project), measureLoudness(refProject)]);
    const result = { key, gain: referenceMatchGain(mix.lufs, ref.lufs), mixLufs: mix.lufs, refLufs: ref.lufs };
    matched = result;
    return result;
  })();
  measuring = { key, promise };
  try {
    return await promise;
  } finally {
    if (measuring?.key === key) measuring = null;
  }
}

/** Toggle A/B. */
export async function toggleAB() {
  if (!hasReference()) return toast('Mark a track as reference first (track menu)', 'warning');
  if (player.getReferenceMode().reference) {
    player.setReferenceMode(false);
    paint();
    return;
  }
  let gain = 1;
  try {
    const m = await levelMatch();
    gain = m.gain;
    if (!Number.isFinite(m.mixLufs) || !Number.isFinite(m.refLufs)) toast('Could not measure the loudness: the reference plays at unity', 'warning');
  } catch (err) {
    toast(`Level match failed (${err.message}): the reference plays at unity`, 'warning');
  }
  player.setReferenceMode(true, gain);
  paint();
}

/** Mark or unmark a track as reference. One undo step. */
export function toggleReference(trackId) {
  const track = findTrack(trackId);
  if (!track) return;
  track.reference = !track.reference;
  commit(track.reference ? 'Use as reference track' : 'Stop using as reference track');
  if (track.reference) toast(`"${track.name}" is a reference: not in the mix or exports. A/B (R) switches to it, level-matched`, 'info', 6000);
}

export function referenceCommands() {
  return [
    { id: 'reference-ab', label: 'A/B: switch between the mix and the reference track', group: 'Transport', keys: ['R'], keywords: 'compare reference level match', enabled: () => hasReference() || 'Mark a track as reference first (track menu)', run: toggleAB },
  ];
}

/** Track menu label for this track. */
export function referenceMenuLabel(track) {
  return track?.reference ? 'Stop Using as Reference' : 'Use as Reference Track';
}

export function initReference() {
  button()?.addEventListener('click', () => toggleAB());
  subscribe('change', () => {
    // Back to the mix when the last reference goes away; a changed document re-measures next time.
    if (!hasReference() && player.getReferenceMode().reference) player.setReferenceMode(false);
    paint();
  });
  subscribe('applied', paint);
  paint();
}
