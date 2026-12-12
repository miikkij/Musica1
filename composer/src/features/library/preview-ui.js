/**
 * Preview controls on sidebar rows (library and Generate results): a ▶/■ button, a thin
 * progress bar, Enter on the focused row, and the library header's "Loop" toggle.
 * Every row showing the same file reflects the one shared preview state.
 */
import {
  togglePreview, stopPreview, previewFile, onPreviewChange, onPreviewProgress, getPreviewLoop, setPreviewLoop,
} from './preview.js';
import { onClipDragStart } from './drag.js';

const PLAY = '▶';
const STOP = '■';

let activeRows = [];

function rowsFor(file) {
  if (!file) return [];
  return [...document.querySelectorAll('[data-preview-file]')].filter((n) => n.dataset.previewFile === file);
}

function applyState(row, on, label) {
  row.classList.toggle('previewing', on);
  const btn = row.querySelector('.clip-play');
  if (btn) {
    btn.textContent = on ? STOP : PLAY;
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', on ? `Stop preview of ${label || 'clip'}` : `Preview ${label || 'clip'}`);
    btn.title = on ? 'Stop preview (Enter)' : 'Preview (Enter)';
  }
  if (!on) {
    const fill = row.querySelector('.clip-progress-fill');
    if (fill) fill.style.width = '0%';
  }
}

function syncAll(file) {
  for (const row of document.querySelectorAll('[data-preview-file]')) {
    applyState(row, row.dataset.previewFile === file, row.dataset.previewLabel);
  }
  activeRows = rowsFor(file);
}

function onProgress(file, fraction) {
  if (activeRows.some((r) => !r.isConnected) || !activeRows.length) activeRows = rowsFor(file);
  const width = `${(fraction * 100).toFixed(2)}%`;
  for (const row of activeRows) {
    const fill = row.querySelector('.clip-progress-fill');
    if (fill) fill.style.width = width;
  }
}

/**
 * Add a preview button (first child) and a progress bar (last child) to `row`, and make
 * Enter on the focused row toggle the preview.
 * @param {HTMLElement} row  a focusable row element
 * @param {string} filename  contract-1 path
 * @param {string} label     display name (button label, error toast)
 */
export function addPreviewControls(row, filename, label) {
  row.dataset.previewFile = filename;
  row.dataset.previewLabel = label;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'clip-play';
  btn.tabIndex = -1; // the row is the keyboard target (Enter)
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePreview(filename, { label });
    row.focus({ preventScroll: true });
  });

  const bar = document.createElement('div');
  bar.className = 'clip-progress';
  bar.setAttribute('aria-hidden', 'true');
  const fill = document.createElement('div');
  fill.className = 'clip-progress-fill';
  bar.append(fill);

  row.prepend(btn);
  row.append(bar);
  row.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.target !== row || e.repeat) return; // Shift+Enter inserts
    e.preventDefault();
    togglePreview(filename, { label });
  });

  const on = previewFile() === filename;
  applyState(row, on, label);
  if (on) activeRows.push(row);
  return btn;
}

/** Wire the shared preview state to the rows, the Loop toggle and drag-to-stop. Once. */
let wired = false;
export function initPreviewUi() {
  if (wired) return;
  wired = true;
  onPreviewChange(syncAll);
  onPreviewProgress(onProgress);
  onClipDragStart(stopPreview);
  const loop = document.getElementById('chk-preview-loop');
  if (loop) {
    loop.checked = getPreviewLoop();
    loop.addEventListener('change', () => setPreviewLoop(loop.checked));
  }
}
