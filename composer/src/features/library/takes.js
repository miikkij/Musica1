/**
 * Culling takes in the library: star (favourite) and delete.
 *
 * Stars live on the server (POST /api/clips/favorite), so every browser sees them, and the
 * "Favorites" chip filters on them. Delete moves the take and its MIDI to the generations
 * folder's .trash (DELETE /api/clips/...): it asks first, says if the timeline or a saved
 * project uses the file, and the toast offers Undo (POST /api/clips/restore).
 */
import { setClipFavorite, deleteClip, restoreClip } from '../../api.js';
import { toast, showDialog } from '../../toast.js';
import { doc } from '../../store.js';
import { displayName } from '../../model/clipname.js';

// Rows keep focus after a mouse drag onto the timeline (the canvas takes no focus), so a
// later F (zoom to fit) or Delete (delete timeline clips) would land on the row. Row
// shortcuts therefore only work when the row got its focus from the keyboard.
let lastInput = 'keyboard';
document.addEventListener('pointerdown', () => { lastInput = 'pointer'; }, true);
document.addEventListener('keydown', () => { lastInput = 'keyboard'; }, true);

/** Remember on `row` whether its current focus came from the keyboard. */
export function trackKeyboardFocus(row) {
  row.addEventListener('focus', () => { row.dataset.keyboardFocus = lastInput === 'keyboard' ? '1' : ''; });
  row.addEventListener('blur', () => { row.dataset.keyboardFocus = ''; });
}

/** True when the focused `row` was reached with the keyboard (Tab, arrows, Escape back from a dialog). */
export function hasKeyboardFocus(row) {
  return row.dataset.keyboardFocus === '1';
}

/** Resolves true when the user confirms. `lines` are plain text (never HTML). */
/** A yes/no dialog of plain-text lines (escaped). Resolves true for OK. */
export function confirmDialog(title, lines, okLabel) {
  return new Promise((resolve) => {
    let answered = false;
    const box = document.createElement('div');
    for (const line of lines) {
      const p = document.createElement('p');
      p.textContent = line;
      box.appendChild(p);
    }
    showDialog(title, box.innerHTML, [
      { label: 'Cancel', action: () => { answered = true; resolve(false); } },
      { label: okLabel, primary: true, action: () => { answered = true; resolve(true); } },
    ], { onClose: () => { if (!answered) resolve(false); } });
  });
}

/**
 * Star or unstar a take. `onChange(favorite)` updates the UI at once (rolled back on error).
 * @returns {Promise<boolean|null>} the new state, or null when it failed
 */
export async function toggleFavorite(clip, onChange) {
  const next = !clip.favorite;
  onChange?.(next);
  try {
    await setClipFavorite(clip.filename, next);
    return next;
  } catch (err) {
    onChange?.(!next);
    toast(`Could not ${next ? 'star' : 'unstar'} the take: ${err.message}`, 'error');
    return null;
  }
}

/**
 * Delete a take (to the trash) after asking. `onDeleted()` runs when it is gone,
 * `onRestored()` after Undo.
 * @returns {Promise<boolean>} true when deleted
 */
export async function deleteTake(clip, { onDeleted, onRestored } = {}) {
  const name = displayName(clip.filename, clip.meta || {});
  const onTimeline = doc.tracks.reduce((n, t) => n + t.clips.filter((c) => c.filename === clip.filename).length, 0);
  const lines = [`Delete "${name}" (${clip.filename})? It moves to the generations folder's .trash, with its MIDI.`];
  if (onTimeline) lines.push(`${onTimeline} clip(s) on the timeline use it: they keep playing now, but show as missing after a reload.`);
  if (!(await confirmDialog('Delete take?', lines, 'Delete'))) return false;

  let result;
  try {
    result = await deleteClip(clip.filename);
  } catch (err) {
    if (err.status !== 409 || !err.projects?.length) {   // e.g. 409 "in use right now"
      toast(`Could not delete the take: ${err.message}`, 'error');
      return false;
    }
    const list = err.projects.slice(0, 5).join(', ') + (err.projects.length > 5 ? `, +${err.projects.length - 5} more` : '');
    const again = await confirmDialog('Used by saved projects', [
      `"${name}" is used by ${err.projects.length} saved project(s): ${list}.`,
      'Those projects will show it as missing. Delete it anyway?',
    ], 'Delete anyway');
    if (!again) return false;
    try {
      result = await deleteClip(clip.filename, { force: true });
    } catch (err2) {
      toast(`Could not delete the take: ${err2.message}`, 'error');
      return false;
    }
  }
  onDeleted?.();
  toast(`Deleted "${name}"`, 'success', 8000, {
    action: {
      label: 'Undo',
      run: async () => {
        try {
          await restoreClip(result.trash);
          toast(`Restored "${name}"`, 'success', 2500);
          onRestored?.();
        } catch (err) {
          toast(`Could not restore: ${err.message}`, 'error');
        }
      },
    },
  });
  return true;
}
