/**
 * Generate panel: generator + mode selectors, a form rendered from the generator's
 * params_schema, job start / progress / cancel, the results under the Generate button
 * (results.js: preview, drag, run again) and the recent-generations list.
 *
 * The prompt textarea, autocomplete, prompt guide, random prompt and the Options
 * dialog stay in sidebar.js; this module reads the Options values via getOptions().
 */
import { startGeneration, fetchJob, cancelJob, stretchClip, controlGenerator } from '../../api.js';
import { trackJob } from '../jobs.js';
import { onServerEvent } from '../events.js';
import { toast, dialogSelect } from '../../toast.js';
import { doc } from '../../store.js';
import { getSelectedClip } from '../../engine.js';
import {
  panelModes, generatorOptions, pickGenerator, fieldsFor, usesOptionsDialog, defaultValue, buildRequest, jobLabel, MODE_LABELS,
  regionRequest,
  fieldsKey, tempoMismatch, attributionsFor, serviceControl, defaultMode, promptPlaceholder,
} from '../../model/genform.js';
import { pendingEntries } from '../../model/genhistory.js';
import {
  getGenerators, onGeneratorsChange, startGeneratorPolling, refreshGenerators,
  getHistory, onHistoryChange, recordJob, updateJob, recordResult,
} from './state.js';
import { toggleAudition, isAuditioning } from './audition.js';
import { initResults } from './results.js';
import { startListening, stopListening, isListening, onListenChange } from './live-listen.js';

const PANEL_KEY = 'composer_gen_panel';

let projectState = null;
let getOptions = () => ({});
// generator null = never chosen: the first available one is shown (ACE Music when Gradio isn't running).
let prefs = { generator: null, mode: 'loop', values: {} };
let activeJobId = null;
let activeLiveGen = null; // generator id of the active job when it can be heard while it writes
let starting = false; // a POST /api/generate is in flight
const els = {};

try { Object.assign(prefs, JSON.parse(localStorage.getItem(PANEL_KEY) || '{}')); } catch { /* defaults */ }
if (!prefs.values || typeof prefs.values !== 'object') prefs.values = {};

