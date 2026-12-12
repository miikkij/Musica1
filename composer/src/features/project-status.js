/**
 * Project name and save state in the transport bar: the name (click to rename), a dirty
 * dot when the document differs from the last Save/Load/New, "Saved 12:04" after a save,
 * and a beforeunload prompt only while dirty. The save state survives reloads next to the
 * autosave (localStorage.composer_saved). Logic: model/savestate.js.
 */
import { SaveState, formatSavedAt, isValidProjectName } from '../model/savestate.js';
import { currentSnapshotJson, subscribe } from '../store.js';
import { dialogPrompt, showDialog, toast } from '../toast.js';

const KEY = 'composer_saved';
const state = new SaveState();
let savedText = '';
let els = null;
let getName = () => '';
let setName = () => {};

function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(state.record())); } catch { /* storage blocked */ }
}

function readRecord() {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
}

export function isDirty() {
  return state.isDirty(currentSnapshotJson());
}

/** Re-render the name, dirty dot and saved time. */
export function refreshProjectStatus() {
  if (!els) return;
  const name = getName() || 'Untitled';
  const dirty = isDirty();
  if (els.name.textContent !== name) els.name.textContent = name;
  els.name.setAttribute('aria-label', `Project ${name}${dirty ? ', unsaved changes' : ''}. Click to rename`);
  els.dirty.hidden = !dirty;
  els.saved.textContent = dirty ? '' : savedText;
  document.title = `${dirty ? '• ' : ''}${name} — Composer`;
}

/** The current document is the saved state (after Save, Load or New). */
export function markClean({ saved = false } = {}) {
  state.markSaved(currentSnapshotJson());
  savedText = saved ? formatSavedAt(new Date()) : '';
  persist();
  refreshProjectStatus();
}

/** A change the undo history doesn't track (project name, key, song length). */
export function markExtraDirty() {
  state.markExtraDirty();
  persist();
  refreshProjectStatus();
}

/**
 * After the startup restore: clean if the restored document is the one last saved (or
 * there is nothing to lose), otherwise dirty.
 */
export function restoreSaveState({ hasContent }) {
  const rec = readRecord();
  state.restore(rec);
  if (!rec?.hash && !hasContent) state.markSaved(currentSnapshotJson());
  persist();
  refreshProjectStatus();
}

/**
 * Ask before throwing away unsaved changes. Resolves true when there is nothing to lose
 * or the user confirmed `confirmLabel`.
 */
/**
 * Ask before throwing away unsaved changes. Resolves true to go on. With `onSave`
 * (async () => boolean) the dialog also offers "Save first": it goes on only if the save worked.
 */
export function confirmDiscard(what, confirmLabel, { onSave = null } = {}) {
  if (!isDirty()) return Promise.resolve(true);
  return new Promise((resolve) => {
    let answered = false;
    const answer = (v) => () => { answered = true; resolve(v); };
    const body = document.createElement('p');
    body.textContent = `"${getName() || 'Untitled'}" has changes since the last save. ${what}`;
    const buttons = [{ label: 'Cancel', action: answer(false) }];
    if (onSave) {
      buttons.push({
        label: 'Save first',
        action: () => {
          answered = true;
          // After this dialog closes (the save may open its own name dialog).
          setTimeout(() => Promise.resolve(onSave()).then((ok) => resolve(!!ok), () => resolve(false)), 0);
        },
      });
    }
    buttons.push({ label: confirmLabel, primary: true, action: answer(true) });
    showDialog('Unsaved changes', body.outerHTML, buttons, { onClose: () => { if (!answered) resolve(false); } });
  });
}

async function rename() {
  const current = getName() || '';
  const name = await dialogPrompt('Project name:', current || 'my-project');
  if (name == null) return;
  const trimmed = name.trim();
  if (!trimmed || trimmed === current) return;
  if (!isValidProjectName(trimmed)) {
    toast('Project names may use letters, digits, spaces, "-", "_" and "." (max 64, no leading dot)', 'warning', 6000);
    return;
  }
  setName(trimmed);
  markExtraDirty();
}

/** @param {{getName: () => string, setName: (name: string) => void}} opts */
export function initProjectStatus(opts) {
  getName = opts.getName;
  setName = opts.setName;
  els = {
    name: document.getElementById('project-name'),
    dirty: document.getElementById('project-dirty'),
    saved: document.getElementById('project-saved'),
  };
  els.name?.addEventListener('click', rename);
  subscribe('history', refreshProjectStatus);
  window.addEventListener('beforeunload', (e) => {
    if (!isDirty()) return;
    e.preventDefault();
    e.returnValue = ''; // the browser shows its own "leave site?" prompt
  });
  refreshProjectStatus();
}
