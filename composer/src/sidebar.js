import { DEFAULT_GEN_OPTS, SAMPLERS, sanitizeGenOpts } from './model/genopts.js';
import { showDialog } from './toast.js';
import {
  TAG_DICTIONARY, TAG_CATEGORIES, EXAMPLE_PROMPTS, suggestTags, acceptTag, randomPrompt,
} from './model/prompttags.js';
import { initGeneratePanelForm, currentGenerator } from './features/generate/panel.js';
import { showSongGuide, useSongPrompt } from './features/generate/song-guide.js';
import { takesSongPrompts, randomSongPrompt } from './model/songprompts.js';
import { initLibrary } from './features/library/library.js';
import { initSidebarLayout } from './features/library/sidebar-layout.js';

/** Default sampler options */
const defaultOpts = DEFAULT_GEN_OPTS;

/** Current advanced options (persisted in localStorage; always validated, see model/genopts.js) */
let advancedOpts = { ...defaultOpts };
try {
  const saved = localStorage.getItem('composer_gen_opts');
  if (saved) advancedOpts = sanitizeGenOpts(JSON.parse(saved));
} catch { /* ignore */ }

function saveOpts() {
  localStorage.setItem('composer_gen_opts', JSON.stringify(advancedOpts));
}

// ── Autocomplete (ARIA 1.2 combobox) ───────────────────────────────────────
// The prompt textarea is the combobox, #prompt-autocomplete its listbox. Arrows move the
// active option (aria-activedescendant), Enter accepts it, Escape closes; Tab leaves the
// field as usual (it never accepts a suggestion).

let acHighlight = 0;
let acVisible = false;
let acFiltered = [];
let acBlurTimeout = null;

function acElements() {
  return { input: document.getElementById('gen-prompt'), list: document.getElementById('prompt-autocomplete') };
}

/** Filter and render suggestions for the tag being typed. */
function updateAutocomplete(textarea) {
  acFiltered = suggestTags(textarea.value, textarea.selectionStart);
  if (!acFiltered.length) {
    hideAutocomplete();
    return;
  }
  acHighlight = 0;
  renderAutocomplete();
}

