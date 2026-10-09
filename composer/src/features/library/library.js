/**
 * Clip library: GET /api/clips rendered as draggable rows with short display names,
 * variation groups from this browser's generation history, sorting and live updates.
 *
 * Row decorations (BPM/key badges) are added by features/audio-tools.js through
 * setClipRowDecorator(). Server/file text only ever goes in via textContent / title.
 */
import { fetchClips } from '../../api.js';
import { onServerEvent } from '../events.js';
import { getVariationGroups, onHistoryChange, generationMeta } from '../generate/state.js';
import { toggleAudition, isAuditioning } from '../generate/audition.js';
import { displayName, fullName } from '../../model/clipname.js';
import { formatBpm, shortKey } from '../../model/musickey.js';
import { clipPayload, attachClipDrag } from './drag.js';

const SORT_KEY = 'composer_clip_sort';
const SORT_LABELS = { newest: 'Newest', oldest: 'Oldest', alpha: 'A–Z' };

let sortMode = 'newest';
try { sortMode = SORT_LABELS[localStorage.getItem(SORT_KEY)] ? localStorage.getItem(SORT_KEY) : 'newest'; } catch { /* default */ }

/** Last fetched clips (GET /api/clips items), for re-rendering without a fetch. */
let lastClips = [];
let loaded = false;
let rowDecorator = null;
const els = {};

function el(id) {
  if (!els[id]) els[id] = document.getElementById(id);
  return els[id];
}

// ── Lookups for other sidebar features ──────────────────────────────────────

/** The library's list item for `filename`, if listed. */
export function getLibraryClip(filename) {
  return lastClips.find((c) => c.filename === filename) || null;
}

/** Short name of a clip: generation prompt (this browser) or the cleaned file name. */
export function clipDisplayName(filename) {
  return displayName(filename, generationMeta(filename) || getLibraryClip(filename)?.meta || {});
}

// ── Formatting ──────────────────────────────────────────────────────────────

/** A timestamp (seconds) as a short relative or absolute string. */
function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  const diff = Date.now() - d.getTime();
  if (diff < 60000) return 'just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)}d ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatDuration(s) {
  return s != null && Number.isFinite(Number(s)) ? `${Number(s).toFixed(2)}s` : '';
}

/** Multi-line tooltip: full file name, folder, duration, tempo/key. */
export function clipTooltip(clip) {
  const meta = clip.meta || {};
  const facts = [
    formatDuration(clip.duration),
    meta.bpm > 0 ? `${formatBpm(meta.bpm)} BPM` : '',
    meta.key ? shortKey(meta.key) : '',
  ].filter(Boolean);
  return [
    fullName(clip.filename),
    `Folder: ${clip.folder || '(root)'}`,
    facts.join(' · '),
  ].filter(Boolean).join('\n');
}

// ── Sorting ─────────────────────────────────────────────────────────────────

function sortClips(clips) {
  const sorted = [...clips];
  if (sortMode === 'newest') sorted.sort((a, b) => (b.created_at || b.modified || 0) - (a.created_at || a.modified || 0));
  else if (sortMode === 'oldest') sorted.sort((a, b) => (a.created_at || a.modified || 0) - (b.created_at || b.modified || 0));
  else sorted.sort((a, b) => clipDisplayName(a.filename).localeCompare(clipDisplayName(b.filename)) || a.filename.localeCompare(b.filename));
  return sorted;
}

function updateSortLabel() {
  const btn = el('btn-clip-sort');
  if (btn) btn.textContent = `Sort: ${SORT_LABELS[sortMode] || 'Newest'}`;
}

/** Cycle Newest -> Oldest -> A–Z (persisted). */
export function cycleClipSort() {
  const modes = Object.keys(SORT_LABELS);
  sortMode = modes[(modes.indexOf(sortMode) + 1) % modes.length];
  try { localStorage.setItem(SORT_KEY, sortMode); } catch { /* storage blocked */ }
  updateSortLabel();
  renderClipList();
}

// ── Rows ────────────────────────────────────────────────────────────────────

