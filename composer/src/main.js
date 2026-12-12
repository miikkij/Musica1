import './style.css';
import './chrome.css';
import { refreshClipLibrary, initGeneratePanel, cycleClipSort, getGenOpts } from './sidebar.js';
import { initToolbar, setMode as setToolbarMode, setHistoryState, setSnapSelect } from './toolbar.js';
import {
  saveProjectUI, loadProjectUI, exportMixUI, buildProject, applyProject, resetProject,
  syncTransportInputs, isApplyingProject, getProjectName, setProjectName,
} from './project.js';
import {
  initProjectStatus, markClean, markExtraDirty, restoreSaveState, confirmDiscard, isDirty,
} from './features/project-status.js';
import { legacyView } from './model/project.js';
import {
  initContextMenu, showContextMenu, hideContextMenu, setItemText, setItemState, isContextMenuOpen, setShortcutResolver,
} from './context-menu.js';
import { registerActions, actionForEvent, shortcutHint, getAction, actionLabel } from './actions.js';
import { formatKey, eventToKey, textEntryKind, shortcutAllowedIn } from './model/keys.js';
import { openPalette } from './features/palette.js';
import { toggleSidebar, isSidebarCollapsed, setSidebarCollapsed } from './features/library/sidebar-layout.js';
import { initMinimap } from './minimap.js';
import { initJobs } from './features/jobs.js';
import { initRegionAI, refreshRegionMenu, isRegionAction, runRegionAction } from './features/region-ai.js';
import { initAudioTools, refreshClipBadges } from './features/audio-tools.js';
import { initServerPeaks } from './features/peaks.js';
import { showTrackColorPopover, isTrackColorPopoverOpen } from './features/track-color.js';
import { initMeters, meterState } from './features/meters.js';
import { initPositionDisplay, getPositionPrimary } from './features/position.js';
import { openMidiViewer, midiPathOf } from './features/midi-viewer.js';
import { initOnboarding, setOnboardingReady } from './features/onboarding.js';
import {
  promptAddMarker, promptRenameMarker, selectSectionClips, duplicateSectionUI, loopSection, initMarkerSwatches,
} from './features/markers.js';
import { toast, dialogInfo, dialogSelect, dialogPrompt } from './toast.js';
import { barDuration, formatTime } from './model/timebase.js';
import { projectKey } from './model/musickey.js';
import { panLabel } from './model/mix.js';
import { formatDb } from './model/trackheader.js';
import { clipEnd, contentEnd } from './model/loop.js';
import {
  initEngine,
  requestDraw,
  getSelectedClip,
  getSelectedClips,
  selectAllClips,
  clearSelection,
  deleteSelection,
  duplicateSelection,
  copySelection,
  cutSelection,
  pasteClipboard,
  hasClipboard,
  getIsPlaying,
  setMode,
  setSnapDivision,
  getSnapDivision,
  setOnSelect,
  zoomIn,
  zoomOut,
  play,
  stopPlayback,
  seek,
  getPixelsPerSecond,
  setPixelsPerSecond,
  deleteSelectedAutomationPoint,
  clearAutomationSelection,
  hitTest,
  getSnap,
  confirmDeleteTrack,
  promptRenameTrack,
  setRulerMode,
  getRulerMode,
  setOnRulerModeChange,
  setOnMarkerDblClick,
  setOnTrackColorClick,
  zoomToFit,
  setFollowPlayhead,
  getFollowPlayhead,
} from './engine.js';
import {
  doc, subscribe, isRestoring, undo, redo, historyInfo, resetHistory, currentSnapshotJson,
  setBpm, setMasterVolume, moveTrack, findTrack, findClip,
  setTimeSignature, splitClips, setClipsMute, setClipsLoopCount, loopClipsUntil,
  findMarker, deleteMarker, setMarkerColor,
} from './store.js';
import * as player from './audio/player.js';
import { envelopeStats } from './audio/envelope.js';

const STORAGE_KEY = 'composer_autosave';   // project v2 JSON (older autosaves are migrated on load)
const VIEW_KEY = 'composer_view';          // zoom; view state is not part of the project

function readJson(key) {
  try {
    const raw = localStorage.getItem(key);
    if (raw) return JSON.parse(raw);
  } catch (e) {
    console.warn(`Failed to read ${key}:`, e);
  }
  return null;
}

const saved = readJson(STORAGE_KEY);
const savedView = { ...legacyView(saved), ...(readJson(VIEW_KEY) || {}) };

// Project-level values read by the sidebar (bpm, key) and saved as top-level extras.
const projectState = {
  bpm: 120,
  keyNote: '',          // '' = no project key: no key-clash tints, generators pick the key
  keyScale: 'minor',
  masterVolume: 1,
  targetLength: null,
};

// Autosave stays off until the startup restore finishes, so a slow or failed
// restore can never overwrite the stored project with an empty one.
let autosaveReady = false;

// What the last autosave wrote, so an idle project isn't serialised and stored every 3 s.
// The undo snapshot string only changes on a commit, so comparing it is enough for the document.
let lastAutosave = { snapshot: null, rest: null, view: null };