/** Escape text (e.g. a negative prompt from a loaded project) before it goes into innerHTML. */
function escHtml(str) {
  return String(str).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/** Render the options and point the combobox at the active one. */
function renderAutocomplete() {
  const { input, list } = acElements();
  list.replaceChildren(...acFiltered.map((item, i) => {
    const opt = document.createElement('div');
    opt.className = `ac-item${i === acHighlight ? ' active' : ''}`;
    opt.id = `ac-opt-${i}`;
    opt.setAttribute('role', 'option');
    opt.setAttribute('aria-selected', String(i === acHighlight));
    opt.dataset.index = String(i);
    const tag = document.createElement('span');
    tag.className = 'ac-tag';
    tag.textContent = item.tag;
    const cat = document.createElement('span');
    cat.className = `ac-category ac-cat-${item.category}`;
    cat.textContent = item.category;
    opt.append(tag, cat);
    return opt;
  }));
  list.classList.add('visible');
  acVisible = true;
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-activedescendant', `ac-opt-${acHighlight}`);
  list.querySelector('.ac-item.active')?.scrollIntoView?.({ block: 'nearest' });
}

/** Hide the suggestions. */
function hideAutocomplete() {
  const { input, list } = acElements();
  if (list) {
    list.classList.remove('visible');
    list.replaceChildren();
  }
  input?.setAttribute('aria-expanded', 'false');
  input?.removeAttribute('aria-activedescendant');
  acVisible = false;
  acFiltered = [];
}

/** Accept the active suggestion. */
function acceptSuggestion(textarea) {
  const selected = acVisible && acFiltered[acHighlight];
  if (!selected) return false;
  const next = acceptTag(textarea.value, textarea.selectionStart, selected.tag);
  textarea.value = next.value;
  textarea.setSelectionRange(next.cursor, next.cursor);
  hideAutocomplete();
  return true;
}

// ── Clip Library (features/library/library.js) ─────────────────────────────
// Re-exported so main.js and features keep importing them from the sidebar.
export { refreshClipLibrary, setClipRowDecorator, cycleClipSort } from './features/library/library.js';

// ── Options Modal ───────────────────────────────────────────────────────────

/** Show the advanced options modal */
function showOptionsModal() {
  const S = (id) => `
    <div class="opt-row">
      <div class="opt-slider-row">
        <input type="range" id="${id}" min="${id === 'opt-steps' ? 10 : 0}" max="${id === 'opt-steps' ? 500 : id === 'opt-cfg' ? 25 : 1}" step="${id === 'opt-steps' ? 1 : 0.1}">
        <input type="number" id="${id}-num" step="${id === 'opt-steps' ? 1 : 0.1}" class="opt-num-input">
      </div>
    </div>`;

  const html = `
    <div class="opts-grid">

      <div class="opt-section">
        <div class="opt-section-title">Seed</div>
        <p class="opt-desc">Controls reproducibility. Set to <b>-1</b> for a new random result each time. Use a specific number to get the exact same output again.</p>
        <input type="number" id="opt-seed" class="opt-full-input">
      </div>

      <div class="opt-section">
        <div class="opt-section-title">Diffusion Steps</div>
        <p class="opt-desc">How many denoising steps the model runs. <b>More steps = better quality but slower.</b> 75-150 is the sweet spot. Below 50 can sound rough.</p>
        ${S('opt-steps')}
      </div>

      <div class="opt-section">
        <div class="opt-section-title">CFG Scale (Classifier-Free Guidance)</div>
        <p class="opt-desc">How closely the model follows your prompt. <b>Higher = more literal</b>, lower = more creative/loose. 5-9 works well. Above 15 can cause artifacts.</p>
        ${S('opt-cfg')}
      </div>

      <div class="opt-section">
        <div class="opt-section-title">Sampler Algorithm</div>
        <p class="opt-desc">The diffusion sampling method. <b>dpmpp-3m-sde</b> is the default and works great. Others may produce different textures or converge faster.</p>
        <select id="opt-sampler" class="opt-full-input">
          ${SAMPLERS.map(s => `<option value="${s}">${s}</option>`).join('')}
        </select>
      </div>

      <div class="opt-section">
        <div class="opt-section-title">Sigma Range</div>
        <p class="opt-desc">Controls the noise schedule. <b>Sigma Min</b> (0.03 default) sets the final noise floor. <b>Sigma Max</b> (500 default) sets the starting noise level. Change these only if you know what you're doing.</p>
        <div style="display:flex;gap:16px;">
          <label style="flex:1">
            <span class="opt-label-sm">Min</span>
            <input type="number" id="opt-smin" step="0.01" min="0" max="2" class="opt-full-input">
          </label>
          <label style="flex:1">
            <span class="opt-label-sm">Max</span>
            <input type="number" id="opt-smax" step="0.1" min="0" max="1000" class="opt-full-input">
          </label>
        </div>
      </div>

      <div class="opt-section">
        <div class="opt-section-title">CFG Rescale</div>
        <p class="opt-desc">Reduces over-saturation from high CFG values. <b>0 = off</b>, higher values dampen the guidance. Try 0.3-0.5 if your outputs sound harsh at high CFG.</p>
        ${S('opt-cfgr')}
      </div>

      <div class="opt-section opt-section-full">
        <div class="opt-section-title">Negative Prompt</div>
        <p class="opt-desc">Tags to <b>avoid</b> in the output. For example "noise, distortion" to get cleaner results. Leave empty for default behavior.</p>
        <textarea id="opt-neg" rows="3" class="opt-full-input" style="resize:vertical"></textarea>
      </div>

    </div>
  `;

  showDialog('Generation Options', html, [
    { label: 'Reset Defaults', action: () => {
      advancedOpts = { ...defaultOpts, summaryMode: advancedOpts.summaryMode };
      saveOpts();
      updateSummary();
    }},
    { label: 'Apply', primary: true, action: () => {
      const num = (id) => parseFloat(document.getElementById(id).value);
      advancedOpts = sanitizeGenOpts({
        seed: num('opt-seed'),
        steps: num('opt-steps'),
        cfg_scale: num('opt-cfg'),
        sampler_type: document.getElementById('opt-sampler').value,
        sigma_min: num('opt-smin'),
        sigma_max: num('opt-smax'),
        cfg_rescale: num('opt-cfgr'),
        negative_prompt: document.getElementById('opt-neg').value.trim(),
      }, advancedOpts);
      saveOpts();
      updateSummary();
    }},
  ]);

  // Values go in as DOM properties, never as HTML.
  const o = advancedOpts;
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = String(v); };
  set('opt-seed', o.seed);
  set('opt-steps', o.steps); set('opt-steps-num', o.steps);
  set('opt-cfg', o.cfg_scale); set('opt-cfg-num', o.cfg_scale);
  set('opt-cfgr', o.cfg_rescale); set('opt-cfgr-num', o.cfg_rescale);
  set('opt-sampler', o.sampler_type);
  set('opt-smin', o.sigma_min);
  set('opt-smax', o.sigma_max);
  set('opt-neg', o.negative_prompt);

  // Sync sliders <-> number inputs
  setTimeout(() => {
    ['opt-steps', 'opt-cfg', 'opt-cfgr'].forEach(id => {
      const slider = document.getElementById(id);
      const num = document.getElementById(id + '-num');
      if (slider && num) {
        slider.oninput = () => { num.value = slider.value; };
        num.oninput = () => { slider.value = num.value; };
      }
    });
  }, 50);
}

