/**
 * Timeline AI actions (context menu): Regenerate region, Extend clip, Add part over
 * region, Extract instrument, Full song draft. Each runs a generation job on the first
 * available generator with the capability (ACE-Step today) and places the result with
 * one undoable store action. Menu items are greyed out with the reason when no
 * generator can do them. Placement math lives in model/regionai.js.
 */
import { startGeneration, fetchGeneratorSong } from '../api.js';
import { trackJob } from './jobs.js';
import { toast, dialogPrompt, dialogSelect, showDialog } from '../toast.js';
import { doc, trackOfClip, placeGeneratedClip, documentGeneration } from '../store.js';
import { setItemState } from '../context-menu.js';
import { getPlayhead } from '../audio/player.js';
import {
  ACTIONS, actionStates, regionInClip, repaintPlan, extendPlan, addPartPlan, extractPlan, retakePlan, coverPlan,
  editTargets, editPartPlan, projectParams,
} from '../model/regionai.js';
import { getGenerators, refreshGenerators, onGeneratorsChange, recordJob, recordResult, updateJob } from './generate/state.js';
import { jobLabel } from '../model/genform.js';

let projectState = null;
let states = actionStates([]);
let menuClip = null; // the clip the open clip menu is for (Rewrite From Playhead depends on it)

const LABELS = {
  'ai-repaint': 'AI: Regenerate region',
  'ai-extend': 'AI: Extend clip',
  'ai-add-part': 'AI: Add part',
  'ai-extract': 'AI: Extract instrument',
  'ai-song': 'AI: Full song draft',
  'ai-retake': 'AI: Rewrite from playhead',
  'ai-edit-part': 'AI: Edit part of song',
  'ai-cover': 'AI: Cover',
};

function updateMenu() {
  states = actionStates(getGenerators());
  for (const action of Object.keys(ACTIONS)) {
    setItemState(action, { disabled: !states[action].enabled, title: states[action].title });
  }
  applyClipState();
}

function applyClipState() {
  if (!menuClip) return;
  const retake = states['ai-retake'];
  if (retake?.enabled) {
    const plan = retakePlan(menuClip, getPlayhead());
    setItemState('ai-retake', plan.error
      ? { disabled: true, title: plan.error }
      : { disabled: false, title: `Keeps the song up to ${plan.keep.toFixed(1)} s and writes the rest again (${retake.generator.name})` });
  }
  const editPart = states['ai-edit-part'];
  if (editPart?.enabled) {
    const reason = editUnavailable(editPart.generator) || editTargets(menuClip, doc.loopRegion, getPlayhead()).error;
    setItemState('ai-edit-part', reason
      ? { disabled: true, title: reason }
      : { disabled: false, title: `Write the drawn region again, cut it out, or insert music at the playhead; the rest stays as it is (${editPart.generator.name})` });
  }
  const cover = states['ai-cover'];
  if (cover?.enabled) {
    const plan = coverPlan(menuClip, { coverAny: Boolean(cover.generator.features?.coverAny) });
    setItemState('ai-cover', plan.error
      ? { disabled: true, title: plan.error }
      : { disabled: false, title: plan.transcribe
        ? `Same melody and chords in another style; SheetSage2 writes the score first (${cover.generator.name})`
        : `Same melody and chords in another style (${cover.generator.name})` });
  }
}

/** Why this generator can't edit a part of a song now ('' when it can). */
function editUnavailable(generator) {
  return generator?.features?.editPart ? '' : 'Editing a part of a song needs ACE Music 0.4.1 or later (README: ACE Music)';
}

export function initRegionAI(opts) {
  projectState = opts.projectState;
  onGeneratorsChange(updateMenu);
  updateMenu();
}

/**
 * The clip menu opened on `clip`: Rewrite From Playhead also needs a Flash song and the
 * playhead inside it, so its state (and the reason) depends on the clip.
 */
export function refreshRegionClipMenu(clip) {
  menuClip = clip || null;
  applyClipState();
}