function autoSave({ force = false } = {}) {
  if (!autosaveReady || isRestoring() || isApplyingProject()) return;
  try {
    const snapshot = currentSnapshotJson();
    const rest = JSON.stringify([projectState, getProjectName(), getGenOpts()]);
    if (force || snapshot !== lastAutosave.snapshot || rest !== lastAutosave.rest) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(buildProject(projectState)));
      lastAutosave = { ...lastAutosave, snapshot, rest };
    }
    const view = JSON.stringify(viewPrefs());
    if (force || view !== lastAutosave.view) {
      localStorage.setItem(VIEW_KEY, view);
      lastAutosave.view = view;
    }
  } catch (e) {
    console.warn('Autosave failed:', e);
  }
}

/** Per-browser view/transport preferences (not part of the project). */
function viewPrefs() {
  return {
    pixelsPerSecond: getPixelsPerSecond(),
    loop: player.isLoopEnabled(),
    metronome: player.isMetronomeOn(),
    countIn: player.isCountInOn(),
    snap: getSnapDivision(),
    rulerMode: getRulerMode(),
    follow: getFollowPlayhead(),
    lcd: getPositionPrimary(),
  };
}

setInterval(autoSave, 3000);
// Leaving the page writes whatever is current (a drag in progress isn't in the snapshot).
window.addEventListener('beforeunload', () => autoSave({ force: true }));

syncTransportInputs(projectState);

// Undo/redo or a load replaced the document: mirror engine-owned values back into the UI.
subscribe('applied', () => {
  projectState.bpm = doc.bpm;
  projectState.masterVolume = doc.masterVolume;
  syncTransportInputs(projectState);
  player.resync();
});
subscribe('history', (info) => setHistoryState(info));

// ── BPM sync ──────────────────────────────────────────────────────────────────
const bpmInput = document.getElementById('input-bpm');
bpmInput.addEventListener('input', () => {
  const val = parseInt(bpmInput.value, 10);
  if (!isNaN(val) && val >= 40 && val <= 300) {
    projectState.bpm = val;
    setBpm(val);
  }
});

// ── Key sync ──────────────────────────────────────────────────────────────────
document.getElementById('select-key-note').addEventListener('change', (e) => {
  projectState.keyNote = e.target.value;
  refreshClipBadges();
  markExtraDirty();
  autoSave();
});
document.getElementById('select-key-scale').addEventListener('change', (e) => {
  projectState.keyScale = e.target.value;
  refreshClipBadges();
  markExtraDirty();
  autoSave();
});

// ── Master volume sync ────────────────────────────────────────────────────────
// The input events of one gesture coalesce into one undo step: every pointer press starts
// a new gesture, so does the first key after a pointer gesture; further arrow keys within
// the history's coalescing window stay one burst.
let masterGesture = 0;
let masterSource = null;
const masterInput = document.getElementById('input-master-vol');
masterInput.addEventListener('pointerdown', () => { masterGesture++; masterSource = 'pointer'; });
masterInput.addEventListener('keydown', () => {
  if (masterSource !== 'key') { masterGesture++; masterSource = 'key'; }
});
masterInput.addEventListener('input', (e) => {
  projectState.masterVolume = parseFloat(e.target.value);
  // live: the mixer follows store changes
  setMasterVolume(projectState.masterVolume, { coalesceKey: `master:${masterGesture}` });
});

// ── Song length sync ─────────────────────────────────────────────────────────
const lengthInput = document.getElementById('input-length');
lengthInput.addEventListener('change', () => {
  const val = lengthInput.value.trim();
  if (val === '' || val.toLowerCase() === 'auto') {
    projectState.targetLength = null;
    lengthInput.value = 'auto';
    return;
  }
  const parts = val.split(':');
  let seconds = 0;
  if (parts.length === 2) {
    seconds = parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
  } else {
    seconds = parseInt(parts[0], 10);
  }
  if (!isNaN(seconds) && seconds > 0) {
    projectState.targetLength = seconds;
    markExtraDirty();
  }
});

// ── Ruler mode (view pref): bars/beats or time ───────────────────────────────
const rulerBtn = document.getElementById('btn-ruler-mode');
function showRulerMode(mode) {
  rulerBtn.textContent = mode === 'time' ? 'Ruler: Time' : 'Ruler: Bars';
}
function toggleRulerMode() {
  setRulerMode(getRulerMode() === 'bars' ? 'time' : 'bars');
  showRulerMode(getRulerMode());
  autoSave();
}
setRulerMode(savedView.rulerMode);
showRulerMode(getRulerMode());
rulerBtn.addEventListener('click', toggleRulerMode);
setOnRulerModeChange((mode) => { showRulerMode(mode); autoSave(); });
setOnMarkerDblClick((marker) => promptRenameMarker(marker));
setOnTrackColorClick((track, x, y) => showTrackColorPopover(track, x, y));

// ── Snap grid (view pref, not undoable) ──────────────────────────────────────
setSnapDivision(savedView.snap);
setSnapSelect(getSnapDivision());

// ── Play / Stop / Loop ───────────────────────────────────────────────────────
document.getElementById('btn-play').addEventListener('click', () => play());
document.getElementById('btn-stop').addEventListener('click', () => stopPlayback());

