import './style.css';
import './chrome.css';
import { refreshClipLibrary, initGeneratePanel, cycleClipSort, getGenOpts } from './sidebar.js';
import { initToolbar, setMode as setToolbarMode, setHistoryState, setSnapSelect } from './toolbar.js';
import {
  saveProjectUI, loadProjectUI, deleteProjectUI, exportMixUI, buildProject, applyProject, resetProject,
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
import { eventToKey, textEntryKind, shortcutAllowedIn } from './model/keys.js';
import { openPalette } from './features/palette.js';
import { toggleSidebar, isSidebarCollapsed, setSidebarCollapsed } from './features/library/sidebar-layout.js';
import { setClipInserter } from './features/library/drag.js';
import { initImport, pickAndImport } from './features/import.js';
import { initMinimap } from './minimap.js';
import { initJobs } from './features/jobs.js';
import {
  initRegionAI, refreshRegionMenu, refreshRegionClipMenu, isRegionAction, runRegionAction, regionActionCommands,
} from './features/region-ai.js';
import { initAudioTools, refreshClipBadges, audioToolCommands } from './features/audio-tools.js';
import { initClipGain, clipGainCommands } from './features/clip-gain.js';
import { initBounce, bounceCommands, bounceTrack } from './features/bounce.js';
import { initReference, referenceCommands, toggleReference, referenceMenuLabel } from './features/reference.js';
import { initTakeLanes, takeLaneCommands, toggleTakeLanes, takeLanesMenuState, refreshTakeMenu } from './features/take-lanes.js';
import { initGenerateRegion, generateRegionCommands } from './features/generate-region.js';
import { openTrackEffects } from './features/track-effects.js';
import { initSections, sectionCommands, setSectionMenuMarker } from './features/sections.js';
import { initMidiTracks, midiTrackCommands, refreshMidiClipMenu } from './features/midi-tracks.js';
import { initRecording, recordingCommands } from './features/recording.js';
import { cleanupCommands } from './features/cleanup.js';
import { initServerPeaks } from './features/peaks.js';
import { showTrackColorPopover, isTrackColorPopoverOpen } from './features/track-color.js';
import { initMeters, meterState } from './features/meters.js';
import { initPositionDisplay, getPositionPrimary } from './features/position.js';
import { openMidiViewer, midiPathOf } from './features/midi-viewer.js';
import { initOnboarding, setOnboardingReady } from './features/onboarding.js';
import {
  promptAddMarker, promptRenameMarker, selectSectionClips, duplicateSectionUI, loopSection, initMarkerSwatches,
} from './features/markers.js';
import { toast, dialogSelect, dialogPrompt } from './toast.js';
import { showHelp } from './features/help.js';
import { checkServerVersion } from './features/version.js';
import { initErrorReporting } from './features/diagnostics.js';
import { createAutosave, readJson, STORAGE_KEY, VIEW_KEY } from './features/autosave.js';
import { barDuration, formatTime } from './model/timebase.js';
import { projectKey } from './model/musickey.js';
import { panLabel } from './model/mix.js';
import { formatDb } from './model/trackheader.js';
import { clipEnd, contentEnd } from './model/loop.js';
import {
  initEngine,
  insertClipAtPlayhead,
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
  timelineFocused, walk, nudge, moveTrack as moveClipsTrack, trim, fade, seekToClip,
} from './engine.js';
import {
  doc, subscribe, isRestoring, undo, redo, historyInfo, resetHistory, currentSnapshotJson,
  setBpm, setMasterVolume, moveTrack, findTrack, findClip,
  setTimeSignature, splitClips, setClipsMute, setClipsLoopCount, loopClipsUntil,
  findMarker, deleteMarker, setMarkerColor,
} from './store.js';
import * as player from './audio/player.js';
import { envelopeStats } from './audio/envelope.js';

// Page errors -> server log + toast (Help > Copy diagnostics); first, to catch init errors.
initErrorReporting();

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

// Autosave (features/autosave.js): off until the startup restore finishes.
const autosave = createAutosave({
  canSave: () => !isRestoring() && !isApplyingProject(),
  documentKey: () => currentSnapshotJson(),
  projectKey: () => JSON.stringify([projectState, getProjectName(), getGenOpts()]),
  buildProject: () => buildProject(projectState),
  viewPrefs: () => viewPrefs(),
});
const autoSave = (opts) => autosave.save(opts);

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

autosave.start();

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
checkServerVersion();
initJobs();
initServerPeaks();
initAudioTools({ getProjectKey: () => projectKey(projectState.keyNote, projectState.keyScale) });
initClipGain();
initBounce();
initReference();
initTakeLanes();
initGenerateRegion();
initSections();
initMidiTracks();
initRecording();

// ── Project new / save / load / export ────────────────────────────────────────
// New and Load ask first only when there are unsaved changes (showDialog, never confirm()).
async function newProject() {
  if (!(await confirmDiscard('Start a new, empty project anyway?', 'Discard and start new', { onSave: () => saveProject() }))) return;
  resetProject(projectState);
  autosave.clearStoredProject();
  // A fresh document is safe to autosave, even if the startup restore had failed.
  autosave.setReady(true);
  markClean();
  toast('New project started', 'success');
}

async function saveProject({ saveAs = false } = {}) {
  const saved = await saveProjectUI(projectState, { saveAs });
  if (saved) markClean({ saved: true });
  return saved;
}

async function loadProject() {
  if (!(await confirmDiscard('Load another project anyway?', 'Discard and load', { onSave: () => saveProject() }))) return;
  // A project loaded successfully replaces the one a failed restore protected.
  if (await loadProjectUI(projectState)) {
    autosave.setReady(true);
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
// Library and Generate result rows: double-click / Shift+Enter inserts at the playhead.
setClipInserter(insertClipAtPlayhead);
// Audio files dropped from the operating system are imported (features/import.js).
initImport();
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
      autosave.setReady(true);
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
  autosave.setReady(true);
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
      setSectionMenuMarker(hit.marker.id);
      const title = document.getElementById('ctx-marker-title');
      title.textContent = hit.marker.name; // text, never HTML
      showContextMenu(e.clientX, e.clientY, 'marker');
    } else {
      showContextMenu(e.clientX, e.clientY, 'ruler');
    }
  } else if (hit.area === null) {
    // Outside the timeline (e.g. the ruler corner): no menu.
  } else if (hit.area === 'take') {
    // A take lane: the take menu acts on the take clip the right mousedown picked.
    if (hit.clip) {
      refreshTakeMenu();
      showContextMenu(e.clientX, e.clientY, 'take');
    }
  } else if (hit.area === 'header') {
    menuTrackId = hit.track.id;
    setItemText('track-reference', referenceMenuLabel(hit.track));
    const lanes = takeLanesMenuState(hit.track);
    setItemText('track-takes', lanes.text);
    setItemState('track-takes', { disabled: lanes.disabled, title: lanes.title });
    showContextMenu(e.clientX, e.clientY, 'track');
  } else if (getSelectedClip()) {
    // The right mousedown already made the clicked clip part of the selection (engine.js).
    const clips = getSelectedClips();
    menuClipId = (hit.clip || getSelectedClip()).id;
    menuClipIds = clips.map(c => c.id);
    refreshRegionClipMenu(findClip(menuClipId));
    refreshMidiClipMenu(findClip(menuClipId));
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
    case 'track-bounce':
      if (menuTrack) bounceTrack(menuTrack.id);
      break;
    case 'track-reference':
      if (menuTrack) toggleReference(menuTrack.id);
      break;
    case 'track-takes':
      if (menuTrack) toggleTakeLanes(menuTrack.id);
      break;
    case 'track-effects':
      if (menuTrack) openTrackEffects(menuTrack.id);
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
  { id: 'delete-project', label: 'Delete a saved project...', group: 'Project', keywords: 'remove', run: () => deleteProjectUI() },
  { id: 'new', label: 'New project', group: 'Project', run: newProject },
  { id: 'rename-project', label: 'Rename project...', group: 'Project', run: () => document.getElementById('project-name')?.click() },
  { id: 'export', label: 'Export mix...', group: 'Project', keywords: 'render bounce wav mp3 lufs stems', run: () => exportMixUI(projectState) },
  { id: 'import-audio', label: 'Import audio files...', group: 'Project', keywords: 'upload own recording sample wav mp3 flac', run: pickAndImport },

  // Generate
  { id: 'gen-focus', label: 'Write a Generate prompt', group: 'Generate', keywords: 'prompt ai', run: focusGeneratePrompt },
  {
    id: 'generate', label: 'Generate', group: 'Generate', keys: ['Ctrl+Enter'], keywords: 'ai create loop',
    enabled: () => !document.getElementById('btn-generate')?.disabled || 'A generation is already running',
    run: () => document.getElementById('btn-generate')?.click(),
  },

  // Tempo & key, stems and the AI menu actions (palette entries for the clip-menu items)
  ...audioToolCommands(),
  ...clipGainCommands(),
  ...bounceCommands(),
  ...referenceCommands(),
  ...takeLaneCommands(),
  ...generateRegionCommands(),
  ...sectionCommands(),
  ...midiTrackCommands(),
  ...recordingCommands(),
  ...regionActionCommands(() => getSelectedClip()),
  ...cleanupCommands(),
  ...timelineKeyCommands(),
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
  if (action.scope === 'timeline' && !timelineFocused()) return; // e.g. arrows in a list keep their meaning
  if (action.preventDefault) e.preventDefault();
  action.run(); // keys run even when "disabled" in the palette: the action explains itself
});

