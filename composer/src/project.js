import { saveProject, loadProject, listProjects, listProjectDetails, deleteSavedProject } from './api.js';
import { openExportDialog } from './features/export-dialog.js';
import { contentEnd } from './model/loop.js';
import { barDuration } from './model/timebase.js';
import { toast, dialogPrompt, dialogSelect, showDialog } from './toast.js';
import { isValidProjectName } from './model/savestate.js';
import { getGenOpts, loadGenOpts, resetGenOpts } from './sidebar.js';
import { serializeProject, deserializeProject } from './model/project.js';
import { getState, loadDocument, clearDocument } from './store.js';
import { resetView } from './engine.js';
import * as player from './audio/player.js';
import { clearWaveformCache } from './view/waveform.js';

/** Project-level keys the engine doesn't own (kept from the loaded file). */
let docExtras = {};
let projectName = '';
// Token of the newest applyProject in progress (0 = none). A superseded apply changes nothing.
let applying = 0;
let applySeq = 0;

/** Keys main.js keeps in projectState and stores as top-level extras in the file. */
const STATE_EXTRAS = ['keyNote', 'keyScale', 'targetLength'];

export function getProjectName() { return projectName; }
export function setProjectName(name) { projectName = String(name || ''); }

/** True while a project is being applied; autosave must not run then. */
export function isApplyingProject() {
  return applying !== 0;
}

/** Current project as v2 JSON. */
export function buildProject(projectState) {
  const extras = { ...docExtras };
  for (const k of STATE_EXTRAS) extras[k] = projectState[k] ?? null;
  return serializeProject({
    ...getState(),
    name: projectName,
    generationOpts: getGenOpts(),
    extras,
  });
}

/** Push projectState values into the transport inputs. */
export function syncTransportInputs(projectState) {
  const set = (id, v) => { const el = document.getElementById(id); if (el && v != null) el.value = v; };
  set('input-bpm', projectState.bpm);
  set('select-key-note', projectState.keyNote);
  set('select-key-scale', projectState.keyScale);
  set('input-master-vol', projectState.masterVolume);
  const len = document.getElementById('input-length');
  if (len) {
    len.value = projectState.targetLength
      ? `${Math.floor(projectState.targetLength / 60)}:${String(projectState.targetLength % 60).padStart(2, '0')}`
      : 'auto';
  }
  const ts = document.getElementById('select-time-sig');
  if (ts) ts.value = getState().timeSignature.join('/');
}

/**
 * Load any supported project shape (v2, v1 file, v1 autosave) into the app.
 * Missing audio files are kept as placeholders and reported once.
 *
 * When New or another load happens while the audio loads, this apply is superseded: it
 * changes nothing (name, key, generation options, document) and resolves with `stale: true`.
 * @returns {Promise<{missing: string[], stale?: boolean}>}
 */
export async function applyProject(json, projectState, { label = 'Project' } = {}) {
  const doc = deserializeProject(json);
  const token = ++applySeq;
  applying = token;
  try {
    player.stop();
    const { missing, stale } = await loadDocument(doc);
    if (stale) return { missing: [], stale: true };

    // Only now that the document is in: the project-level values that go with it.
    projectName = doc.name || '';
    docExtras = { ...doc.extras };
    for (const k of STATE_EXTRAS) delete docExtras[k];
    projectState.bpm = doc.bpm;
    projectState.masterVolume = doc.masterVolume;
    projectState.keyNote = doc.extras.keyNote ?? '';   // projects without a key stay keyless
    projectState.keyScale = doc.extras.keyScale ?? projectState.keyScale ?? 'minor';
    projectState.targetLength = doc.extras.targetLength ?? null;
    loadGenOpts(doc.generationOpts || {});

    resetView();
    syncTransportInputs(projectState);
    if (missing.length) {
      const list = missing.slice(0, 5).join(', ') + (missing.length > 5 ? `, +${missing.length - 5} more` : '');
      toast(`${label}: ${missing.length} missing audio file(s) kept as placeholders: ${list}`, 'warning', 10000);
    }
    return { missing };
  } finally {
    if (applying === token) applying = 0;
  }
}

/** Reset to an empty project (also clears the decoded audio cache). */
export function resetProject(projectState) {
  applying = 0; // an apply still loading is superseded (clearDocument makes its load stale)
  projectName = '';
  docExtras = {};
  Object.assign(projectState, { bpm: 120, keyNote: '', keyScale: 'minor', masterVolume: 1, targetLength: null });
  player.stop();
  player.seek(0);
  clearDocument();
  clearWaveformCache();
  resetView();
  resetGenOpts();
  syncTransportInputs(projectState);
}

/**
 * PUT /api/project/{name}. Saves under the project's name; asks for one first when the
 * project has none (Untitled) or for Save As.
 * @returns {Promise<boolean>} true when saved
 */