const loopCheckbox = document.getElementById('chk-loop');
const metronomeBtn = document.getElementById('btn-metronome');
const countInCheckbox = document.getElementById('chk-countin');

function setLoop(on) {
  player.setLoopEnabled(on);
  loopCheckbox.checked = on;
  requestDraw(); // loop region tint follows the loop state
  if (on && !doc.loopRegion) toast('Drag across the timeline in Select mode (3) to set the loop region', 'info', 4000);
}

function setMetronome(on) {
  player.setMetronome(on);
  metronomeBtn.classList.toggle('active', on);
}

loopCheckbox.addEventListener('change', (e) => setLoop(e.target.checked));
metronomeBtn.addEventListener('click', () => setMetronome(!player.isMetronomeOn()));
countInCheckbox.addEventListener('change', (e) => player.setCountIn(e.target.checked));

setLoop(!!savedView.loop && !!saved?.loopRegion);
setMetronome(!!savedView.metronome);
player.setCountIn(!!savedView.countIn);
countInCheckbox.checked = !!savedView.countIn;

// ── Time signature ───────────────────────────────────────────────────────────
document.getElementById('select-time-sig').addEventListener('change', (e) => {
  const [num, den] = e.target.value.split('/').map(Number);
  setTimeSignature([num, den]);
});

// ── Sidebar ───────────────────────────────────────────────────────────────────
initGeneratePanel(projectState);
initRegionAI({ projectState });

document.getElementById('btn-refresh-clips').addEventListener('click', () => refreshClipLibrary());
document.getElementById('btn-clip-sort').addEventListener('click', () => cycleClipSort());
refreshClipLibrary();
initJobs();
initServerPeaks();
initAudioTools({ getProjectKey: () => projectKey(projectState.keyNote, projectState.keyScale) });

// ── Project new / save / load / export ────────────────────────────────────────
// New and Load ask first only when there are unsaved changes (showDialog, never confirm()).
async function newProject() {
  if (!(await confirmDiscard('Start a new, empty project anyway?', 'Discard and start new'))) return;
  resetProject(projectState);
  localStorage.removeItem(STORAGE_KEY);
  lastAutosave = { snapshot: null, rest: null, view: null };
  // A fresh document is safe to autosave, even if the startup restore had failed.
  autosaveReady = true;
  markClean();
  toast('New project started', 'success');
}

async function saveProject({ saveAs = false } = {}) {
  if (await saveProjectUI(projectState, { saveAs })) markClean({ saved: true });
}

async function loadProject() {
  if (!(await confirmDiscard('Load another project anyway?', 'Discard and load'))) return;
  // A project loaded successfully replaces the one a failed restore protected.
  if (await loadProjectUI(projectState)) {
    autosaveReady = true;
    markClean();
  }
}

document.getElementById('btn-new').addEventListener('click', newProject);
document.getElementById('btn-save').addEventListener('click', () => saveProject());
document.getElementById('btn-load').addEventListener('click', loadProject);
initProjectStatus({ getName: getProjectName, setName: setProjectName });
document.getElementById('btn-export').addEventListener('click', () => exportMixUI(projectState));

// ── Init Engine ──────────────────────────────────────────────────────────────
const playlistContainer = document.getElementById('playlist-container');
initEngine(playlistContainer);
resetHistory('Open');

// Empty-state card (no tracks yet); waits for the startup restore below.
initOnboarding({
  container: playlistContainer,
  isLoading: () => isApplyingProject(),
  onGenerate: () => focusGeneratePrompt(),
  onHelp: () => showHelp(),
});

// Drawing a region in Select mode sets the loop region (engine); turn looping on with it.
setOnSelect(() => {
  if (!player.isLoopEnabled()) setLoop(true);
});

// Restore the autosaved project (v2, or an older autosave migrated on the fly)
if (savedView.pixelsPerSecond) setPixelsPerSecond(savedView.pixelsPerSecond);
if (saved) {
  applyProject(saved, projectState, { label: 'Autosave' })
    .then(({ stale }) => {
      // New or Load during the restore won: they set up autosave and the save state themselves.
      if (stale) { setOnboardingReady(); return; }
      const n = doc.tracks.length;
      if (n) toast(`Restored ${n} track(s)`, 'info', 3000);
      autosaveReady = true;
      restoreSaveState({ hasContent: doc.tracks.length > 0 || doc.markers.length > 0 });
      setOnboardingReady();
    })
    .catch(err => {
      // Keep autosave off: the stored project is left untouched for the next attempt.
      console.warn('Restore failed:', err);
      toast(`Autosave restore failed: ${err.message}. Autosave paused to protect it.`, 'error', 10000);
      markClean(); // the empty document in memory has nothing to lose
      setOnboardingReady();
    });
} else {
  autosaveReady = true;
  markClean();
  setOnboardingReady();
}

initMinimap(playlistContainer);
initMeters();
initPositionDisplay({ primary: savedView.lcd, onChange: () => autoSave() });