/** Call before showing the context menu: menu reflects the latest availability. */
export function refreshRegionMenu() {
  menuClip = null;
  updateMenu();
  refreshGenerators();
}

/** Commands for the action registry: the AI menu actions, run on the selected clip. */
export function regionActionCommands(getClip) {
  const needsClip = () => !!getClip() || 'Select a clip first';
  const run = (action) => () => runRegionAction(action, { clip: getClip() });
  return [
    { id: 'ai-repaint', label: 'AI: Regenerate the region of the selected clip', group: 'AI', enabled: needsClip, keywords: 'repaint redo', run: run('ai-repaint') },
    { id: 'ai-extend', label: 'AI: Extend the selected clip', group: 'AI', enabled: needsClip, keywords: 'continue outpaint', run: run('ai-extend') },
    { id: 'ai-add-part', label: 'AI: Add a part (over the region)', group: 'AI', keywords: 'lego layer instrument', run: run('ai-add-part') },
    { id: 'ai-retake', label: 'AI: Rewrite the selected song from the playhead', group: 'AI', enabled: needsClip, keywords: 'retake redo ace music flash', run: run('ai-retake') },
    { id: 'ai-edit-part', label: 'AI: Edit part of the selected song (rewrite, insert, cut out)...', group: 'AI', enabled: needsClip, keywords: 'replace section lyrics line region ace music flash', run: run('ai-edit-part') },
    { id: 'ai-cover', label: 'AI: Cover the selected clip in another style...', group: 'AI', enabled: needsClip, keywords: 'restyle arrangement ace music flash sheetsage2 transcribe', run: run('ai-cover') },
    { id: 'ai-extract', label: 'AI: Extract an instrument from the selected clip', group: 'AI', enabled: needsClip, keywords: 'stem isolate', run: run('ai-extract') },
    { id: 'ai-song', label: 'AI: Full song draft...', group: 'AI', keywords: 'ace step lyrics vocals', run: () => runRegionAction('ai-song') },
  ];
}

export function isRegionAction(action) {
  return action in ACTIONS;
}

function project() {
  return {
    bpm: doc.bpm,
    keyNote: projectState?.keyNote,
    keyScale: projectState?.keyScale,
    timeSignature: doc.timeSignature,
  };
}

function trackNames(generator) {
  return generator?.params_schema?.properties?.track?.enum
    || ['drums', 'bass', 'guitar', 'keyboard', 'synth', 'strings', 'brass', 'woodwinds', 'percussion', 'vocals',
      'backing_vocals', 'fx'];
}

async function run(action, mode, params, label, place, docGeneration) {
  // The dialogs took time: the generator may have stopped meanwhile.
  await refreshGenerators({ fresh: true });
  updateMenu();
  const generator = states[action]?.generator;
  if (!generator) {
    toast(`${LABELS[action]}: ${states[action]?.title || 'no generator available'}`, 'warning', 6000);
    return;
  }
  if (docGeneration !== documentGeneration()) {
    toast(`${LABELS[action]}: the project changed, nothing was generated`, 'warning', 5000);
    return;
  }
  const body = { generator: generator.id, mode, params: { ...projectParams(project()), ...params } };
  let job;
  try {
    job = await startGeneration(body);
  } catch (err) {
    toast(`${LABELS[action]}: ${err.message}`, 'error', 8000);
    refreshGenerators({ fresh: true });
    return;
  }
  const jobName = jobLabel(generator, mode, params.prompt || params.track || '');
  recordJob({ id: job.id, generator: generator.id, mode, label: jobName, prompt: params.prompt || '', state: job.state });
  toast(`${LABELS[action]} started (progress in the jobs panel)`, 'info', 2500);
  let result;
  try {
    result = await trackJob(job, { label: jobName });
  } catch (err) {
    updateJob(job.id, { state: err.cancelled ? 'cancelled' : 'error', message: err.message });
    return; // the jobs widget already showed the error
  }
  recordResult(job.id, result);
  const item = result.items?.[0];
  if (!item) {
    toast(`${LABELS[action]}: the generator returned no audio`, 'error');
    return;
  }
  try {
    const { track } = await placeGeneratedClip({
      ...place(item), filename: item.filename, meta: item.meta || {}, label, expectGeneration: docGeneration,
    });
    toast(`${label}: placed on ${track.name}`, 'success', 3000);
  } catch (err) {
    if (err.stale) {
      toast(`${label}: ${err.message.toLowerCase()}, so the result was not placed. `
        + `It is in the clip library: ${item.filename}`, 'warning', 10000);
    } else {
      toast(`${label}: couldn't load ${item.filename}: ${err.message}`, 'error', 8000);
    }
  }
}

