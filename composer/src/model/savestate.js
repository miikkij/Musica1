/**
 * Save state: is the document different from what was last saved, loaded or created?
 * Compares a hash of the current undo-history snapshot with the one recorded at the last
 * Save/Load/New (so undoing back to the saved state is clean again), plus a flag for
 * changes outside the undo history (project name, key). Pure module: no DOM, no audio.
 */

/** FNV-1a 32-bit hash as 8 hex digits. */
export function hashString(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export class SaveState {
  constructor() {
    this.savedHash = null;
    this.extra = false;
  }

  /** The document `json` (history snapshot) is now the saved state. */
  markSaved(json) {
    this.savedHash = hashString(json || '');
    this.extra = false;
  }

  /** A change that the undo history doesn't track (rename, key/scale). */
  markExtraDirty() {
    this.extra = true;
  }

  isDirty(json) {
    return this.extra || this.savedHash !== hashString(json || '');
  }

  /** Persistable form (survives a reload alongside the autosave). */
  record() {
    return { hash: this.extra ? null : this.savedHash };
  }

  restore(rec) {
    this.savedHash = rec && typeof rec.hash === 'string' ? rec.hash : null;
    this.extra = false;
  }
}

const DEVICE_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/;

/**
 * Same rule as the server (services/paths.py validate_project_name): ^[\w\- .]{1,64}$,
 * no leading dot, no trailing dot or space, no Windows device name before the first dot.
 */
export function isValidProjectName(name) {
  if (typeof name !== 'string') return false;
  if (!/^[\w\- .]{1,64}$/.test(name) || name.startsWith('.') || /[. ]$/.test(name)) return false;
  return !DEVICE_NAMES.test(name.split('.')[0].trim().toUpperCase());
}

export function formatSavedAt(date) {
  return `Saved ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