// ── Prompt Help ─────────────────────────────────────────────────────────────

/** Prompt Guide: built from the tag dictionary, so it lists exactly what autocomplete offers. */
function promptGuideHtml() {
  const box = document.createElement('div');
  box.className = 'prompt-guide';
  const add = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    box.appendChild(n);
    return n;
  };
  add('h4', 'How to write prompts', 'pg-title');
  add('p', 'Foundation-1 uses tag-based prompts. Combine tags from these categories (autocomplete offers them as you type):');
  TAG_CATEGORIES.forEach((c, i) => {
    add('h4', `${i + 1}. ${c.title} (${c.hint})`, `pg-cat ac-cat-${c.id}`);
    add('p', TAG_DICTIONARY[c.id].join(', '), 'pg-tags');
  });
  add('h4', 'Example prompts', 'pg-title');
  for (const ex of EXAMPLE_PROMPTS) add('p', ex, 'pg-example');
  add('h4', 'Tips', 'pg-cat');
  const tips = add('ul', null, 'pg-tips');
  for (const t of [
    'BPM, bars and key are set automatically from the project settings',
    'Start simple (instrument + 2-3 timbre tags), add more if needed',
    'Seed = -1 means random. Set a specific seed to reproduce results',
    'More steps = better quality but slower (75-150 is good)',
    'CFG scale controls how closely it follows the prompt (5-9 works well)',
  ]) {
    const li = document.createElement('li');
    li.textContent = t;
    tips.appendChild(li);
  }
  return box.outerHTML; // static text only, all set through textContent
}

/** Show the guide that fits the generator: song descriptions (ACE Music) or Foundation tags */
function showPromptHelp() {
  if (takesSongPrompts(currentGenerator())) return showSongGuide();
  showDialog('Prompt Guide', promptGuideHtml(), [
    { label: 'OK', primary: true, action: () => {} },
  ]);
}

// ── Settings Info Block ─────────────────────────────────────────────────────

