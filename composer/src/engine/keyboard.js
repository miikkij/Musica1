/**
 * Keyboard-only timeline. The timeline container is focusable (Tab reaches it; a click on
 * the canvas focuses it too); while it has focus the arrow keys walk the clips, Alt+arrows
 * nudge them by the snap grid or move them between tracks, Shift/Ctrl+Shift+arrows trim,
 * I/O lengthen fades (Alt: shorten) and Enter puts the playhead on the clip. A polite live
 * region says what is selected after each of these keys (model/keynav.js describeClip).
 * The keys are actions with `scope: 'timeline'` in the registry (main.js).
 */
import { doc, adjustFades, moveClipsByTracks, nudgeClips, trimClipBy, trackOfClip } from '../store.js';
import {
  neighbourClip, clipOnAdjacentTrack, firstClip, gridStep, describeClip, FADE_STEP,
} from '../model/keynav.js';
import { clipEnd } from '../model/loop.js';
import { RULER_HEIGHT, TRACK_HEADER_WIDTH } from './constants.js';
import { getTrackHeight, trackYOffset, viewHeight } from './geometry.js';
import { requestDraw } from './render.js';
import { getSelectedClip, getSelectedClips, selectOnly } from './selection.js';
import { S } from './state.js';
import { seek } from './view.js';

let live = null;
let burst = 0;
let burstTimer = null;

/** One undo step per burst of the same key (released for 700 ms ends it). */
function coalesceKey(kind) {
  clearTimeout(burstTimer);
  burstTimer = setTimeout(() => { burst += 1; }, 700);
  return `key:${kind}:${burst}`;
}

export function initTimelineKeyboard() {
  const el = S.container;
  el.tabIndex = 0;
  el.setAttribute('role', 'application');
  el.setAttribute('aria-roledescription', 'timeline');
  el.setAttribute('aria-label', 'Timeline. Arrow keys select clips; Alt+arrows move them; Shift+arrows trim the end, Ctrl+Shift+arrows the start; I and O lengthen fades, Alt shortens; Enter puts the playhead on the clip.');
  live = document.createElement('div');
  live.id = 'timeline-live';
  live.className = 'visually-hidden';
  live.setAttribute('aria-live', 'polite');
  live.setAttribute('role', 'status');
  document.body.appendChild(live);
}

export function timelineFocused() {
  return !!S.container && document.activeElement === S.container;
}

/** Say what is selected now (the live region). */
export function announce(text = null) {
  if (!live) return;
  const clip = getSelectedClip();
  const msg = text ?? describeClip(clip, clip ? trackOfClip(clip.id) : null,
    { bpm: doc.bpm, timeSignature: doc.timeSignature }, { selected: getSelectedClips().length });
  // Clear first so the same text twice is still read out.
  live.textContent = '';
  requestAnimationFrame(() => { live.textContent = msg; });
}

/** Scroll so the clip is in view (horizontally and vertically). */
function reveal(clip) {
  const track = trackOfClip(clip.id);
  if (!track || !S.canvas) return;
  const viewW = S.canvas.clientWidth - TRACK_HEADER_WIDTH;
  const x0 = clip.startTime * S.pixelsPerSecond;
  const x1 = clipEnd(clip) * S.pixelsPerSecond;
  if (x0 < S.scrollX || x0 > S.scrollX + viewW - 40) S.scrollX = Math.max(0, x0 - 40);
  else if (x1 > S.scrollX + viewW && x1 - x0 < viewW) S.scrollX = Math.max(0, x1 - viewW + 40);
  const i = doc.tracks.indexOf(track);
  const top = trackYOffset(i);
  const bottom = top + getTrackHeight(track);
  const vh = viewHeight() || (S.canvas.clientHeight - RULER_HEIGHT);
  if (top < S.scrollY) S.scrollY = top;
  else if (bottom > S.scrollY + vh) S.scrollY = Math.max(0, bottom - vh);
}

function go(clip) {
  if (!clip) return announce();
  selectOnly(clip);
  S.selectedTrack = trackOfClip(clip.id);
  reveal(clip);
  requestDraw();
  announce();
}

/** Arrow keys: 'left' | 'right' | 'up' | 'down'. */
export function walk(dir) {
  const cur = getSelectedClip();
  if (!cur) return go(firstClip(doc.tracks, S.selectedTrack?.id));
  const next = dir === 'left' ? neighbourClip(doc.tracks, cur.id, -1)
    : dir === 'right' ? neighbourClip(doc.tracks, cur.id, 1)
      : clipOnAdjacentTrack(doc.tracks, cur.id, dir === 'up' ? -1 : 1);
  if (next) go(next);
  else announce(`${dir === 'left' || dir === 'right' ? 'No more clips on this track' : 'No clips on a track that way'}`);
}

const step = () => gridStep(S.snapDivision, doc.bpm, doc.timeSignature);
const selection = () => getSelectedClips().map((c) => c.id);

function afterEdit(changed) {
  const clip = getSelectedClip();
  if (clip) reveal(clip);
  requestDraw();
  announce(changed ? null : 'Can\'t go further');
}

/** Alt+Left/Right: move the selection by one grid step. */
export function nudge(dir) {
  if (!selection().length) return announce('Select a clip first (arrow keys)');
  afterEdit(nudgeClips(selection(), dir * step(), { coalesceKey: coalesceKey(`nudge${dir}`) }));
}

/** Alt+Up/Down: move the selection to the track above/below. */
export function moveTrack(dir) {
  if (!selection().length) return announce('Select a clip first (arrow keys)');
  const ok = moveClipsByTracks(selection(), dir);
  if (ok) S.selectedTrack = trackOfClip(selection()[0]);
  afterEdit(ok);
}

/** Shift+Left/Right (end), Ctrl+Shift+Left/Right (start): trim the primary clip by a grid step. */
export function trim(which, dir) {
  const clip = getSelectedClip();
  if (!clip) return announce('Select a clip first (arrow keys)');
  afterEdit(trimClipBy(clip.id, which, dir * step(), { coalesceKey: coalesceKey(`trim-${which}${dir}`) }));
}

/** I / Alt+I, O / Alt+O: fade in / out longer or shorter by FADE_STEP. */
export function fade(which, dir) {
  if (!selection().length) return announce('Select a clip first (arrow keys)');
  afterEdit(adjustFades(selection(), which, dir * FADE_STEP, { coalesceKey: coalesceKey(`fade-${which}${dir}`) }));
}

/** Enter: put the playhead at the selected clip's start. */
export function seekToClip() {
  const clip = getSelectedClip();
  if (!clip) return announce('Select a clip first (arrow keys)');
  seek(clip.startTime);
  announce(`Playhead at the start of ${describeClip(clip, trackOfClip(clip.id), { bpm: doc.bpm, timeSignature: doc.timeSignature })}`);
}