async function askPrompt(title, fallback = '') {
  const text = await dialogPrompt(title, fallback);
  return text === null ? null : text.trim();
}

/**
 * Run a timeline AI action.
 * @param {string} action  'ai-repaint' | 'ai-extend' | 'ai-add-part' | 'ai-extract' | 'ai-song'
 * @param {{clip?: object}} ctx  the clip the menu was opened on, if any
 */
export async function runRegionAction(action, { clip = null } = {}) {
  updateMenu();
  const state = states[action];
  if (!state?.enabled) {
    toast(state?.title || 'Not available', 'warning', 6000);
    return;
  }
  const track = clip ? trackOfClip(clip.id) : null;
  const docGeneration = documentGeneration();
  if (clip?.missing) {
    toast('This clip\'s audio is missing', 'warning');
    return;
  }

  switch (action) {
    case 'ai-repaint': {
      const region = regionInClip(clip, doc.loopRegion);
      if (!region) {
        toast('Draw a region over the clip first (Select mode, key 3)', 'warning', 5000);
        return;
      }
      const prompt = await askPrompt('Describe the regenerated section:', clip.meta?.prompt || '');
      if (prompt === null) return;
      const plan = repaintPlan(clip, region);
      const trackName = `${track?.name || 'Track'} (regen)`.slice(0, 32);
      await run(action, 'repaint', { prompt, ...plan.params }, 'AI: Regenerate region', () => ({
        newTrackName: trackName, muteClipId: clip.id, ...plan.place,
      }), docGeneration);
      return;
    }
    case 'ai-extend': {
      const choice = await dialogSelect('Extend the clip by:', ['2 bars', '4 bars', '8 bars', '16 bars']);
      const bars = parseInt(choice, 10);
      if (!bars) return;
      const prompt = await askPrompt('Describe how it continues:', clip.meta?.prompt || '');
      if (prompt === null) return;
      const plan = extendPlan(clip, bars, doc.bpm, doc.timeSignature);
      await run(action, 'extend', { prompt, ...plan.params }, 'AI: Extend clip', () => ({
        trackId: track?.id, ...plan.place,
      }), docGeneration);
      return;
    }
    case 'ai-add-part': {
      const region = doc.loopRegion
        || (clip ? { start: clip.startTime, end: clip.startTime + clip.duration * (clip.loopCount || 1) } : null);
      if (!region || region.end - region.start < 1) {
        toast('Draw a region first (Select mode, key 3): the part is generated over it', 'warning', 5000);
        return;
      }
      const part = await dialogSelect('Which part to add?', trackNames(state.generator));
      if (!part) return;
      const prompt = await askPrompt(`Describe the ${part} (style, feel):`, '');
      if (prompt === null) return;
      const plan = addPartPlan(doc, region);
      await run(action, 'add_part', { prompt: prompt || part, track: part, ...plan.params }, `AI: Add ${part}`,
        () => ({ newTrackName: `AI ${part}`, ...plan.place }), docGeneration);
      return;
    }
    case 'ai-extract': {
      const part = await dialogSelect('Which instrument to extract?', trackNames(state.generator));
      if (!part) return;
      const plan = extractPlan(clip);
      await run(action, 'extract_stem', { track: part, ...plan.params }, `AI: Extract ${part}`, () => ({
        newTrackName: `${track?.name || 'Clip'} – ${part}`.slice(0, 32), ...plan.place,
      }), docGeneration);
      return;
    }
    case 'ai-retake': {
      const plan = retakePlan(clip, getPlayhead());
      if (plan.error) {
        toast(plan.error, 'warning', 5000);
        return;
      }
      const trackName = `${track?.name || 'Track'} (rewrite)`.slice(0, 32);
      await run(action, 'retake', { prompt: clip.meta?.prompt || '', ...plan.params }, LABELS[action], () => ({
        newTrackName: trackName, muteClipId: clip.id, ...plan.place,
      }), docGeneration);
      return;
    }
    case 'ai-edit-part': {
      const targets = editTargets(clip, doc.loopRegion, getPlayhead());
      const reason = editUnavailable(state.generator) || targets.error;
      if (reason) {
        toast(reason, 'warning', 6000);
        return;
      }
      let song;
      try {
        song = await fetchGeneratorSong(state.generator.id, targets.session);
      } catch (err) {
        toast(`${LABELS[action]}: ${err.message}`, 'error', 8000);
        return;
      }
      const form = await editPartDialog(clip, targets, song);
      if (!form) return;
      const trackName = `${track?.name || 'Track'} (edit)`.slice(0, 32);
      await run(action, 'edit_part', { prompt: form.prompt, ...(form.lyrics ? { lyrics: form.lyrics } : {}), ...form.plan.params },
        LABELS[action], () => ({ newTrackName: trackName, muteClipId: clip.id, ...form.plan.place }), docGeneration);
      return;
    }
    case 'ai-cover': {
      const plan = coverPlan(clip, { coverAny: Boolean(state.generator?.features?.coverAny) });
      if (plan.error) {
        toast(plan.error, 'warning', 6000);
        return;
      }
      const prompt = await askPrompt('Describe the new style (genre, instruments, mood, voice):', '');
      if (prompt === null) return;
      if (!prompt.trim()) {
        toast('Describe the style of the cover', 'warning');
        return;
      }
      const trackName = `${track?.name || 'Track'} (cover)`.slice(0, 32);
      await run(action, 'cover', { prompt, ...plan.params }, LABELS[action], () => ({
        newTrackName: trackName, muteClipId: clip.id, ...plan.place,
      }), docGeneration);
      return;
    }
    case 'ai-song': {
      const form = await songDialog();
      if (!form) return;
      const start = doc.loopRegion?.start ?? 0;
      await run(action, 'song', form, 'AI: Full song draft', () => ({ newTrackName: 'AI song', startTime: start }), docGeneration);
      return;
    }
    default:
      toast(`Unknown action ${action}`, 'error');
  }
}

