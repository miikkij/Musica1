/**
 * Clip library: GET /api/clips rendered as draggable rows with short display names,
 * search + filter chips (model/libraryfilter.js), variation groups from this browser's
 * generation history, sorting and live updates.
 *
 * Row decorations (BPM/key badges) are added by features/audio-tools.js through
 * setClipRowDecorator(). Server/file text only ever goes in via textContent / title.
 */
import { fetchClips } from '../../api.js';
import { onServerEvent } from '../events.js';
import { getVariationGroups, onHistoryChange, generationMeta } from '../generate/state.js';
import { toggleAudition, isAuditioning } from '../generate/audition.js';
import { displayName, fullName } from '../../model/clipname.js';
import { formatBpm, shortKey, projectKey } from '../../model/musickey.js';
import {
  FOLDER_CHIPS, DEFAULT_FILTER, filterClips, isFiltering, parseLibraryFilter,
} from '../../model/libraryfilter.js';
import { doc, filesAvailable } from '../../store.js';
import { clipPayload, attachClipDrag, attachClipInsert } from './drag.js';
import { addPreviewControls, initPreviewUi } from './preview-ui.js';
import { toggleFavorite, deleteTake, trackKeyboardFocus, hasKeyboardFocus } from './takes.js';

const SORT_KEY = 'composer_clip_sort';
const FILTER_KEY = 'composer_library_filter';
const SORT_LABELS = { newest: 'Newest', oldest: 'Oldest', alpha: 'A–Z' };

let sortMode = 'newest';
try { sortMode = SORT_LABELS[localStorage.getItem(SORT_KEY)] ? localStorage.getItem(SORT_KEY) : 'newest'; } catch { /* default */ }

/** Search text + chips (persisted per browser). */
let filter = { ...DEFAULT_FILTER };
try { filter = parseLibraryFilter(localStorage.getItem(FILTER_KEY)); } catch { /* defaults */ }

/** Last fetched clips (GET /api/clips items), for re-rendering without a fetch. */
let lastClips = [];
let loaded = false;
let rowDecorator = null;
let rowEpoch = 0;            // bumps when the decorator (badges) changes: every row is rebuilt
const rowCache = new Map();  // prefix + filename -> {li, sig}: unchanged rows are kept as they are
let projectState = null;
const els = {};

function el(id) {
  if (!els[id]) els[id] = document.getElementById(id);
  return els[id];
}

function saveFilter() {
  try { localStorage.setItem(FILTER_KEY, JSON.stringify(filter)); } catch { /* storage blocked */ }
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
    'Drag onto the timeline, or double-click / Shift+Enter to insert at the playhead',
    'F: star · K: correct the key · Delete: delete (to the trash, with Undo)',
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

// ── Search + filter chips ───────────────────────────────────────────────────

function filterContext() {
  return {
    projectBpm: doc.bpm,
    projectKey: projectState ? projectKey(projectState.keyNote, projectState.keyScale) : null,
    nameOf: (clip) => clipDisplayName(clip.filename),
    promptOf: (clip) => generationMeta(clip.filename)?.prompt || '',
  };
}

function chip(id, label, pressed, { title = '', disabled = false } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'lib-chip';
  b.dataset.chip = id;
  b.textContent = label;
  b.setAttribute('aria-pressed', String(pressed));
  b.disabled = disabled;
  if (title) b.title = title;
  return b;
}

/** (Re)build the chip row from the filter state; "Fits key" needs a project key. */
function renderChips() {
  const box = el('clip-chips');
  if (!box) return;
  const ctx = filterContext();
  const folders = FOLDER_CHIPS.map((c) => chip(`folder:${c.id}`, c.label, filter.folder === c.id,
    { title: c.id === 'all' ? 'Show every folder' : `Show only ${c.label} clips` }));
  const tempo = chip('tempo', 'Fits tempo', filter.fitsTempo, {
    title: `Analysed tempo within ±0.5 BPM of ${formatBpm(ctx.projectBpm)} BPM (or half/double time)`,
  });
  const hasKey = !!ctx.projectKey;
  const key = chip('key', 'Fits key', filter.fitsKey && hasKey, {
    title: hasKey ? `Key shares the pitch set of ${shortKey(ctx.projectKey)} (same or relative key)` : 'Set a project key first',
    disabled: !hasKey,
  });
  const favorites = chip('favorites', '★ Favorites', filter.favorites, { title: 'Show only starred takes (F stars the focused row)' });
  const sep = document.createElement('span');
  sep.className = 'lib-chip-sep';
  // Keep keyboard focus on the chip that was just toggled.
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.chip : null;
  box.replaceChildren(...folders, sep, favorites, tempo, key);
  if (focused) box.querySelector(`[data-chip="${focused}"]`)?.focus();
}

function onChipClick(e) {
  const b = e.target.closest('.lib-chip');
  if (!b || b.disabled) return;
  const id = b.dataset.chip;
  if (id.startsWith('folder:')) filter.folder = id.slice('folder:'.length);
  else if (id === 'tempo') filter.fitsTempo = !filter.fitsTempo;
  else if (id === 'key') filter.fitsKey = !filter.fitsKey;
  else if (id === 'favorites') filter.favorites = !filter.favorites;
  saveFilter();
  renderClipList();
}

function setQuery(q) {
  filter.query = q;
  saveFilter();
  renderClipList();
}

/** Back to all clips (the empty-result hint's button). */
export function clearLibraryFilter() {
  filter = { ...DEFAULT_FILTER };
  const search = el('clip-search');
  if (search) search.value = '';
  saveFilter();
  renderClipList();
}

function updateCount(shown, total, filtering) {
  const box = el('clip-count');
  if (!box) return;
  box.textContent = filtering ? `${shown} / ${total}` : `${total} clip${total === 1 ? '' : 's'}`;
  box.classList.toggle('filtering', filtering);
}

// ── Rows ────────────────────────────────────────────────────────────────────

function rowButton(className, text) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = text;
  b.tabIndex = -1; // the row is the keyboard target (F stars, Delete deletes)
  return b;
}