function savePrefs() {
  try { localStorage.setItem(PANEL_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
}

function current() {
  return getGenerators().find((g) => g.id === prefs.generator) || null;
}

function valuesFor(genId) {
  if (!prefs.values[genId]) prefs.values[genId] = {};
  return prefs.values[genId];
}

// ── Rendering ───────────────────────────────────────────────────────────────
function renderSelectors() {
  const gens = getGenerators();
  const opts = generatorOptions(gens);
  els.generator.replaceChildren(...opts.map((o) => {
    const el = document.createElement('option');
    el.value = o.id;
    el.textContent = o.label;
    el.disabled = o.disabled;
    el.title = o.title;
    return el;
  }));
  if (!opts.length) {
    const el = document.createElement('option');
    el.textContent = 'No generators (backend offline?)';
    el.disabled = true;
    els.generator.append(el);
  }
  // Keep the user's choice if it still exists (even when unavailable); else the first
  // available one, without saving it, so a later visit with Gradio running starts there.
  prefs.generator = pickGenerator(gens, prefs.generator) || prefs.generator;
  els.generator.value = prefs.generator || '';
  const gen = current();
  els.generator.title = gen && !gen.available ? `Unavailable: ${gen.reason}` : 'Generator';

  const modes = gen ? panelModes(gen) : [];
  if (!modes.includes(prefs.mode)) prefs.mode = defaultMode(modes) || prefs.mode;
  // The prompt's example follows the generator (Foundation tags vs a song description).
  els.prompt.placeholder = promptPlaceholder(gen);
  els.mode.replaceChildren(...modes.map((m) => {
    const el = document.createElement('option');
    el.value = m;
    el.textContent = MODE_LABELS[m] || m;
    return el;
  }));
  els.mode.value = prefs.mode;
  els.mode.disabled = modes.length < 2;

  renderCredits(gens);
  renderService(gen);
  els.optionsRow.hidden = !(gen && usesOptionsDialog(gen.params_schema));
  els.info.hidden = els.optionsRow.hidden;
  els.btn.disabled = !gen || !gen.available;
  els.btn.title = gen && !gen.available ? gen.reason : '';
  // Availability changes alone keep the form (and the focused input) as it is.
  if (fieldsKey(gen, prefs.mode) !== renderedFieldsKey) renderFields();
}

/** "Songs by ACE Music" (a link): credits a model's licence asks for (genform attributionsFor). */
function renderCredits(gens) {
  const credits = attributionsFor(gens, prefs.generator);
  els.credits.replaceChildren(...credits.map((c) => {
    const line = document.createElement('div');
    if (c.prefix) line.append(`${c.prefix} `);
    const a = document.createElement('a');
    a.href = c.url;
    a.textContent = c.text;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    line.append(a);
    return line;
  }));
  els.credits.hidden = !credits.length;
}

/** "Not running [Start]" / "Running [Stop]" for a generator with its own service (ACE Music). */
let serviceBusy = false;
let servicePoll = null;
function renderService(gen) {
  const ctl = serviceControl(gen);
  els.service.hidden = !ctl;
  if (!ctl) return;
  els.serviceText.textContent = `${gen.name}: ${ctl.text}`;
  els.serviceBtn.hidden = !ctl.action;
  els.serviceBtn.textContent = ctl.label || '';
  els.serviceBtn.title = ctl.title || '';
  els.serviceBtn.dataset.action = ctl.action || '';
  els.serviceBtn.disabled = serviceBusy;
  // While it loads or stops, look again every 3 s (the normal refresh is slower).
  const transient = ['starting', 'warming', 'stopping'].includes(gen.state);
  if (transient && !servicePoll) {
    servicePoll = setInterval(() => refreshGenerators({ fresh: true }), 3000);
  } else if (!transient && servicePoll) {
    clearInterval(servicePoll);
    servicePoll = null;
  }
}

async function runServiceAction() {
  const gen = current();
  const action = els.serviceBtn.dataset.action;
  if (!gen || !action || serviceBusy) return;
  serviceBusy = true;
  els.serviceBtn.disabled = true;
  try {
    const res = await controlGenerator(gen.id, action);
    toast(res.message || `${gen.name}: ${action}`, 'info', 4000);
  } catch (err) {
    toast(`${gen.name}: ${err.message}`, 'error', 8000);
  } finally {
    serviceBusy = false;
    await refreshGenerators({ fresh: true });
  }
}

function fieldControl(field, value, onChange) {
  const id = `gen-f-${field.name}`;
  let input;
  if (field['x-widget'] === 'clip') {
    const wrap = document.createElement('div');
    wrap.className = 'gen-clip-field';
    const name = document.createElement('span');
    name.className = 'gen-clip-name';
    name.id = id;
    name.textContent = value ? String(value).split('/').pop() : 'none';
    name.title = value || 'No clip: click "Use selected" with a timeline clip selected';
    const use = document.createElement('button');
    use.className = 'btn-sm';
    use.textContent = 'Use selected';
    use.title = 'Use the clip selected on the timeline';
    use.addEventListener('click', () => {
      const clip = getSelectedClip();
      if (!clip) { toast('Select a clip on the timeline first', 'warning'); return; }
      onChange(clip.filename);
      renderFields();
    });
    wrap.append(name, use);
    if (value) {
      const clear = document.createElement('button');
      clear.className = 'btn-sm';
      clear.textContent = '×';
      clear.title = 'Clear';
      clear.setAttribute('aria-label', `Clear ${field.title || field.name}`);
      clear.addEventListener('click', () => { onChange(''); renderFields(); });
      wrap.append(clear);
    }
    return wrap;
  }
  if (Array.isArray(field.enum)) {
    input = document.createElement('select');
    for (const v of field.enum) {
      const o = document.createElement('option');
      o.value = String(v);
      o.textContent = String(v);
      input.append(o);
    }
    input.value = String(value);
    input.addEventListener('change', () => onChange(input.value));
  } else if (field.type === 'boolean') {
    input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = !!value;
    input.addEventListener('change', () => onChange(input.checked));
  } else if (field['x-widget'] === 'textarea') {
    input = document.createElement('textarea');
    input.rows = 4;
    input.value = value ?? '';
    input.placeholder = field.description || '';
    input.addEventListener('input', () => onChange(input.value));
  } else {
    input = document.createElement('input');
    input.type = field.type === 'integer' || field.type === 'number' ? 'number' : 'text';
    if (field.minimum != null) input.min = field.minimum;
    if (field.maximum != null) input.max = field.maximum;
    if (field.type === 'number') input.step = 'any';
    input.value = value ?? '';
    input.addEventListener('input', () => onChange(input.value));
  }
  input.id = id;
  return input;
}

let renderedFieldsKey = null;

function renderFields() {
  const gen = current();
  renderedFieldsKey = fieldsKey(gen, prefs.mode);
  els.fields.replaceChildren();
  if (!gen) return;
  const values = valuesFor(gen.id);
  const fields = fieldsFor(gen.params_schema, prefs.mode);
  const basic = fields.filter((f) => !f['x-advanced']);
  const advanced = fields.filter((f) => f['x-advanced']);

  const row = (field) => {
    if (!(field.name in values)) values[field.name] = defaultValue(field);
    const label = document.createElement('label');
    label.className = field['x-widget'] === 'textarea' || field['x-widget'] === 'clip' ? 'gen-field-block' : '';
    if (field.description) label.title = field.description;
    const text = document.createElement('span');
    text.textContent = field.title || field.name;
    label.append(text, fieldControl(field, values[field.name], (v) => { values[field.name] = v; savePrefs(); }));
    return label;
  };

  els.fields.append(...basic.map(row));
  if (advanced.length) {
    const more = document.createElement('details');
    more.className = 'gen-more';
    const summary = document.createElement('summary');
    summary.textContent = 'More';
    more.append(summary, ...advanced.map(row));
    els.fields.append(more);
  }
}

/** The generator the panel shows now (null before the list arrives). */
export function currentGenerator() {
  return current();
}

/** Fill the shown generator's form with a song prompt; one take of a full song. */
export function fillSongForm({ prompt, lyrics, duration }) {
  const gen = current();
  if (!gen) return;
  Object.assign(valuesFor(gen.id), { lyrics, duration });
  prefs.mode = 'song';
  els.mode.value = 'song';
  els.prompt.value = prompt;
  savePrefs();
  renderFields();
}

const STATE_ICON = { queued: '…', running: '⏳', done: '✓', error: '✗', cancelled: '⊘' };

function renderHistory() {
  const list = getHistory();
  els.historyBox.hidden = list.length === 0;
  els.history.replaceChildren(...list.map((e) => {
    const li = document.createElement('li');
    li.className = `gen-hist gen-hist-${e.state}`;
    const head = document.createElement('div');
    head.className = 'gen-hist-head';
    const icon = document.createElement('span');
    icon.textContent = STATE_ICON[e.state] || '?';
    const label = document.createElement('span');
    label.className = 'gen-hist-label';
    label.textContent = e.label || e.mode;
    label.title = [e.prompt, e.message].filter(Boolean).join('\n');
    head.append(icon, label);
    if (e.files.length) {
      const play = document.createElement('button');
      play.className = 'btn-sm';
      play.textContent = isAuditioning(e.files) ? '■' : '▶';
      play.title = e.files.length > 1 ? 'Audition all takes in sequence' : 'Preview';
      play.setAttribute('aria-label', `${isAuditioning(e.files) ? 'Stop' : play.title}: ${e.label || e.mode}`);
      play.addEventListener('click', () => toggleAudition(e.files, { onChange: () => renderHistory() }));
      head.append(play);
    }
    li.append(head);
    if (e.state === 'error' && e.message) {
      const msg = document.createElement('div');
      msg.className = 'gen-hist-msg';
      msg.textContent = e.message;
      li.append(msg);
    }
    return li;
  }));
}

function setStatus(text, kind = '') {
  els.status.textContent = text;
  els.status.className = kind;
}

function updateListenButton() {
  const listening = isListening();
  els.listen.hidden = !(listening || (activeJobId && activeLiveGen));
  els.listen.textContent = listening ? 'Stop listening' : 'Listen';
  els.listen.setAttribute('aria-pressed', String(listening));
}

function showProgress(job) {
  const running = job && (job.state === 'queued' || job.state === 'running');
  els.progress.hidden = !running;
  els.cancel.hidden = !running;
  updateListenButton();
  if (!running) return;
  els.progressFill.style.width = `${Math.round((job.progress || 0) * 100)}%`;
  els.progressFill.classList.toggle('queued', job.state === 'queued');
  setStatus(job.state === 'queued' ? 'Queued (waiting for the GPU)' : (job.message || 'Generating...'));
}

// ── Running ─────────────────────────────────────────────────────────────────
function projectInfo() {
  return {
    bpm: projectState?.bpm ?? doc.bpm,
    keyNote: projectState?.keyNote,
    keyScale: projectState?.keyScale,
    timeSignature: doc.timeSignature,
  };
}

/**
 * Generated at a supported tempo (`from`) for a project at `to`: stretch every take to
 * the project tempo (Signalsmith, Stretched/...) and hand back the stretched files,
 * with meta.derivedFrom/sourceBpm so later re-renders start from the original.
 */
async function matchResultTempo(result, { from, to }) {
  const items = [];
  for (const item of result.items || []) {
    try {
      const out = await stretchClip(item.filename, { originalBpm: from, targetBpm: to });
      items.push({
        filename: out.output_filename,
        midi: null, // the MIDI is at the generated tempo
        meta: { ...(item.meta || {}), derivedFrom: item.filename, sourceBpm: from, bpm: to,
          ...(item.midi ? { sourceMidi: item.midi } : {}) },
      });
    } catch (err) {
      toast(`Match tempo failed for ${item.filename}: ${err.message}. Keeping it at ${from} BPM.`, 'error', 8000);
      items.push(item);
    }
  }
  return { ...result, items, files: items.map((i) => i.filename), midi: items[0]?.midi ?? null };
}

async function follow(job, label, matchTempo = null) {
  activeJobId = job.id;
  const gen = getGenerators().find((g) => g.id === job.generator);
  activeLiveGen = gen?.live ? gen.id : null;
  showProgress(job);
  try {
    let result = await trackJob(job, { label });
    if (matchTempo) {
      if (activeJobId === job.id) setStatus(`Matching tempo ${matchTempo.from} → ${matchTempo.to} BPM...`);
      result = await matchResultTempo(result, matchTempo);
    }
    recordResult(job.id, result);
    const n = result.files?.length || 0;
    if (activeJobId === job.id) {
      setStatus(n > 1 ? `Done: ${n} takes (below: ▶ to audition, drag onto the timeline)`
        : `Done: ${result.files?.[0]?.split('/').pop() || 'clip generated'}`, 'success');
    }
    return result;
  } catch (err) {
    updateJob(job.id, { state: err.cancelled ? 'cancelled' : 'error', message: err.message });
    if (activeJobId === job.id) setStatus(err.cancelled ? 'Cancelled' : `Error: ${err.message}`, err.cancelled ? '' : 'error');
    return null;
  } finally {
    if (activeJobId === job.id) {
      activeJobId = null;
      activeLiveGen = null;
      showProgress(null);
    }
  }
}

/**
 * The request the panel would send now (generator, prompt, form values, project facts),
 * optionally in another mode and with some values replaced. Asks about an unsupported
 * tempo like Generate does. Null when cancelled or invalid (the status line says why).
 */
async function prepareRequest({ mode = prefs.mode, values: override = {} } = {}) {
  const gen = current();
  if (!gen) return null;
  const prompt = String(override.prompt ?? els.prompt.value).trim();
  const values = { ...valuesFor(gen.id), ...override, prompt };
  let project = projectInfo();
  let matchTempo = null;
  const mismatch = tempoMismatch(gen, mode, project);
  if (mismatch) {
    const { requested, nearest, allowed } = mismatch;
    const notSupported = `${requested} BPM isn't supported by ${gen.name}; allowed: ${allowed.join(', ')}`;
    const go = `Generate at ${nearest} BPM and match tempo to ${requested}`;
    const choice = await dialogSelect(`${notSupported}.`, [go, 'Cancel']);
    if (choice !== go) {
      setStatus(notSupported, 'error');
      return null;
    }
    project = { ...project, bpm: nearest };
    matchTempo = { from: nearest, to: requested };
  }
  const { body, errors } = buildRequest(gen, mode, values, project, getOptions());
  if (errors.length) {
    setStatus(errors.join('. '), 'error');
    return null;
  }
  return { gen, body, prompt, matchTempo, label: jobLabel(gen, mode, prompt) };
}

async function generate() {
  if (!current() || starting) return;
  const req = await prepareRequest();
  if (req) await submit(req.body, { label: req.label, prompt: req.prompt, matchTempo: req.matchTempo });
}

/**
 * Generate N takes with the panel's generator and prompt, sized for `seconds` (model/genform.js
 * regionRequest), and resolve with the job result (null when it failed or was cancelled).
 * Throws with a message when the generator can't do it.
 */
export async function generateTakes({ seconds, barSeconds, count, prompt = null }) {
  const gen = current();
  if (!gen) throw new Error('Pick a generator in the Generate panel first');
  if (!gen.available) throw new Error(`${gen.name} is not available${gen.reason ? `: ${gen.reason}` : ''}`);
  const text = (prompt ?? els.prompt.value).trim();
  if (!text) throw new Error('Write a prompt in the Generate panel first');
  const plan = regionRequest(gen, seconds, barSeconds, count);
  if (plan.error) throw new Error(plan.error);
  const req = await prepareRequest({ ...plan, values: { ...plan.values, prompt: text } });
  if (!req) return null;
  const result = await submit(req.body, { label: `${req.label} (loop region)`, prompt: req.prompt, matchTempo: req.matchTempo });
  return result ? { result, generator: gen, prompt: req.prompt } : null;
}

/**
 * Start a generation job for `body` (POST /api/generate), record it in the history with
 * the request (so results can run again) and follow it to the end.
 */
async function submit(body, { label, prompt, matchTempo = null }) {
  // A double click must not queue two GPU jobs: one request starts at a time.
  if (starting) return;
  starting = true;
  els.btn.disabled = true;
  setStatus('Starting...');
  let job;
  try {
    job = await startGeneration(body);
  } catch (err) {
    setStatus(`Error: ${err.message}`, 'error');
    if (/not available|not running|connect/i.test(err.message)) refreshGenerators({ fresh: true });
    return;
  } finally {
    starting = false;
    const gen = current();
    els.btn.disabled = !gen || !gen.available;
  }
  recordJob({
    id: job.id, generator: body.generator, mode: body.mode, label, prompt, state: job.state, matchTempo, request: body,
  });
  return follow(job, label, matchTempo);
}

/** "Again (same seed)" / "New seed" on a result: the same request with another seed. */
function rerun(entry, body) {
  if (!body) return;
  const gen = getGenerators().find((g) => g.id === body.generator);
  if (!gen || !gen.available) {
    setStatus(`${gen?.name || body.generator} is not available${gen?.reason ? `: ${gen.reason}` : ''}`, 'error');
    return;
  }
  submit(body, { label: entry.label || jobLabel(gen, body.mode, entry.prompt), prompt: entry.prompt, matchTempo: entry.matchTempo || null });
}

/** Re-attach to jobs that were still running when the page was reloaded. */
async function resumePending() {
  for (const e of pendingEntries(getHistory())) {
    try {
      const job = await fetchJob(e.id);
      follow(job, e.label, e.matchTempo || null);
    } catch {
      updateJob(e.id, { state: 'error', message: 'Interrupted (backend restarted)' });
    }
  }
}

function onEvent(evt) {
  if (!evt.id || !['job_progress', 'job_done', 'job_error'].includes(evt.type)) return;
  const entry = getHistory().find((e) => e.id === evt.id);
  if (!entry) return;
  if (evt.type === 'job_progress' && (evt.state !== entry.state)) updateJob(evt.id, { state: evt.state });
  if (evt.id === activeJobId && evt.type === 'job_progress') showProgress(evt);
}

/**
 * @param {{projectState: object, getOptions: () => object}} opts
 *   getOptions returns the Options-dialog values (seed, steps, cfg_scale, ...).
 */
export function initGeneratePanelForm(opts) {
  projectState = opts.projectState;
  getOptions = opts.getOptions || getOptions;
  Object.assign(els, {
    generator: document.getElementById('gen-generator'),
    mode: document.getElementById('gen-mode'),
    credits: document.getElementById('gen-credits'),
    service: document.getElementById('gen-service'),
    serviceText: document.getElementById('gen-service-text'),
    serviceBtn: document.getElementById('btn-gen-service'),
    prompt: document.getElementById('gen-prompt'),
    fields: document.getElementById('gen-fields'),
    optionsRow: document.getElementById('btn-gen-options').parentElement,
    info: document.getElementById('gen-info-block'),
    btn: document.getElementById('btn-generate'),
    cancel: document.getElementById('btn-gen-cancel'),
    listen: document.getElementById('btn-gen-listen'),
    progress: document.getElementById('gen-progress'),
    progressFill: document.getElementById('gen-progress-fill'),
    status: document.getElementById('gen-status'),
    history: document.getElementById('gen-history'),
    historyBox: document.getElementById('gen-history-box'),
  });

  els.generator.addEventListener('change', () => {
    prefs.generator = els.generator.value;
    savePrefs();
    renderSelectors();
  });
  els.generator.addEventListener('mousedown', () => refreshGenerators());
  els.serviceBtn.addEventListener('click', runServiceAction);
  els.mode.addEventListener('change', () => {
    prefs.mode = els.mode.value;
    savePrefs();
    renderFields();
  });
  els.btn.addEventListener('click', generate);
  els.listen.addEventListener('click', () => {
    if (isListening()) stopListening();
    else if (activeJobId && activeLiveGen) startListening(activeLiveGen, activeJobId);
  });
  onListenChange(updateListenButton);
  els.cancel.addEventListener('click', () => {
    if (!activeJobId) return;
    stopListening();
    els.cancel.disabled = true;
    cancelJob(activeJobId)
      .catch((err) => toast(`Cancel failed: ${err.message}`, 'error'))
      .finally(() => { els.cancel.disabled = false; });
  });

  onGeneratorsChange(renderSelectors);
  onHistoryChange(renderHistory);
  onServerEvent(onEvent);
  initResults({ onRerun: rerun });
  renderSelectors();
  renderHistory();
  startGeneratorPolling();
  resumePending();
}