// Follow playhead (view pref) and zoom to fit (F)
const followBtn = document.getElementById('btn-follow');
function setFollow(on) {
  setFollowPlayhead(on);
  followBtn.classList.toggle('active', on);
  followBtn.setAttribute('aria-pressed', String(on));
}
setFollow(!!savedView.follow);
followBtn.addEventListener('click', () => { setFollow(!getFollowPlayhead()); autoSave(); });
document.getElementById('btn-zoom-fit').addEventListener('click', () => zoomToFit());

// Toolbar
initToolbar({
  onModeChange: (mode) => setMode(mode),
  onZoomIn: () => zoomIn(),
  onZoomOut: () => zoomOut(),
  onUndo: () => doUndo(),
  onRedo: () => doRedo(),
  onSnapChange: (division) => { setSnapDivision(division); autoSave(); },
});
setHistoryState(historyInfo());

function doUndo() {
  const label = undo();
  if (label) toast(`Undo: ${label}`, 'info', 1500);
}

function doRedo() {
  const label = redo();
  if (label) toast(`Redo: ${label}`, 'info', 1500);
}

// ── Context menu ──────────────────────────────────────────────────────────────
let menuTrackId = null;
let menuClipId = null;
let menuClipIds = [];  // the clips the clip menu acts on (the selection when the clicked clip is in it)
let menuTime = null;   // snapped timeline time under the right-click (Split Here, Add Marker)
let menuMarkerId = null;
initMarkerSwatches(document.getElementById('ctx-marker-colors'), (color) => {
  hideContextMenu();
  if (menuMarkerId && findMarker(menuMarkerId)) setMarkerColor(menuMarkerId, color);
});
playlistContainer.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const hit = hitTest(e.clientX, e.clientY);
  menuClipId = null;
  menuClipIds = [];
  menuMarkerId = null;
  menuTime = hit.time != null ? getSnap()(hit.time, e.altKey) : null;
  refreshRegionMenu();
  if (hit.area === 'ruler') {
    if (hit.marker) {
      menuMarkerId = hit.marker.id;
      const title = document.getElementById('ctx-marker-title');
      title.textContent = hit.marker.name; // text, never HTML
      showContextMenu(e.clientX, e.clientY, 'marker');
    } else {
      showContextMenu(e.clientX, e.clientY, 'ruler');
    }
  } else if (hit.area === null) {
    // Outside the timeline (e.g. the ruler corner): no menu.
  } else if (hit.area === 'header') {
    menuTrackId = hit.track.id;
    showContextMenu(e.clientX, e.clientY, 'track');
  } else if (getSelectedClip()) {
    // The right mousedown already made the clicked clip part of the selection (engine.js).
    const clips = getSelectedClips();
    menuClipId = (hit.clip || getSelectedClip()).id;
    menuClipIds = clips.map(c => c.id);
    const n = clips.length;
    const many = (one, verb) => (n > 1 ? `${verb} ${n} Clips` : one);
    setItemText('clip-mute', clips.every(c => c.mute) ? many('Unmute Clip', 'Unmute') : many('Mute Clip', 'Mute'));
    setItemText('delete', many('Delete Clip', 'Delete'));
    setItemText('duplicate', many('Duplicate Clip', 'Duplicate'));
    setItemText('split', n > 1 ? `Split ${n} Clips Here` : 'Split Here');
    const midiClip = findClip(menuClipId);
    setItemState('show-midi', midiPathOf(midiClip)
      ? { disabled: false, title: 'Piano roll of the MIDI generated with this clip' }
      : { disabled: true, title: 'This clip has no MIDI (RC Gradio loops come with one)' });
    // Header: the full file name (timeline labels are shortened); textContent, never HTML.
    const title = document.getElementById('ctx-clip-title');
    if (title) {
      const menuClip = findClip(menuClipId);
      title.textContent = n > 1 ? `${n} clips selected` : (menuClip?.filename || '');
      title.title = menuClip?.filename || '';
    }
    showContextMenu(e.clientX, e.clientY, 'clip');
  } else {
    showContextMenu(e.clientX, e.clientY, 'timeline');
  }
});