/** Star and delete for a library row (buttons on hover; F / Delete on the focused row). */
function addTakeControls(li, clip) {
  const star = rowButton('clip-star', '');
  const del = rowButton('clip-delete', '✕');
  del.title = 'Delete this take (Delete): moves it to the trash, with Undo';
  del.setAttribute('aria-label', 'Delete take');
  const paint = (on) => {
    clip.favorite = on;
    star.textContent = on ? '★' : '☆';
    star.title = on ? 'Starred: click (or F) to unstar' : 'Star this take (F)';
    star.setAttribute('aria-label', on ? 'Unstar take' : 'Star take');
    star.setAttribute('aria-pressed', String(on));
    li.classList.toggle('starred', on);
  };
  paint(clip.favorite === true);

  const onStar = () => toggleFavorite(clip, (on) => {
    paint(on);
    if (filter.favorites) renderClipList();
  });
  const onDelete = () => {
    const rows = [...(el('clip-list')?.querySelectorAll('li.clip-row') || [])];
    const next = rows[rows.indexOf(li) + 1] || rows[rows.indexOf(li) - 1];
    const nextFile = next?.dataset.filename;
    deleteTake(clip, {
      onDeleted: () => {
        lastClips = lastClips.filter((c) => c.filename !== clip.filename);
        renderClipList();
        // Keyboard users carry on with the neighbouring row.
        if (nextFile) el('clip-list')?.querySelector(`li.clip-row[data-filename="${CSS.escape(nextFile)}"]`)?.focus();
      },
      onRestored: () => refreshClipLibrary(),
    });
  };
  star.addEventListener('click', (e) => { e.stopPropagation(); onStar(); li.focus({ preventScroll: true }); });
  del.addEventListener('click', (e) => { e.stopPropagation(); onDelete(); });
  trackKeyboardFocus(li);
  li.addEventListener('keydown', (e) => {
    if (e.target !== li || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!hasKeyboardFocus(li)) return; // focused by a click or a drag: F / Delete belong to the timeline
    if (e.key === 'f' || e.key === 'F') onStar();
    else if (e.key === 'Delete') onDelete();
    else if ((e.key === 'k' || e.key === 'K') && li.querySelector('.clip-key-badge')) li.querySelector('.clip-key-badge').click();
    else return;
    e.preventDefault();
    e.stopPropagation(); // F zooms and Delete deletes timeline clips everywhere else
  });
  li.append(star, del);
}

/** One draggable, focusable library row. */
function clipRow(clip, prefix = '') {
  const li = document.createElement('li');
  li.className = 'clip-row';
  li.tabIndex = -1; // the list is one Tab stop (rovingRow): arrows move between rows
  li.dataset.filename = clip.filename;
  li.setAttribute('aria-keyshortcuts', 'Enter Shift+Enter F K Delete');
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
  addPreviewControls(li, clip.filename, short);

  attachClipDrag(li, () => clipPayload(clip));
  attachClipInsert(li, () => clipPayload(clip));
  addTakeControls(li, clip);

  if (rowDecorator) {
    try { rowDecorator(li, clip); } catch (err) { console.error('clip row decorator failed', err); }
  }
  return li;
}

/** What a row shows: when this is unchanged the existing row (and its focus) is kept. */
function rowSignature(clip, prefix, ctxSig) {
  const time = formatTime(clip.created_at || clip.modified); // "5m ago" moves on
  return JSON.stringify([clip, prefix, clipDisplayName(clip.filename), time, ctxSig]);
}

/** The row for `clip`, reused when nothing it shows changed. */
function cachedRow(clip, prefix, used, ctxSig) {
  const key = `${prefix}\u0000${clip.filename}`;
  const sig = rowSignature(clip, prefix, ctxSig);
  let entry = rowCache.get(key);
  if (!entry || entry.sig !== sig) {
    entry = { li: clipRow(clip, prefix), sig };
    rowCache.set(key, entry);
  }
  used.add(key);
  return entry.li;
}