/** One draggable, focusable library row. */
function clipRow(clip, prefix = '') {
  const li = document.createElement('li');
  li.className = 'clip-row';
  li.tabIndex = 0;
  li.dataset.filename = clip.filename;
  li.title = clipTooltip(clip);

  const body = document.createElement('div');
  body.className = 'clip-body';

  const name = document.createElement('span');
  name.className = 'clip-name';
  name.dataset.filename = clip.filename;
  const short = clipDisplayName(clip.filename);
  name.textContent = prefix ? `${prefix} · ${short}` : short;

  const meta = document.createElement('span');
  meta.className = 'clip-meta';
  const facts = [formatDuration(clip.duration)];
  if (clip.folder) facts.push(clip.folder.split('/')[0].replace(/_/g, ' '));
  if (clip.created_at || clip.modified) facts.push(formatTime(clip.created_at || clip.modified));
  meta.textContent = facts.filter(Boolean).join(' · ');

  body.append(name, meta);
  li.append(body);

  const payload = clipPayload(clip);
  li.dataset.clip = JSON.stringify(payload);
  attachClipDrag(li, () => clipPayload(clip));

  if (rowDecorator) {
    try { rowDecorator(li, clip); } catch (err) { console.error('clip row decorator failed', err); }
  }
  return li;
}

/** Variation runs from the Generate panel, shown as groups above the other clips. */
function renderVariationGroups(list, clips) {
  const byName = new Map(clips.map((c) => [c.filename, c]));
  const grouped = new Set();
  for (const g of getVariationGroups()) {
    const takes = g.files.filter((f) => byName.has(f));
    if (takes.length < 2) continue;
    takes.forEach((f) => grouped.add(f));

    const head = document.createElement('li');
    head.className = 'clip-group';
    head.draggable = false;
    const title = document.createElement('span');
    title.className = 'clip-group-title';
    title.textContent = `◆ ${g.prompt || 'Variations'} (${takes.length})`;
    title.title = g.label || '';
    const play = document.createElement('button');
    play.className = 'btn-sm';
    play.textContent = isAuditioning(takes) ? '■ Stop' : '▶ Audition';
    play.title = 'Play the takes one after another';
    play.addEventListener('click', () => toggleAudition(takes, { onChange: () => renderClipList() }));
    head.append(title, play);
    list.appendChild(head);

    takes.forEach((f, i) => {
      const li = clipRow(byName.get(f), `Take ${i + 1}`);
      li.classList.add('clip-take');
      list.appendChild(li);
    });
  }
  return grouped;
}

function message(text, kind = '') {
  const li = document.createElement('li');
  li.className = `clip-list-msg ${kind}`.trim();
  li.textContent = text; // may carry server text: never as HTML
  return li;
}

/** Render the current clips (after fetch, sort, history or decorator changes). */
export function renderClipList() {
  const list = el('clip-list');
  if (!list || !loaded) return;
  list.replaceChildren();
  if (!lastClips.length) {
    list.append(message('No clips found.'));
    return;
  }
  const grouped = renderVariationGroups(list, lastClips);
  for (const clip of sortClips(lastClips)) {
    if (!grouped.has(clip.filename)) list.appendChild(clipRow(clip));
  }
}

// ── Loading + live updates ──────────────────────────────────────────────────

let clipEvents = null;
let clipEventsTimer = null;

/** Refresh the library when the backend reports new or changed clips. Idempotent. */
function subscribeClipEvents() {
  if (clipEvents) return;
  clipEvents = onServerEvent((evt) => {
    if (evt.type !== 'clip_added' && evt.type !== 'clips_changed') return;
    clearTimeout(clipEventsTimer);
    clipEventsTimer = setTimeout(async () => {
      try {
        lastClips = (await fetchClips()) || [];
        loaded = true;
        renderClipList();
      } catch { /* next event or manual refresh will retry */ }
    }, 300);
  });
}

/** Fetch all clips and render them. */
export async function refreshClipLibrary() {
  subscribeClipEvents();
  const list = el('clip-list');
  if (!loaded) list.replaceChildren(message('Loading...'));
  try {
    lastClips = (await fetchClips()) || [];
    loaded = true;
  } catch (err) {
    list.replaceChildren(message(`Error: ${err.message}`, 'error'));
    return;
  }
  renderClipList();
}

/** fn(li, clip) runs for every rendered library row. Re-renders the current list. */
export function setClipRowDecorator(fn) {
  rowDecorator = fn;
  renderClipList();
}

/** Wire the library header (sort label) and history-driven re-renders. */
export function initLibrary() {
  updateSortLabel();
  onHistoryChange(() => renderClipList());
}