initContextMenu(async (action) => {
  const clip = getSelectedClip();
  const ids = menuClipIds.filter(id => findClip(id));
  const menuTrack = menuTrackId ? findTrack(menuTrackId) : null;

  if (isRegionAction(action)) {
    // AI actions run a job; the clip is looked up again in case the menu outlived it.
    await runRegionAction(action, { clip: (menuClipId && findClip(menuClipId)) || clip });
    return;
  }

  const menuMarker = menuMarkerId ? findMarker(menuMarkerId) : null;

  switch (action) {
    case 'marker-add':
      if (menuTime != null) await promptAddMarker(menuTime);
      break;
    case 'marker-rename':
      if (menuMarker) await promptRenameMarker(menuMarker);
      break;
    case 'marker-delete':
      if (menuMarker) deleteMarker(menuMarker.id);
      break;
    case 'section-select':
      if (menuMarker) {
        setToolbarMode('move'); // the selection is edited in Move mode
        selectSectionClips(menuMarker.id);
      }
      break;
    case 'section-duplicate':
      if (menuMarker) duplicateSectionUI(menuMarker.id);
      break;
    case 'section-loop':
      if (menuMarker) loopSection(menuMarker.id, () => { if (!player.isLoopEnabled()) setLoop(true); });
      break;

    case 'show-midi': {
      const c = menuClipId && findClip(menuClipId);
      if (c) openMidiViewer(c, { projectBpm: doc.bpm, timeSignature: doc.timeSignature });
      break;
    }

    case 'track-rename':
      if (menuTrack) promptRenameTrack(menuTrack);
      break;
    case 'track-up':
      if (menuTrack) moveTrack(menuTrack.id, -1);
      break;
    case 'track-down':
      if (menuTrack) moveTrack(menuTrack.id, 1);
      break;
    case 'track-delete':
      if (menuTrack) confirmDeleteTrack(menuTrack);
      break;

    case 'delete':
      if (ids.length) deleteSelection();
      break;

    case 'duplicate':
      if (ids.length) duplicateSelection();
      break;

    case 'split':
      if (ids.length && menuTime != null && !splitClips(ids, menuTime).length) {
        toast('Split point is at the clip edge (try a finer Snap or hold Alt)', 'warning');
      }
      break;

    case 'clip-mute': {
      const clips = ids.map(findClip);
      if (clips.length) setClipsMute(ids, !clips.every(c => c.mute));
      break;
    }

    case 'loop2':
    case 'loop4': {
      if (!ids.length) {
        toast('Click a clip first', 'warning');
        break;
      }
      const count = action === 'loop2' ? 2 : 4;
      setClipsLoopCount(ids, count, `Loop x${count}`);
      toast(`Loop set to x${count}`, 'success', 2000);
      break;
    }

    case 'loopfill':
      if (!ids.length) {
        toast('Click a clip first', 'warning');
        break;
      }
      await loopToFill(ids.map(findClip));
      break;
  }
});

/**
 * Ask how far to loop the clips, then extend each to end exactly there (one undo entry).
 * Targets are measured from the earliest clip.
 */
async function loopToFill(clips) {
  const clip = clips.reduce((a, b) => (b.startTime < a.startTime ? b : a));
  const ids = clips.map(c => c.id);
  const bar = barDuration(doc.bpm, doc.timeSignature);
  const targets = [];
  if (projectState.targetLength && projectState.targetLength > clip.startTime) {
    targets.push({ label: `Song length (${formatTime(projectState.targetLength)})`, end: projectState.targetLength });
  }
  if (doc.loopRegion && doc.loopRegion.end > clip.startTime) {
    targets.push({ label: `Loop region end (${formatTime(doc.loopRegion.end)})`, end: doc.loopRegion.end });
  }
  const arrangementEnd = contentEnd(doc.tracks);
  if (arrangementEnd > clipEnd(clip) + 0.01) {
    targets.push({ label: `End of arrangement (${formatTime(arrangementEnd)})`, end: arrangementEnd });
  }
  for (const n of [4, 8, 16, 32]) targets.push({ label: `${n} bars`, end: clip.startTime + n * bar });
  targets.push({ label: 'Custom number of bars...', custom: true });

  const choice = await dialogSelect('Loop to fill: how long?', targets.map(t => t.label));
  const target = targets.find(t => t.label === choice);
  if (!target) return;
  let end = target.end;
  if (target.custom) {
    const answer = await dialogPrompt('Number of bars:', '16');
    const bars = parseFloat(answer);
    if (!(bars > 0)) return;
    end = clip.startTime + bars * bar;
  }
  loopClipsUntil(ids, end);
  toast(`Looped to ${formatTime(end)}`, 'success', 2000);
}

// ── Actions: keyboard shortcuts, command palette and hints (src/actions.js) ─────
function togglePlay() {
  if (getIsPlaying()) stopPlayback();
  else play();
}

function focusGeneratePrompt() {
  if (isSidebarCollapsed()) setSidebarCollapsed(false);
  const prompt = document.getElementById('gen-prompt');
  if (prompt) {
    prompt.focus();
    prompt.scrollIntoView({ block: 'nearest' });
  }
}

const hasSelection = () => getSelectedClips().length > 0 || 'Select clips first';

