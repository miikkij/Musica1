/**
 * Generate panel results: the takes of the last finished generations, right under the
 * Generate button. Each take previews (features/library/preview-ui.js) and drags onto the
 * timeline exactly like a library row (features/library/drag.js). Each result can run
 * again with the same seed or a new one; variation runs show as a group with Audition.
 */
import { getHistory, onHistoryChange } from './state.js';
import { toggleAudition, isAuditioning } from './audition.js';
import { recentResults, rerunRequest, resultSummary } from '../../model/genresults.js';
import { MODE_LABELS } from '../../model/genform.js';
import { displayName } from '../../model/clipname.js';
import { generationMeta } from './state.js';
import { clipPayload, attachClipDrag, attachClipInsert } from '../library/drag.js';
import { addPreviewControls } from '../library/preview-ui.js';
import { getLibraryClip } from '../library/library.js';

const CLEARED_KEY = 'composer_gen_results_cleared';

let clearedAt = 0;
try { clearedAt = Number(localStorage.getItem(CLEARED_KEY)) || 0; } catch { /* storage blocked */ }

let onRerun = () => {};
const els = {};

/** One draggable take row; `item` is the job result item ({filename, midi, meta}). */
function takeRow(entry, item, prefix = '') {
  const lib = getLibraryClip(item.filename);
  // Same name as the library row: the take's generation meta, the job prompt as a fallback.
  const meta = generationMeta(item.filename) || item.meta || {};
  const name = displayName(item.filename, meta.prompt ? meta : { ...meta, prompt: entry.prompt });

  const li = document.createElement('li');
  li.className = 'clip-row gen-result-take';
  li.tabIndex = 0;
  li.dataset.filename = item.filename;
  li.title = `${item.filename.split('/').pop()}\nFolder: ${item.filename.split('/').slice(0, -1).join('/') || '(root)'}\nDrag onto the timeline, or double-click / Shift+Enter to insert at the playhead`;

  const body = document.createElement('div');
  body.className = 'clip-body';
  const label = document.createElement('span');
  label.className = 'clip-name';
  label.dataset.filename = item.filename;
  label.textContent = prefix ? `${prefix} · ${name}` : name;
  const sub = document.createElement('span');
  sub.className = 'clip-meta';
  const seed = Number.isInteger(item.meta?.seed) ? `seed ${item.meta.seed}` : '';
  const dur = lib?.duration != null ? `${Number(lib.duration).toFixed(2)}s` : '';
  sub.textContent = [dur, seed].filter(Boolean).join(' · ') || (MODE_LABELS[entry.mode] || entry.mode);
  body.append(label, sub);
  li.append(body);

  addPreviewControls(li, item.filename, name);
  // Same payload as a library row; the library's list item adds duration/analysis when known.
  attachClipDrag(li, () => clipPayload(getLibraryClip(item.filename) || item));
  attachClipInsert(li, () => clipPayload(getLibraryClip(item.filename) || item));
  return li;
}

function actionButton(text, title, handler, { disabledReason = null } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn-sm';
  b.textContent = text;
  b.title = disabledReason || title;
  b.disabled = !!disabledReason;
  b.addEventListener('click', handler);
  return b;
}

function resultBlock(entry) {
  const box = document.createElement('li');
  box.className = 'gen-result';
  box.dataset.jobId = entry.id;

  const head = document.createElement('div');
  head.className = 'gen-result-head';
  const title = document.createElement('span');
  title.className = 'gen-result-title';
  title.textContent = entry.files.length > 1 ? `◆ ${entry.prompt || 'Variations'} (${entry.files.length})` : resultSummary(entry, MODE_LABELS);
  title.title = [entry.label, entry.prompt].filter(Boolean).join('\n');
  head.append(title);
  if (entry.files.length > 1) {
    const files = entry.files;
    const audition = actionButton(isAuditioning(files) ? '■ Stop' : '▶ Audition', 'Play the takes one after another',
      () => toggleAudition(files, { onChange: render }));
    head.append(audition);
  }
  box.append(head);

  const takes = document.createElement('ul');
  takes.className = 'gen-result-takes';
  const items = entry.files.map((f) => entry.items.find((i) => i.filename === f) || { filename: f, midi: null, meta: {} });
  takes.append(...items.map((item, i) => takeRow(entry, item, entry.files.length > 1 ? `Take ${i + 1}` : '')));
  box.append(takes);

  const same = rerunRequest(entry, { sameSeed: true });
  const fresh = rerunRequest(entry, { sameSeed: false });
  const actions = document.createElement('div');
  actions.className = 'gen-result-actions';
  actions.append(
    actionButton('Again (same seed)', 'Run this generation again with the same settings and seed',
      () => onRerun(entry, same.body), { disabledReason: same.error }),
    actionButton('New seed', 'Run this generation again with a random seed',
      () => onRerun(entry, fresh.body), { disabledReason: fresh.error }),
  );
  box.append(actions);
  return box;
}

export function render() {
  if (!els.box) return;
  const results = recentResults(getHistory(), { clearedAt });
  els.box.hidden = results.length === 0;
  els.list.replaceChildren(...results.map(resultBlock));
}

function clearResults() {
  clearedAt = Date.now();
  try { localStorage.setItem(CLEARED_KEY, String(clearedAt)); } catch { /* storage blocked */ }
  render();
}

/**
 * @param {{onRerun: (entry: object, body: object) => void}} opts
 *   onRerun submits `body` (POST /api/generate) like the Generate button does.
 */
export function initResults(opts) {
  onRerun = opts.onRerun;
  els.box = document.getElementById('gen-results');
  els.list = document.getElementById('gen-results-list');
  document.getElementById('btn-gen-results-clear')?.addEventListener('click', clearResults);
  onHistoryChange(render);
  render();
}
