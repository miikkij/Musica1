import { saveProject, loadProject, listProjects, exportMix } from './api.js';
import { toast, dialogPrompt, dialogSelect } from './toast.js';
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
let applying = false;

/** Keys main.js keeps in projectState and stores as top-level extras in the file. */
const STATE_EXTRAS = ['keyNote', 'keyScale', 'targetLength'];

export function getProjectName() { return projectName; }
export function setProjectName(name) { projectName = String(name || ''); }

/** True while a project is being applied; autosave must not run then. */
export function isApplyingProject() {
  return applying;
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
 * @returns {Promise<{missing: string[]}>}
 */
export async function applyProject(json, projectState, { label = 'Project' } = {}) {
  const doc = deserializeProject(json);
  applying = true;
  try {
    projectName = doc.name || '';
    docExtras = { ...doc.extras };
    for (const k of STATE_EXTRAS) delete docExtras[k];

    projectState.bpm = doc.bpm;
    projectState.masterVolume = doc.masterVolume;
    projectState.keyNote = doc.extras.keyNote ?? '';   // projects without a key stay keyless
    projectState.keyScale = doc.extras.keyScale ?? projectState.keyScale ?? 'minor';
    projectState.targetLength = doc.extras.targetLength ?? null;
    loadGenOpts(doc.generationOpts || {});

    player.stop();
    const { missing } = await loadDocument(doc);
    resetView();
    syncTransportInputs(projectState);
    if (missing.length) {
      const list = missing.slice(0, 5).join(', ') + (missing.length > 5 ? `, +${missing.length - 5} more` : '');
      toast(`${label}: ${missing.length} missing audio file(s) kept as placeholders: ${list}`, 'warning', 10000);
    }
    return { missing };
  } finally {
    applying = false;
  }
}

/** Reset to an empty project (also clears the decoded audio cache). */
export function resetProject(projectState) {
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
  if (saveAs || !name) {
    const answer = await dialogPrompt(saveAs ? 'Save project as:' : 'Save project as:', projectName || 'my-project');
    if (!answer || !answer.trim()) return false;
    name = answer.trim();
  }
  if (!isValidProjectName(name)) {
    toast('Project names may use letters, digits, spaces, "-", "_" and "." (max 64, no leading dot)', 'warning', 6000);
    return false;
  }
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

/**
 * List projects, let user choose one, load it.
 * @returns {Promise<boolean>} true when a project was loaded
 */
export async function loadProjectUI(projectState) {
  let projects;
  try {
    projects = await listProjects();
  } catch (err) {
    toast(`Failed to list projects: ${err.message}`, 'error');
    return false;
  }

  if (!projects || projects.length === 0) {
    toast('No saved projects found.', 'warning');
    return false;
  }

  const selected = await dialogSelect('Load project:', projects);
  if (!selected) return false;

  let loaded;
  try {
    loaded = await loadProject(selected);
  } catch (err) {
    toast(`Failed to load "${selected}": ${err.message}`, 'error');
    return false;
  }

  await applyProject({ ...loaded, name: loaded.name || selected }, projectState, { label: `"${selected}"` });
  toast(`Project "${selected}" loaded.`, 'success');
  return true;
}

/**
 * Ask user for format, POST the project to /api/export, trigger download.
 */
export async function exportMixUI(projectState) {
  const project = buildProject(projectState);
  if (project.tracks.length === 0) {
    toast('No tracks to export. Add clips to the timeline first.', 'warning');
    return;
  }

  const format = await dialogSelect('Export format:', ['MP3 (smaller, shareable)', 'WAV (lossless, larger)']);
  if (!format) return;
  const fmt = format.startsWith('MP3') ? 'mp3' : 'wav';

  const LOUDNESS = [
    { label: 'Off: keep the mix level', target: null },
    { label: '-14 LUFS: streaming (Spotify, YouTube)', target: -14 },
    { label: '-16 LUFS: quieter streaming, podcasts', target: -16 },
    { label: '-9 LUFS: club / loud master', target: -9 },
  ];
  const loudChoice = await dialogSelect('Loudness (true peak limited to -1 dBTP):', LOUDNESS.map(l => l.label));
  if (!loudChoice) return;
  const targetLufs = LOUDNESS.find(l => l.label === loudChoice)?.target ?? null;

  const btn = document.getElementById('btn-export');
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Exporting...';

  try {
    const blob = await exportMix(project, fmt, { targetLufs });

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mix-${Date.now()}.${fmt}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    const level = [blob.lufs != null ? `${blob.lufs.toFixed(1)} LUFS` : null,
      blob.truePeak != null ? `${blob.truePeak.toFixed(1)} dBTP` : null].filter(Boolean).join(' · ');
    toast(`Mix exported as ${fmt.toUpperCase()}${level ? ` (${level})` : ''}`, 'success', 6000);
    if (blob.warning) toast(blob.warning, 'warning', 10000);
  } catch (err) {
    toast(`Export failed: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
}