registerActions([
  // Transport
  { id: 'play', label: 'Play / stop', group: 'Transport', keys: ['Space'], run: togglePlay },
  { id: 'seek-start', label: 'Go to the start', group: 'Transport', keys: ['Home'], run: () => seek(0) },
  { id: 'loop', label: 'Loop on / off', group: 'Transport', keys: ['L'], run: () => setLoop(!player.isLoopEnabled()) },
  { id: 'metronome', label: 'Metronome on / off', group: 'Transport', keys: ['M'], keywords: 'click', run: () => setMetronome(!player.isMetronomeOn()) },
  {
    id: 'count-in', label: 'Count-in on / off', group: 'Transport', run: () => {
      countInCheckbox.checked = !countInCheckbox.checked;
      player.setCountIn(countInCheckbox.checked);
    },
  },
  { id: 'follow', label: 'Follow playhead on / off', group: 'View', keywords: 'scroll auto', run: () => followBtn.click() },

  // Edit
  {
    id: 'undo', label: () => `Undo${historyInfo().undoLabel ? `: ${historyInfo().undoLabel}` : ''}`, group: 'Edit',
    keys: ['Ctrl+Z'], enabled: () => !!historyInfo().undoLabel || 'Nothing to undo', run: doUndo,
  },
  {
    id: 'redo', label: () => `Redo${historyInfo().redoLabel ? `: ${historyInfo().redoLabel}` : ''}`, group: 'Edit',
    keys: ['Ctrl+Shift+Z', 'Ctrl+Y'], enabled: () => !!historyInfo().redoLabel || 'Nothing to redo', run: doRedo,
  },
  { id: 'select-all', label: 'Select all clips', group: 'Edit', keys: ['Ctrl+A'], run: () => selectAllClips() },
  {
    id: 'clear-selection', label: 'Clear the selection', group: 'Edit', keys: ['Escape'], palette: false,
    run: () => { clearAutomationSelection(); clearSelection(); },
  },
  {
    id: 'delete', label: 'Delete the selection', group: 'Edit', keys: ['Delete', 'Backspace'],
    run: () => { if (!deleteSelectedAutomationPoint()) deleteSelection(); },
  },
  { id: 'duplicate', label: 'Duplicate the selection', group: 'Edit', keys: ['D'], enabled: hasSelection, run: () => duplicateSelection() },
  { id: 'split', label: 'Split at the playhead', group: 'Edit', keys: ['S'], keywords: 'cut', run: splitAtPlayhead },
  {
    id: 'copy', label: 'Copy clips', group: 'Edit', keys: ['Ctrl+C'], preventDefault: false, enabled: hasSelection, run: () => {
      const n = copySelection();
      if (n) toast(`Copied ${n} clip${n === 1 ? '' : 's'}`, 'info', 1500);
    },
  },
  {
    id: 'cut', label: 'Cut clips', group: 'Edit', keys: ['Ctrl+X'], enabled: hasSelection, run: () => {
      const n = cutSelection();
      if (n) toast(`Cut ${n} clip${n === 1 ? '' : 's'}`, 'info', 1500);
    },
  },
  {
    id: 'paste', label: 'Paste clips at the playhead', group: 'Edit', keys: ['Ctrl+V'],
    enabled: () => hasClipboard() || 'Copy clips first', run: () => {
      if (!hasClipboard()) toast('Nothing to paste: select clips and press Ctrl+C first', 'info', 2500);
      else pasteClipboard(player.getPlayhead());
    },
  },
  {
    id: 'add-marker', label: 'Add marker at the playhead', group: 'Edit', keywords: 'section intro verse chorus',
    run: () => promptAddMarker(getSnap()(player.getPlayhead())),
  },

  // Modes and view
  { id: 'mode-cursor', label: 'Cursor mode', group: 'Modes', keys: ['1'], run: () => setToolbarMode('cursor') },
  { id: 'mode-move', label: 'Move mode', group: 'Modes', keys: ['2'], run: () => setToolbarMode('move') },
  { id: 'mode-select', label: 'Select mode (loop region)', group: 'Modes', keys: ['3'], run: () => setToolbarMode('select') },
  { id: 'zoom-in', label: 'Zoom in', group: 'View', keys: ['+', '='], run: () => zoomIn() },
  { id: 'zoom-out', label: 'Zoom out', group: 'View', keys: ['-'], run: () => zoomOut() },
  { id: 'zoom-fit', label: 'Zoom to fit', group: 'View', keys: ['F'], keywords: 'whole song overview', run: () => zoomToFit() },
  { id: 'ruler-mode', label: 'Ruler: bars / time', group: 'View', keywords: 'beats seconds', run: toggleRulerMode },
  // Ctrl+B itself is handled by features/library/sidebar-layout.js; listed here for the palette and hints.
  { id: 'sidebar', label: 'Show / hide the sidebar', group: 'View', keys: ['Ctrl+B'], dispatch: false, run: toggleSidebar },
  { id: 'help', label: 'Keyboard shortcuts and help', group: 'Help', keys: ['H'], run: () => showHelp() },
  { id: 'palette', label: 'Command palette', group: 'Help', keys: ['Ctrl+K'], palette: false, run: () => openPalette() },

  // Project
  { id: 'save', label: 'Save project', group: 'Project', keys: ['Ctrl+S'], run: () => saveProject() },
  { id: 'save-as', label: 'Save project as...', group: 'Project', run: () => saveProject({ saveAs: true }) },
  { id: 'load', label: 'Load project...', group: 'Project', keywords: 'open', run: loadProject },
  { id: 'new', label: 'New project', group: 'Project', run: newProject },
  { id: 'rename-project', label: 'Rename project...', group: 'Project', run: () => document.getElementById('project-name')?.click() },
  { id: 'export', label: 'Export mix...', group: 'Project', keywords: 'render bounce wav mp3 lufs', run: () => exportMixUI(projectState) },

  // Generate
  { id: 'gen-focus', label: 'Write a Generate prompt', group: 'Generate', keywords: 'prompt ai', run: focusGeneratePrompt },
  {
    id: 'generate', label: 'Generate', group: 'Generate', keywords: 'ai create loop',
    enabled: () => !document.getElementById('btn-generate')?.disabled || 'A generation is already running',
    run: () => document.getElementById('btn-generate')?.click(),
  },
]);