export async function saveProjectUI(projectState, { saveAs = false } = {}) {
  let name = projectName;
  const asked = saveAs || !name;
  if (asked) {
    const answer = await dialogPrompt('Save project as:', projectName || 'my-project');
    if (!answer || !answer.trim()) return false;
    name = answer.trim();
  }
  if (!isValidProjectName(name)) {
    toast('Project names may use letters, digits, spaces, "-", "_" and "." (max 64, no leading dot)', 'warning', 6000);
    return false;
  }
  // A typed name that belongs to another saved project would replace it without a word.
  if (asked && name.toLowerCase() !== projectName.toLowerCase() && !(await confirmOverwrite(name))) return false;
  try {
    const prev = projectName;
    projectName = name;
    try {
      await saveProject(projectName, buildProject(projectState));
    } catch (err) {
      projectName = prev;
      throw err;
    }
    toast(`Project "${projectName}" saved.`, 'success');
    return true;
  } catch (err) {
    toast(`Failed to save project: ${err.message}`, 'error');
    return false;
  }
}

/** True when no other saved project has this name (case-insensitive, as on Windows), or the user agrees to replace it. */
async function confirmOverwrite(name) {
  let existing = [];
  try {
    existing = await listProjects();
  } catch {
    return true; // can't tell; the save itself reports a dead backend
  }
  const taken = (existing || []).find((p) => String(p).toLowerCase() === name.toLowerCase());
  if (!taken) return true;
  return new Promise((resolve) => {
    let answered = false;
    const answer = (v) => () => { answered = true; resolve(v); };
    const body = document.createElement('p');
    body.textContent = `A project named "${taken}" already exists. Replace it with this one?`;
    showDialog('Replace project?', body.outerHTML, [
      { label: 'Cancel', action: answer(false) },
      { label: 'Replace', primary: true, action: answer(true) },
    ], { onClose: () => { if (!answered) resolve(false); } });
  });
}

/**
 * List projects, let user choose one, load it.
 * @returns {Promise<boolean>} true when a project was loaded
 */
/** "name · 12 Dec 2026 18:40" labels (newest first) and the map back to names. */
async function pickProject(title) {
  let rows;
  try {
    rows = await listProjectDetails();
  } catch (err) {
    toast(`Failed to list projects: ${err.message}`, 'error');
    return null;
  }
  if (!rows || rows.length === 0) {
    toast('No saved projects found.', 'warning');
    return null;
  }
  const byLabel = new Map();
  const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  for (const r of rows) {
    const name = typeof r === 'string' ? r : r.name;
    const when = typeof r === 'object' && r.modified ? fmt.format(new Date(r.modified * 1000)) : '';
    byLabel.set(when ? `${name} · ${when}` : name, name);
  }
  const choice = await dialogSelect(title, [...byLabel.keys()]);
  return choice ? byLabel.get(choice) : null;
}

/** Pick a saved project and delete its file (asks first; the audio stays in the library). */
export async function deleteProjectUI() {
  const name = await pickProject('Delete which project?');
  if (!name) return false;
  const sure = await new Promise((resolve) => {
    let answered = false;
    const body = document.createElement('p');
    body.textContent = `Delete the saved project "${name}"? This can't be undone. Its audio clips stay in the library.`;
    showDialog('Delete project?', body.outerHTML, [
      { label: 'Cancel', action: () => { answered = true; resolve(false); } },
      { label: 'Delete', primary: true, action: () => { answered = true; resolve(true); } },
    ], { onClose: () => { if (!answered) resolve(false); } });
  });
  if (!sure) return false;
  try {
    await deleteSavedProject(name);
  } catch (err) {
    toast(`Could not delete "${name}": ${err.message}`, 'error');
    return false;
  }
  toast(`Deleted the saved project "${name}"`, 'success');
  return true;
}

export async function loadProjectUI(projectState) {
  const selected = await pickProject('Load project:');
  if (!selected) return false;

  let loaded;
  try {
    loaded = await loadProject(selected);
  } catch (err) {
    toast(`Failed to load "${selected}": ${err.message}`, 'error');
    return false;
  }

  const { stale } = await applyProject({ ...loaded, name: loaded.name || selected }, projectState, { label: `"${selected}"` });
  if (stale) return false; // New or another load won meanwhile
  toast(`Project "${selected}" loaded.`, 'success');
  return true;
}

/**
 * The export dialog (format, loudness, range, file name), then POST /api/export.
 */
export async function exportMixUI(projectState) {
  const project = buildProject(projectState);
  if (project.tracks.length === 0) {
    toast('No tracks to export. Add clips to the timeline first.', 'warning');
    return false;
  }
  const state = getState();
  return openExportDialog({
    project,
    name: projectName,
    end: contentEnd(state.tracks),
    loopRegion: state.loopRegion,
    markers: state.markers,
    minLength: barDuration(state.bpm, state.timeSignature),
  });
}