function clock(seconds) {
  const s = Math.max(0, seconds);
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
}

/** Rewrite, cut out or insert: resolves with {plan, prompt, lyrics} or null. */
function editPartDialog(clip, targets, song) {
  const { part, insertAt } = targets;
  const options = [
    part ? ['rewrite', `Write ${clock(part.start)} – ${clock(part.end)} again`] : null,
    part ? ['cut', `Cut ${clock(part.start)} – ${clock(part.end)} out`] : null,
    insertAt !== null ? ['insert', `Insert new music at the playhead (${clock(insertAt)})`] : null,
  ].filter(Boolean);
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };
    const $ = (id) => document.getElementById(id);
    let shownLength = null;
    showDialog('Edit part of the song', `
      <div class="ai-song-form">
        <label>What to do<select id="ai-edit-op">${options.map(([v, text]) => `<option value="${v}">${text}</option>`).join('')}</select></label>
        <div id="ai-edit-new">
          <label>Length of the new part (seconds)<input id="ai-edit-length" type="number" min="0.5" max="300" step="0.1"></label>
          <label>Lyrics of the whole song (change only the lines of this part)<textarea id="ai-edit-lyrics" rows="8"></textarea></label>
          <label>Style / prompt of the new part<textarea id="ai-edit-prompt" rows="2"></textarea></label>
        </div>
        <p class="opt-desc" id="ai-edit-note"></p>
      </div>`, [
      { label: 'Cancel', action: () => finish(null) },
      {
        label: 'Edit', primary: true, action: () => {
          const op = $('ai-edit-op').value;
          const typed = $('ai-edit-length').value;
          // The field shows tenths: an untouched one keeps the region's exact length.
          const exact = op === 'rewrite' && Number(typed) === shownLength;
          const plan = editPartPlan(clip, targets, { op, length: exact ? part.end - part.start : typed });
          const words = op !== 'cut';
          const cleared = words && song.lyrics?.trim() && !$('ai-edit-lyrics').value.trim();
          if (plan.error || cleared) {
            toast(plan.error || 'Keep the lyrics of the rest of the song: remove only the lines of this part', 'warning', 5000);
            return false;
          }
          return finish({
            plan,
            prompt: words ? $('ai-edit-prompt').value.trim() : song.prompt || '',
            lyrics: words ? $('ai-edit-lyrics').value.trim() : '',
          });
        },
      },
    ], { onClose: () => finish(null) });
    $('ai-edit-lyrics').value = song.lyrics || '';
    $('ai-edit-lyrics').placeholder = 'Instrumental: no lyrics';
    $('ai-edit-prompt').value = song.prompt || '';
    const update = () => {
      const op = $('ai-edit-op').value;
      $('ai-edit-new').hidden = op === 'cut';
      shownLength = op === 'rewrite' ? Math.round((part.end - part.start) * 10) / 10 : 8;
      if (op !== 'cut') $('ai-edit-length').value = shownLength;
      $('ai-edit-note').textContent = op === 'cut'
        ? 'The music before and after is joined. The new song goes on a track of its own and the original is muted.'
        : 'The rest of the song stays as it is, except up to 0.6 s next to each join. Start the region where the first changed line starts. '
          + 'With new lyrics or style the new song has no score. It goes on a track of its own and the original is muted.';
    };
    $('ai-edit-op').addEventListener('change', update);
    update();
    $('ai-edit-op').focus();
  });
}