// Menu items that mirror an action show its shortcut (Split Here ~ S, Delete ~ Del, ...).
setShortcutResolver((menuAction) => shortcutHint(menuAction));
// Toolbar tooltips name the same shortcuts.
for (const [el, id] of [
  ['btn-mode-cursor', 'mode-cursor'], ['btn-mode-move', 'mode-move'], ['btn-mode-select', 'mode-select'],
  ['btn-zoom-in', 'zoom-in'], ['btn-zoom-out', 'zoom-out'], ['btn-zoom-fit', 'zoom-fit'], ['btn-metronome', 'metronome'],
  ['btn-save', 'save'], ['btn-play', 'play'],
]) {
  const node = document.getElementById(el);
  const action = getAction(id);
  if (node && action) node.title = `${actionLabel(action)} (${shortcutHint(id)})`;
}

document.addEventListener('keydown', (e) => {
  // While typing only a whitelist works (Ctrl+S, Ctrl+K; undo/redo only from a select,
  // text fields keep their own undo). Checkboxes, sliders and buttons keep every shortcut.
  if (!shortcutAllowedIn(textEntryKind(e.target), eventToKey(e))) return;
  if (document.querySelector('.dialog-overlay')) return;
  if (isTrackColorPopoverOpen() || isContextMenuOpen()) return; // they handle their own keys
  const action = actionForEvent(e);
  if (!action) return;
  if (action.preventDefault) e.preventDefault();
  action.run(); // keys run even when "disabled" in the palette: the action explains itself
});

/** Split the selected clip(s) under the playhead (one undo step). */
function splitAtPlayhead() {
  const sel = getSelectedClips();
  if (!sel.length) {
    toast('Select a clip, place the playhead over it, then press S', 'info', 3000);
    return;
  }
  if (!splitClips(sel.map(c => c.id), player.getPlayhead()).length) {
    toast('The playhead is not over a selected clip', 'info', 2500);
  }
}

/** <kbd> tags for an action's shortcuts, straight from the registry (src/actions.js). */
function keysOf(id) {
  const a = getAction(id);
  return a ? a.keys.map(k => `<kbd>${formatKey(k)}</kbd>`).join(' / ') : '';
}

