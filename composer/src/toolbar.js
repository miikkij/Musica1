let currentMode = 'cursor';
let onModeChangeCallback = null;
let onZoomInCallback = null;
let onZoomOutCallback = null;

const MODE_BUTTONS = ['btn-mode-cursor', 'btn-mode-move', 'btn-mode-select'];

export function initToolbar({ onModeChange, onZoomIn, onZoomOut, onUndo, onRedo, onSnapChange }) {
  onModeChangeCallback = onModeChange;
  onZoomInCallback = onZoomIn;
  onZoomOutCallback = onZoomOut;

  MODE_BUTTONS.forEach(id => {
    const btn = document.getElementById(id);
    btn.addEventListener('click', () => {
      setMode(btn.dataset.mode);
    });
  });

  document.getElementById('btn-zoom-in').addEventListener('click', () => {
    if (onZoomInCallback) onZoomInCallback();
  });
  document.getElementById('btn-zoom-out').addEventListener('click', () => {
    if (onZoomOutCallback) onZoomOutCallback();
  });
  document.getElementById('btn-undo').addEventListener('click', () => onUndo && onUndo());
  document.getElementById('btn-redo').addEventListener('click', () => onRedo && onRedo());
  const snapSelect = document.getElementById('select-snap');
  snapSelect.addEventListener('change', () => {
    if (onSnapChange) onSnapChange(snapSelect.value);
    snapSelect.blur(); // keep keyboard shortcuts (a focused select swallows them)
  });
}

/** Show the snap division (view pref restored at startup). */
export function setSnapSelect(division) {
  const el = document.getElementById('select-snap');
  if (el && [...el.options].some(o => o.value === division)) el.value = division;
}

/** Enable/disable undo/redo buttons; tooltips name the action. */
export function setHistoryState({ undoLabel, redoLabel }) {
  const undoBtn = document.getElementById('btn-undo');
  const redoBtn = document.getElementById('btn-redo');
  if (!undoBtn || !redoBtn) return;
  undoBtn.disabled = !undoLabel;
  redoBtn.disabled = !redoLabel;
  undoBtn.title = undoLabel ? `Undo ${undoLabel} (Ctrl+Z)` : 'Nothing to undo';
  redoBtn.title = redoLabel ? `Redo ${redoLabel} (Ctrl+Shift+Z)` : 'Nothing to redo';
}

export function setMode(mode) {
  currentMode = mode;
  MODE_BUTTONS.forEach(id => {
    const btn = document.getElementById(id);
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });
  if (onModeChangeCallback) onModeChangeCallback(mode);
}

export function getMode() {
  return currentMode;
}