/** Variation runs from the Generate panel, shown as groups above the other clips. */
function renderVariationGroups(nodes, clips, used, ctxSig) {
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
    nodes.push(head);

    takes.forEach((f, i) => {
      const li = cachedRow(byName.get(f), `Take ${i + 1}`, used, ctxSig);
      li.classList.add('clip-take');
      nodes.push(li);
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

/**
 * Put `nodes` into `list` in order, moving only what is out of place, and give focus back
 * to the row that had it (a moved element loses focus).
 */
function reconcile(list, nodes) {
  const active = list.contains(document.activeElement) ? document.activeElement : null;
  const keepKeyboard = active?.dataset.keyboardFocus;
  const wanted = new Set(nodes);
  for (const child of [...list.children]) if (!wanted.has(child)) child.remove();
  nodes.forEach((node, i) => {
    if (list.children[i] !== node) list.insertBefore(node, list.children[i] || null);
  });
  if (active && document.activeElement !== active && active.isConnected) {
    active.focus({ preventScroll: true });
    if (keepKeyboard) active.dataset.keyboardFocus = keepKeyboard;
  }
}

/** The list's single Tab stop: the focused row, else the first row (roving tabindex). */
function rovingRow(list) {
  const rows = [...list.querySelectorAll('li.clip-row')];
  const current = rows.find((r) => r === document.activeElement) || rows.find((r) => r.tabIndex === 0) || rows[0];
  for (const r of rows) r.tabIndex = r === current ? 0 : -1;
}

/** Render the current clips (after fetch, sort, filter, history or decorator changes). */
export function renderClipList() {
  renderChips();
  const list = el('clip-list');
  if (!list || !loaded) return;
  const ctx = filterContext();
  const filtering = isFiltering(filter, ctx);
  const visible = filtering ? filterClips(lastClips, filter, ctx) : lastClips;
  updateCount(visible.length, lastClips.length, filtering);
  if (!lastClips.length) {
    rowCache.clear();
    list.replaceChildren(message('No clips found.'));
    return;
  }
  if (!visible.length) {
    const li = message('No clips match the search or filters. ');
    const clear = document.createElement('button');
    clear.className = 'btn-sm lib-clear-filters';
    clear.textContent = 'Clear filters';
    clear.addEventListener('click', clearLibraryFilter);
    li.append(clear);
    list.replaceChildren(li);
    return;
  }
  const nodes = [];
  const used = new Set();
  // Badge tints depend on the project tempo and key; a new decorator redraws every row.
  const ctxSig = JSON.stringify([rowEpoch, ctx.projectBpm, ctx.projectKey]);
  const grouped = renderVariationGroups(nodes, visible, used, ctxSig);
  for (const clip of sortClips(visible)) {
    if (!grouped.has(clip.filename)) nodes.push(cachedRow(clip, '', used, ctxSig));
  }
  for (const key of rowCache.keys()) if (!used.has(key)) rowCache.delete(key);
  reconcile(list, nodes);
  rovingRow(list);
}

// ── Loading + live updates ──────────────────────────────────────────────────

let clipEvents = null;
let clipEventsTimer = null;

/** Timeline clips shown as missing whose file is listed again (a restored take) load it. */
function clipsListed() {
  filesAvailable(lastClips.map((c) => c.filename));
}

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
        clipsListed();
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
    clipsListed();
  } catch (err) {
    list.replaceChildren(message(`Error: ${err.message}`, 'error'));
    return;
  }
  renderClipList();
}

/** fn(li, clip) runs for every rendered library row. Re-renders the current list. */
export function setClipRowDecorator(fn) {
  rowDecorator = fn;
  rowEpoch += 1;
  renderClipList();
}

/**
 * Wire the library header (sort label, search, chips) and history-driven re-renders.
 * @param {{projectState?: {keyNote: string, keyScale: string}}} opts  project key for "Fits key"
 */
export function initLibrary(opts = {}) {
  projectState = opts.projectState || null;
  updateSortLabel();
  const search = el('clip-search');
  if (search) {
    search.value = filter.query;
    let timer = null;
    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => setQuery(search.value), 120);
    });
    search.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      clearTimeout(timer);
      if (search.value) {
        search.value = '';
        setQuery('');
      } else {
        search.blur();
      }
    });
  }
  el('clip-chips')?.addEventListener('click', onChipClick);
  // The list is one Tab stop; arrows, Home and End move between rows (Enter previews).
  const list = el('clip-list');
  list?.addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || !e.target.matches?.('li.clip-row')) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    e.preventDefault();
    const all = [...list.querySelectorAll('li.clip-row')];
    const i = all.indexOf(e.target);
    const next = e.key === 'Home' ? all[0] : e.key === 'End' ? all[all.length - 1]
      : all[i + (e.key === 'ArrowDown' ? 1 : -1)];
    next?.focus();
  });
  list?.addEventListener('focusin', (e) => {
    if (e.target.matches?.('li.clip-row')) rovingRow(list);
  });
  renderChips();
  initPreviewUi();
  onHistoryChange(() => renderClipList());
}