function showHelp() {
  dialogInfo('Composer — Help', `
    <h4>Modes</h4>
    <table>
      <tr><td>${keysOf('mode-cursor')}</td><td>Cursor mode — click timeline to seek</td></tr>
      <tr><td>${keysOf('mode-move')}</td><td>Move mode — drag clips (the whole selection) and between tracks, trim and loop edges, fades; drag on empty timeline to select clips</td></tr>
      <tr><td>${keysOf('mode-select')}</td><td>Select mode — drag to set the loop region</td></tr>
    </table>

    <h4>Playback</h4>
    <table>
      <tr><td>${keysOf('play')}</td><td>Play / Stop</td></tr>
      <tr><td>${keysOf('seek-start')}</td><td>Seek to start</td></tr>
      <tr><td>Click ruler</td><td>Seek to position</td></tr>
      <tr><td>${keysOf('loop')}</td><td>Loop on/off (loops the region drawn in Select mode)</td></tr>
      <tr><td>${keysOf('metronome')}</td><td>Metronome on/off (Count-in adds one bar of clicks first)</td></tr>
      <tr><td>Drag loop edges</td><td>Adjust the loop region on the ruler; double-click the band to clear it</td></tr>
      <tr><td>Position readout</td><td>Bar.beat.tick and mm:ss.mmm of the playhead; click to swap which one is large</td></tr>
    </table>
    <p>Playback stops by itself at the end of the arrangement unless looping.</p>

    <h4>Editing</h4>
    <table>
      <tr><td>${keysOf('undo')}</td><td>Undo</td></tr>
      <tr><td>${keysOf('redo')}</td><td>Redo</td></tr>
      <tr><td>Click / <kbd>Shift</kbd> or <kbd>Ctrl</kbd>+click</td><td>Select a clip / add or remove it from the selection</td></tr>
      <tr><td>${keysOf('select-all')} / ${keysOf('clear-selection')}</td><td>Select all clips / clear the selection</td></tr>
      <tr><td>${keysOf('split')}</td><td>Split the selected clip(s) at the playhead</td></tr>
      <tr><td>${keysOf('duplicate')}</td><td>Duplicate the selection (placed right after it)</td></tr>
      <tr><td>${keysOf('delete')}</td><td>Delete the selection</td></tr>
      <tr><td>${keysOf('copy')} / ${keysOf('cut')} / ${keysOf('paste')}</td><td>Copy / cut / paste clips; paste goes to the playhead, on the same tracks or on the track whose header you clicked</td></tr>
      <tr><td><kbd>Alt</kbd>+drag</td><td>Move, trim or loop without snapping</td></tr>
      <tr><td>Drag left edge</td><td>Trim the clip start (the audio stays in place)</td></tr>
      <tr><td>Drag right edge</td><td>Loop / shorten the clip</td></tr>
      <tr><td>Drag top corners</td><td>Fade in / fade out (double-click a handle to remove the fade)</td></tr>
      <tr><td>Right-click clip</td><td>Context menu: Split Here, Duplicate, Mute, Loop ▸, AI ▸, Show MIDI, Tempo &amp; Key ▸ (Analyze, Set Key, Match Tempo, Transpose), Delete; acts on the whole selection. Arrow keys, Enter and Esc work in it</td></tr>
    </table>

    <h4>Markers and sections</h4>
    <table>
      <tr><td>Right-click ruler</td><td>Add Marker (Intro, Verse, Chorus, ... presets)</td></tr>
      <tr><td>Drag a marker</td><td>Move it (snapped; <kbd>Alt</kbd>: free). A click seeks to it</td></tr>
      <tr><td>Double-click a marker</td><td>Rename it</td></tr>
      <tr><td>Right-click a marker</td><td>Colour, Select Section Clips, Duplicate Section (everything after it moves right), Loop Section, Delete</td></tr>
    </table>
    <p>A section runs from its marker to the next one (the last one to the end of the song).</p>

    <h4>Zoom & Navigation</h4>
    <table>
      <tr><td>${keysOf('zoom-in')} / ${keysOf('zoom-out')}</td><td>Zoom in / out</td></tr>
      <tr><td>${keysOf('zoom-fit')}</td><td>Zoom to fit the whole arrangement</td></tr>
      <tr><td><kbd>Ctrl</kbd>+scroll</td><td>Zoom in / out</td></tr>
      <tr><td>Scroll</td><td>Scroll tracks up/down</td></tr>
      <tr><td><kbd>Shift</kbd>+scroll</td><td>Scroll the timeline left/right</td></tr>
      <tr><td>Follow (toolbar)</td><td>Scroll the timeline with the playhead while playing</td></tr>
      <tr><td>Ruler (toolbar or ruler corner)</td><td>Bars and beats, or minutes and seconds</td></tr>
      <tr><td>${keysOf('sidebar')}</td><td>Show / hide the sidebar (drag its edge to resize, double-click to reset)</td></tr>
    </table>

    <h4>Track Controls</h4>
    <table>
      <tr><td>M / S buttons</td><td>Mute (amber) / solo (green) the track</td></tr>
      <tr><td>Auto button</td><td>Show / hide the volume automation lane (a dot means it has points)</td></tr>
      <tr><td>Pan knob</td><td>Drag up (right) or down (left); double-click centres</td></tr>
      <tr><td>Volume bar</td><td>Click or drag; the readout is in dB (double-click: 0 dB)</td></tr>
      <tr><td>Colour strip</td><td>Pick a track colour</td></tr>
      <tr><td>Bottom edge</td><td>Drag to resize the track; double-click resets the height</td></tr>
      <tr><td>&times; on header</td><td>Delete track (asks first, undoable)</td></tr>
      <tr><td>Double-click / right-click header</td><td>Rename / rename, reorder or delete track</td></tr>
      <tr><td>Meters</td><td>Peak level per track and for the master (the red light latches on clipping, click it to reset), plus approximate loudness</td></tr>
      <tr><td>Master slider</td><td>Master volume; all mixer changes apply live during playback</td></tr>
    </table>

    <h4>Project</h4>
    <table>
      <tr><td>${keysOf('save')}</td><td>Save project (asks for a name once; click the name in the header to rename)</td></tr>
      <tr><td>${keysOf('palette')}</td><td>Command palette: search and run any command</td></tr>
      <tr><td>Export</td><td>One dialog: WAV / MP3, loudness target, whole song / loop region / a section, file name</td></tr>
      <tr><td>${keysOf('help')}</td><td>This help dialog</td></tr>
    </table>

    <h4>Tips</h4>
    <p>Drag clips from the Clip Library onto existing tracks or below all tracks to create a new one.</p>
    <p>In Move mode, drag the right edge of a clip to extend it — audio loops to fill. The left edge trims the start, even on looped clips.</p>
    <p>Every clip gets a tiny automatic fade (5 ms) at its edges so cuts don't click, except where the halves of a split clip meet (a split is seamless, even inside a fade); export renders the same fades.</p>
    <p>Snap (toolbar) aligns moves, trims, splits, loop edges, markers and pastes to bars or note values (1/2 to 1/16), or Off. Hold <kbd>Alt</kbd> while dragging to place freely.</p>
    <p>The dot next to the project name means there are changes since the last Save, Load or New. Every edit can be undone (up to 200 steps). State auto-saves every 3 seconds and restores on page reload.</p>
  `);
}

// Read-only debug hook for e2e tests and the console (dev builds only).
if (import.meta.env.DEV) {
  window.__musica = {
    getState: () => JSON.parse(JSON.stringify(buildProject(projectState))),
    getHistory: () => historyInfo(),
    isDirty: () => isDirty(),
    getMeters: () => meterState(),
    // Envelope scheduling fallbacks (browser refused a gain curve); should stay 0.
    getEnvelopeStats: () => ({ ...envelopeStats }),
    // What the track headers show (canvas text): pan and volume readouts.
    getHeaderReadouts: () => doc.tracks.map(t => ({ pan: panLabel(t.pan), volume: formatDb(t.volume) })),
    getTransport: () => ({
      playing: player.isPlaying(),
      playhead: player.getPlayhead(),
      loop: player.isLoopEnabled(),
      metronome: player.isMetronomeOn(),
    }),
  };
}