/** Render the settings info block */
function updateSummary() {
  const el = document.getElementById('gen-info-block');
  if (!el) return;

  const mode = advancedOpts.summaryMode || 'simple';
  const toggleLabel = mode === 'simple' ? '▸ Advanced' : '▾ Simple';

  const d = defaultOpts;
  const o = advancedOpts;

  if (mode === 'simple') {
    const parts = [];
    if (o.steps !== d.steps) parts.push(`Steps: <span class="info-val">${escHtml(o.steps)}</span>`);
    if (o.cfg_scale !== d.cfg_scale) parts.push(`CFG: <span class="info-val">${escHtml(o.cfg_scale)}</span>`);
    if (o.sampler_type !== d.sampler_type) parts.push(`<span class="info-val">${escHtml(o.sampler_type)}</span>`);
    if (o.seed !== d.seed) parts.push(`Seed: <span class="info-val">${escHtml(o.seed)}</span>`);
    if (o.cfg_rescale !== d.cfg_rescale) parts.push(`Rescale: <span class="info-val">${escHtml(o.cfg_rescale)}</span>`);
    if (o.sigma_min !== d.sigma_min || o.sigma_max !== d.sigma_max) parts.push(`Sigma: <span class="info-val">${escHtml(o.sigma_min)}–${escHtml(o.sigma_max)}</span>`);
    if (o.negative_prompt) {
      const neg = o.negative_prompt.length > 30 ? o.negative_prompt.substring(0, 30) + '...' : o.negative_prompt;
      parts.push(`Neg: <span class="info-val">${escHtml(neg)}</span>`);
    }

    el.innerHTML = `
      <div class="info-header">
        <span class="info-simple">${parts.length > 0 ? parts.join(' &middot; ') : 'Default settings'}</span>
        <button type="button" class="info-toggle" id="info-toggle-btn" aria-expanded="false" aria-label="Show all generation settings">${toggleLabel}</button>
      </div>`;
  } else {
    const cls = (key, val) => {
      if (key === 'seed') return val !== d.seed ? 'info-changed' : '';
      if (key === 'steps') return val !== d.steps ? 'info-changed' : '';
      if (key === 'cfg_scale') return val !== d.cfg_scale ? 'info-changed' : '';
      if (key === 'sampler_type') return val !== d.sampler_type ? 'info-changed' : '';
      if (key === 'cfg_rescale') return val !== d.cfg_rescale ? 'info-changed' : '';
      if (key === 'sigma') return (o.sigma_min !== d.sigma_min || o.sigma_max !== d.sigma_max) ? 'info-changed' : '';
      if (key === 'negative_prompt') return val ? 'info-changed' : '';
      return '';
    };

    const seedStr = o.seed === -1 ? 'random' : String(o.seed);
    const negStr = escHtml(o.negative_prompt
      ? (o.negative_prompt.length > 40 ? o.negative_prompt.substring(0, 40) + '...' : o.negative_prompt)
      : '(none)');

    el.innerHTML = `
      <div class="info-header">
        <span class="info-label">Settings</span>
        <button type="button" class="info-toggle" id="info-toggle-btn" aria-expanded="true" aria-label="Show the settings summary only">${toggleLabel}</button>
      </div>
      <div class="info-grid">
        <span>Steps: <span class="info-val ${cls('steps', o.steps)}">${escHtml(o.steps)}</span></span>
        <span>CFG: <span class="info-val ${cls('cfg_scale', o.cfg_scale)}">${escHtml(o.cfg_scale)}</span></span>
        <span>Sampler: <span class="info-val ${cls('sampler_type', o.sampler_type)}">${escHtml(o.sampler_type)}</span></span>
        <span>Seed: <span class="info-val ${cls('seed', o.seed)}">${escHtml(seedStr)}</span></span>
        <span>Sigma: <span class="info-val ${cls('sigma', null)}">${escHtml(o.sigma_min)}–${escHtml(o.sigma_max)}</span></span>
        <span>Rescale: <span class="info-val ${cls('cfg_rescale', o.cfg_rescale)}">${escHtml(o.cfg_rescale)}</span></span>
        <span class="info-neg">Neg: <span class="info-val ${cls('negative_prompt', o.negative_prompt)}">${negStr}</span></span>
      </div>`;
  }

  // Wire toggle click
  const toggleBtn = document.getElementById('info-toggle-btn');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      advancedOpts.summaryMode = mode === 'simple' ? 'advanced' : 'simple';
      saveOpts();
      updateSummary();
    });
  }
}

// ── Cross-Module API ────────────────────────────────────────────────────────

/** Get current generation options (shallow copy, without the summary view mode) */
export function getGenOpts() {
  const { summaryMode: _summaryMode, ...opts } = advancedOpts;
  return { ...opts };
}