function songDialog() {
  const p = project();
  const ts = p.timeSignature || [4, 4];
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };
    showDialog('Full song draft', `
      <div class="ai-song-form">
        <label>Style / prompt<textarea id="ai-song-prompt" rows="2" placeholder="e.g. synthwave, driving bass, female vocals"></textarea></label>
        <label>Lyrics (empty = instrumental)<textarea id="ai-song-lyrics" rows="6" placeholder="[verse]&#10;...&#10;[chorus]&#10;..."></textarea></label>
        <label>Length (seconds)<input id="ai-song-duration" type="number" min="10" max="600" value="90"></label>
        <p class="opt-desc">Uses the project tempo (${Math.round(p.bpm)} BPM), key and time signature (${ts[0]}/${ts[1]}). The result goes on a new track at the loop region start (or 0:00).</p>
      </div>`, [
      { label: 'Cancel', action: () => finish(null) },
      {
        label: 'Generate', primary: true, action: () => {
          const promptEl = document.getElementById('ai-song-prompt');
          const prompt = promptEl.value.trim();
          if (!prompt) {
            // Keep the dialog (and any lyrics typed into it) open.
            toast('Enter a style prompt', 'warning');
            promptEl.focus();
            return false;
          }
          finish({
            prompt,
            lyrics: document.getElementById('ai-song-lyrics').value,
            duration: Number(document.getElementById('ai-song-duration').value) || 90,
          });
        },
      },
    // Closing with Escape or a click outside resolves as cancelled (finish ignores repeats).
    ], { onClose: () => finish(null) });
  });
}