/** Keyboard-only timeline (engine/keyboard.js): these keys work while the timeline has focus. */
function timelineKeyCommands() {
  const group = 'Timeline (keyboard)';
  const k = (id, keys, label, run) => ({ id, keys, label, run, group, scope: 'timeline', palette: false });
  return [
    k('tl-prev', ['ArrowLeft'], 'Select the previous clip on the track', () => walk('left')),
    k('tl-next', ['ArrowRight'], 'Select the next clip on the track', () => walk('right')),
    k('tl-up', ['ArrowUp'], 'Select a clip on the track above', () => walk('up')),
    k('tl-down', ['ArrowDown'], 'Select a clip on the track below', () => walk('down')),
    k('tl-nudge-left', ['Alt+ArrowLeft'], 'Move the selected clips one grid step earlier', () => nudge(-1)),
    k('tl-nudge-right', ['Alt+ArrowRight'], 'Move the selected clips one grid step later', () => nudge(1)),
    k('tl-track-up', ['Alt+ArrowUp'], 'Move the selected clips to the track above', () => moveClipsTrack(-1)),
    k('tl-track-down', ['Alt+ArrowDown'], 'Move the selected clips to the track below', () => moveClipsTrack(1)),
    k('tl-end-shorter', ['Shift+ArrowLeft'], 'Trim the clip end one grid step earlier', () => trim('end', -1)),
    k('tl-end-longer', ['Shift+ArrowRight'], 'Extend the clip end one grid step (loops on)', () => trim('end', 1)),
    k('tl-start-earlier', ['Ctrl+Shift+ArrowLeft'], 'Extend the clip start one grid step earlier', () => trim('start', -1)),
    k('tl-start-later', ['Ctrl+Shift+ArrowRight'], 'Trim the clip start one grid step later', () => trim('start', 1)),
    k('tl-fade-in-more', ['I'], 'Lengthen the fade in by 50 ms', () => fade('in', 1)),
    k('tl-fade-in-less', ['Alt+I'], 'Shorten the fade in by 50 ms', () => fade('in', -1)),
    k('tl-fade-out-more', ['O'], 'Lengthen the fade out by 50 ms', () => fade('out', 1)),
    k('tl-fade-out-less', ['Alt+O'], 'Shorten the fade out by 50 ms', () => fade('out', -1)),
    k('tl-seek-clip', ['Enter'], 'Put the playhead at the selected clip', () => seekToClip()),
  ];
}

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
      ab: player.getReferenceMode(),
    }),
  };
}