/**
 * Generation options of a loaded project (or autosave): the defaults, overlaid with the
 * project's own values. Nothing is inherited from the previously open project.
 * Untrusted input: every value is validated; invalid ones fall back to the default.
 */
export function loadGenOpts(opts) {
  advancedOpts = sanitizeGenOpts(opts, { ...defaultOpts, summaryMode: advancedOpts.summaryMode });
  saveOpts();
  updateSummary();
}

/** Back to the default generation options (New Project). Keeps the summary view mode. */
export function resetGenOpts() {
  advancedOpts = { ...defaultOpts, summaryMode: advancedOpts.summaryMode };
  saveOpts();
  updateSummary();
}

// ── Generate Panel ──────────────────────────────────────────────────────────

/**
 * Wire up the generate panel UI to the generateClip API.
 */
export function initGeneratePanel(projectState) {
  // Width / collapsed state first, so the timeline lays out once at the right size.
  initSidebarLayout();

  // Options button
  const optsBtn = document.getElementById('btn-gen-options');
  if (optsBtn) optsBtn.addEventListener('click', showOptionsModal);

  // Help button
  const helpBtn = document.getElementById('btn-gen-help');
  if (helpBtn) helpBtn.addEventListener('click', showPromptHelp);

  // Random prompt button
  const randBtn = document.getElementById('btn-random-prompt');
  if (randBtn) {
    let lastSong = null;
    randBtn.addEventListener('click', () => {
      if (takesSongPrompts(currentGenerator())) {
        lastSong = randomSongPrompt(lastSong?.id);
        useSongPrompt(lastSong);
        return;
      }
      const prompt = randomPrompt();
      document.getElementById('gen-prompt').value = prompt;
    });
  }

  // Autocomplete
  const promptTextarea = document.getElementById('gen-prompt');
  const acDropdown = document.getElementById('prompt-autocomplete');

  promptTextarea.addEventListener('input', () => {
    updateAutocomplete(promptTextarea);
  });

  promptTextarea.setAttribute('role', 'combobox');
  promptTextarea.setAttribute('aria-autocomplete', 'list');
  promptTextarea.setAttribute('aria-controls', 'prompt-autocomplete');
  promptTextarea.setAttribute('aria-expanded', 'false');
  acDropdown.setAttribute('role', 'listbox');
  acDropdown.setAttribute('aria-label', 'Tag suggestions');

  promptTextarea.addEventListener('keydown', (e) => {
    if (!acVisible) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      acHighlight = (acHighlight + 1) % acFiltered.length;
      renderAutocomplete();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      acHighlight = (acHighlight - 1 + acFiltered.length) % acFiltered.length;
      renderAutocomplete();
    } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
      if (acceptSuggestion(promptTextarea)) e.preventDefault();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation(); // closes the list only, not a dialog or the selection
      hideAutocomplete();
    } else if (e.key === 'Tab') {
      hideAutocomplete(); // focus moves on; nothing is inserted
    }
  });

  promptTextarea.addEventListener('blur', () => {
    acBlurTimeout = setTimeout(() => hideAutocomplete(), 150);
  });

  promptTextarea.addEventListener('focus', () => {
    if (acBlurTimeout) clearTimeout(acBlurTimeout);
  });

  acDropdown.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const item = e.target.closest('.ac-item');
    if (item) {
      acHighlight = parseInt(item.dataset.index, 10);
      acceptSuggestion(promptTextarea);
      promptTextarea.focus();
    }
  });

  acDropdown.addEventListener('mouseover', (e) => {
    const item = e.target.closest('.ac-item');
    if (item && Number(item.dataset.index) !== acHighlight) {
      acHighlight = parseInt(item.dataset.index, 10);
      renderAutocomplete();
    }
  });

  // Initial summary
  updateSummary();

  // Generator/mode selectors, schema form, jobs and history (features/generate/panel.js)
  initGeneratePanelForm({ projectState, getOptions: getGenOpts });
  initLibrary({ projectState });
}

// ── Random Prompt ───────────────────────────────────────────────────────────

/** Generate a random prompt combining instrument + timbre + optional FX */
