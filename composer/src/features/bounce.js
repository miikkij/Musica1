/**
 * Bounce (freeze): render a track, the selected clips or the loop region into one new clip
 * (POST /api/bounce -> Bounced/<name>.wav, unlimited float) and place it on a new track.
 *
 * - Bounce Track (track menu): the track as heard (volume, pan, automation) -> a new track
 *   below it at unity, the original track muted.
 * - Bounce Clips (clip menu): the selected clips at unity track gain -> a new track below
 *   the first one's track, the clips muted.
 * - Bounce Loop Region (timeline menu): the audible mix of the region -> a new track; nothing
 *   is muted (a reference / a source for the AI actions).
 * Each placement is one undo step; nothing is placed when another project was opened meanwhile.
 */
import { bounceAudio } from '../api.js';
import { addContextMenuItems } from '../context-menu.js';
import { getSelectedClips, getSelectedTrack, selectClips, requestDraw } from '../engine.js';
import { doc, findTrack, placeBounced, documentGeneration, trackOfClip } from '../store.js';
import { toast } from '../toast.js';
import { trackSource, clipsSource, mixSource, bounceName } from '../model/regionai.js';
import { contentEnd } from '../model/loop.js';

let busy = false;

async function run(label, source, place) {
  if (busy) return toast('A bounce is already running', 'warning');
  if (!source) return toast('Nothing to bounce here (no audible clips)', 'warning');
  busy = true;
  const generation = documentGeneration();
  const note = toast(`${label}…`, 'info', 60_000);
  try {
    const result = await bounceAudio({ ...source, name: place.name });
    const placed = await placeBounced({ ...place, filename: result.filename, startTime: source.start, expectGeneration: generation, label });
    selectClips([placed.clip.id]);
    requestDraw();
    toast(`${label}: ${result.filename}`, 'success', 3000);
  } catch (err) {
    if (err?.stale) toast(`The project changed while bouncing; the file stays in the library`, 'warning');
    else toast(`${label} failed: ${err.message}`, 'error');
  } finally {
    note?.remove?.();
    busy = false;
  }
}

/** Bounce one track (the track menu's track, else the selected track). */
export function bounceTrack(trackId = getSelectedTrack()?.id) {
  const track = trackId ? findTrack(trackId) : null;
  if (!track) return toast('Click a track header first', 'warning');
  return run('Bounce track', trackSource(track), {
    name: bounceName(track.name), trackName: `${track.name} (bounced)`, afterTrackId: track.id, muteTrackId: track.id,
    meta: { bouncedFrom: track.name },
  });
}

/** Bounce the selected clips into one. */
export function bounceClips() {
  const clips = getSelectedClips();
  if (!clips.length) return toast('Select clips first', 'warning');
  const first = trackOfClip(clips[0].id);
  return run(clips.length > 1 ? `Bounce ${clips.length} clips` : 'Bounce clip', clipsSource(clips), {
    name: bounceName(first?.name), trackName: `${first?.name || 'Clips'} (bounced)`, afterTrackId: first?.id,
    muteClipIds: clips.map((c) => c.id), meta: { bouncedFrom: first?.name || '' },
  });
}

/** Bounce the audible mix of the loop region (else the whole arrangement). */
export function bounceRegion() {
  const region = doc.loopRegion;
  const start = region ? region.start : 0;
  const end = region ? region.end : contentEnd(doc.tracks);
  if (!(end > start)) return toast('Draw a loop region first (Select mode) or add clips', 'warning');
  const has = doc.tracks.some((t) => t.clips.some((c) => !c.missing));
  return run(region ? 'Bounce loop region' : 'Bounce mix', has ? mixSource(doc, start, end) : null, {
    name: bounceName(region ? 'Region' : 'Mix'), trackName: region ? 'Region (bounced)' : 'Mix (bounced)',
    meta: { bouncedFrom: region ? 'loop region' : 'mix' },
  });
}

export function bounceCommands() {
  const group = 'Clip';
  return [
    { id: 'bounce-clips', label: 'Bounce the selected clips into one', group, enabled: () => getSelectedClips().length > 0 || 'Select clips first', keywords: 'freeze render consolidate', run: bounceClips },
    { id: 'bounce-track', label: 'Bounce the selected track', group: 'Track', enabled: () => !!getSelectedTrack() || 'Click a track header first', keywords: 'freeze render', run: () => bounceTrack() },
    { id: 'bounce-region', label: 'Bounce the loop region (or the whole mix)', group, keywords: 'freeze render mixdown', run: bounceRegion },
  ];
}

export function initBounce() {
  addContextMenuItems('clip', [{ action: 'bounce-clips', label: 'Bounce Clips', onClick: bounceClips }]);
  addContextMenuItems('timeline', [{ action: 'bounce-region', label: 'Bounce Loop Region', onClick: bounceRegion }]);
}
