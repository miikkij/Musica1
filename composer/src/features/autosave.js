/**
 * Autosave to localStorage: the project (v2 JSON) and the per-browser view preferences.
 *
 * Writes only when something changed (the undo snapshot string changes only on a commit),
 * and stays off until `setReady(true)`: a slow or failed startup restore must never
 * overwrite the stored project with an empty one.
 */
export const STORAGE_KEY = 'composer_autosave';   // project v2 JSON (older autosaves are migrated on load)
export const VIEW_KEY = 'composer_view';          // zoom etc.; view state is not part of the project

export function readJson(key) {
  try {
    const raw = localStorage.getItem(key);
    if (raw) return JSON.parse(raw);
  } catch (e) {
    console.warn(`Failed to read ${key}:`, e);
  }
  return null;
}

/**
 * @param {{
 *   canSave: () => boolean,        // false while a project loads or applies
 *   documentKey: () => string,     // changes whenever the document changes (undo snapshot)
 *   projectKey: () => string,      // the non-document project values (name, key, options...)
 *   buildProject: () => object,    // the project to store
 *   viewPrefs: () => object,
 * }} deps
 */
export function createAutosave(deps) {
  let ready = false;
  let last = { doc: null, project: null, view: null };

  function save({ force = false } = {}) {
    if (!ready || !deps.canSave()) return;
    try {
      const doc = deps.documentKey();
      const project = deps.projectKey();
      if (force || doc !== last.doc || project !== last.project) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(deps.buildProject()));
        last = { ...last, doc, project };
      }
      const view = JSON.stringify(deps.viewPrefs());
      if (force || view !== last.view) {
        localStorage.setItem(VIEW_KEY, view);
        last.view = view;
      }
    } catch (e) {
      console.warn('Autosave failed:', e);
    }
  }

  return {
    save,
    setReady(value) { ready = !!value; },
    /** Drop the stored project (New) and forget what was written, so the next save writes. */
    clearStoredProject() {
      localStorage.removeItem(STORAGE_KEY);
      last = { doc: null, project: null, view: null };
    },
    /** Every 3 s, and whatever is current when the page is left. */
    start(intervalMs = 3000) {
      setInterval(save, intervalMs);
      window.addEventListener('beforeunload', () => save({ force: true }));
    },
  };
}
