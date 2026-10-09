import { fetchClips } from './api.js';
import { DEFAULT_GEN_OPTS, SAMPLERS, sanitizeGenOpts } from './model/genopts.js';
import { showDialog } from './toast.js';
import { onServerEvent } from './features/events.js';
import { initGeneratePanelForm } from './features/generate/panel.js';
import { getVariationGroups, onHistoryChange, generationMeta } from './features/generate/state.js';
import { toggleAudition, isAuditioning } from './features/generate/audition.js';

/** Tag dictionary for autocomplete and random prompt generation */
const TAG_DICTIONARY = {
  instrument: [
    'Synth Lead', 'Synth Bass', 'Rhodes Piano', 'Grand Piano', 'Pluck', 'Pad',
    'Bell', 'FM Synth', 'Violin', 'Cello', 'Flute', 'Pan Flute', 'Marimba',
    'Electric Guitar', 'Alto Sax', 'Sub Bass', 'Reese Bass', 'Harp', 'Trumpet',
    'Kalimba', 'Vibraphone', 'Acoustic Guitar', 'Church Organ', 'Texture',
    'Digital Piano', 'Supersaw', 'Wavetable Bass', 'Electric Bass', 'Brass',
    'Saxophone', 'Choir', 'Felt Piano', 'Harpsichord', 'Music Box', 'Glockenspiel',
  ],
  timbre: [
    'Warm', 'Bright', 'Dark', 'Soft', 'Crisp', 'Rich', 'Airy', 'Thick',
    'Gritty', 'Smooth', 'Metallic', 'Spacey', 'Vintage', 'Clean', 'Ambient',
    'Wide', 'Tight', 'Deep', 'Analog', 'Punchy', 'Breathy', 'Glassy', 'Fat',
    'Hollow', 'Dreamy', 'Sparkly', 'Present', 'Silky', 'Round', 'Snappy',
  ],
  fx: [
    'Low Reverb', 'Medium Reverb', 'High Reverb', 'Low Delay', 'Medium Delay',
    'High Delay', 'Low Distortion', 'Medium Distortion', 'Phaser', 'Chorus',
  ],
  behavior: [
    'Melody', 'Chord Progression', 'Arp', 'Bassline', 'Rolling', 'Staccato',
    'Slow Speed', 'Medium Speed', 'Fast Speed', 'Simple', 'Complex', 'Triplets', 'Alternating',
  ],
};

/** Flat list of all tags with category labels for autocomplete */
const ALL_TAGS = Object.entries(TAG_DICTIONARY).flatMap(
  ([category, tags]) => tags.map(tag => ({ tag, category }))
);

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

// ── Autocomplete ────────────────────────────────────────────────────────────

/** Autocomplete state */
let acHighlight = 0;
let acVisible = false;
let acFiltered = [];
let acBlurTimeout = null;

/** Get the partial text being typed after the last comma */
function getPartialTag(textarea) {
  const val = textarea.value.substring(0, textarea.selectionStart);
  const lastComma = val.lastIndexOf(',');
  return (lastComma === -1 ? val : val.substring(lastComma + 1)).trim();
}

/** Get tags already used in the prompt */
function getUsedTags(textarea) {
  return textarea.value.split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
}

/** Filter and render autocomplete suggestions */
function updateAutocomplete(textarea) {
  const dropdown = document.getElementById('prompt-autocomplete');
  const partial = getPartialTag(textarea);

  if (partial.length < 1) {
    hideAutocomplete();
    return;
  }

  const used = getUsedTags(textarea);
  const lower = partial.toLowerCase();

  const matches = ALL_TAGS.filter(({ tag }) => {
    if (used.includes(tag.toLowerCase())) return false;
    return tag.toLowerCase().includes(lower);
  });

  matches.sort((a, b) => {
    const aPrefix = a.tag.toLowerCase().startsWith(lower) ? 0 : 1;
    const bPrefix = b.tag.toLowerCase().startsWith(lower) ? 0 : 1;
    if (aPrefix !== bPrefix) return aPrefix - bPrefix;
    return a.tag.localeCompare(b.tag);
  });

  acFiltered = matches.slice(0, 8);

  if (acFiltered.length === 0) {
    hideAutocomplete();
    return;
  }

  acHighlight = 0;
  renderAutocomplete(dropdown);
  dropdown.classList.add('visible');
  acVisible = true;
}

/** Escape text (e.g. a negative prompt from a loaded project) before it goes into innerHTML. */
function escHtml(str) {
  return String(str).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/** Render the filtered suggestions into the dropdown */
function renderAutocomplete(dropdown) {
  dropdown.innerHTML = acFiltered.map((item, i) => `
    <div class="ac-item${i === acHighlight ? ' active' : ''}" data-index="${i}">
      <span class="ac-tag">${item.tag}</span>
      <span class="ac-category ac-cat-${item.category}">${item.category}</span>
    </div>
  `).join('');
}

/** Hide the autocomplete dropdown */
function hideAutocomplete() {
  const dropdown = document.getElementById('prompt-autocomplete');
  if (dropdown) dropdown.classList.remove('visible');
  acVisible = false;
  acFiltered = [];
}

/** Accept the currently highlighted suggestion */
function acceptSuggestion(textarea) {
  if (!acVisible || acFiltered.length === 0) return false;

  const selected = acFiltered[acHighlight];
  if (!selected) return false;

  const val = textarea.value;
  const cursorPos = textarea.selectionStart;
  const beforeCursor = val.substring(0, cursorPos);
  const afterCursor = val.substring(cursorPos);

  const lastComma = beforeCursor.lastIndexOf(',');
  const before = lastComma === -1 ? '' : beforeCursor.substring(0, lastComma + 1) + ' ';
  const newVal = before + selected.tag + ', ' + afterCursor.trimStart();

  textarea.value = newVal;
  const newPos = before.length + selected.tag.length + 2;
  textarea.setSelectionRange(newPos, newPos);

  hideAutocomplete();
  return true;
}

// ── Clip Library ────────────────────────────────────────────────────────────

/** Current clip sort mode (persisted in localStorage) */
let clipSortMode = localStorage.getItem('composer_clip_sort') || 'newest';

/** Format a timestamp to a short relative or absolute string */
function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  const now = Date.now();
  const diff = now - d.getTime();
  if (diff < 60000) return 'just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)}d ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Sort clips based on current mode */
function sortClips(clips) {
  const sorted = [...clips];
  if (clipSortMode === 'newest') {
    sorted.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  } else if (clipSortMode === 'oldest') {
    sorted.sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
  } else {
    sorted.sort((a, b) => a.filename.localeCompare(b.filename));
  }
  return sorted;
}

/** Update the sort button label */
function updateSortLabel() {
  const btn = document.getElementById('btn-clip-sort');
  if (!btn) return;
  const labels = { newest: 'Newest', oldest: 'Oldest', alpha: 'A–Z' };
  btn.textContent = `Sort: ${labels[clipSortMode] || 'Newest'}`;
}

/** Last fetched clips for re-sorting without re-fetch */
let lastClips = [];

/**
 * Fetch all clips from the API and render them as draggable <li> elements.
 */
export async function refreshClipLibrary() {
  subscribeClipEvents();
  const list = document.getElementById('clip-list');
  list.innerHTML = '<li style="color:#888;font-size:11px;padding:6px">Loading...</li>';

  let clips;
  try {
    clips = await fetchClips();
  } catch (err) {
    list.innerHTML = '<li style="color:#e94560;font-size:11px;padding:6px"></li>';
    list.firstChild.textContent = `Error: ${err.message}`; // server text: never as HTML
    return;
  }

  if (!clips || clips.length === 0) {
    list.innerHTML = '<li style="color:#888;font-size:11px;padding:6px">No clips found.</li>';
    lastClips = [];
    return;
  }

  lastClips = clips;
  renderClipList(clips);
}

// ── Clip row hook (features/audio-tools.js adds BPM/key badges) ────────────
let clipRowDecorator = null;

/** fn(li, clip) runs for every rendered library row. Re-renders the current list. */
export function setClipRowDecorator(fn) {
  clipRowDecorator = fn;
  if (lastClips.length > 0) renderClipList(lastClips);
}

// ── Live library updates (Session 1: GET /api/events SSE) ──────────────────
let clipEvents = null;
let clipEventsTimer = null;

/** Refresh the library when the backend reports new or changed clips. Idempotent. */
function subscribeClipEvents() {
  if (clipEvents) return;
  clipEvents = onServerEvent((evt) => {
    if (evt.type !== 'clip_added' && evt.type !== 'clips_changed') return;
    clearTimeout(clipEventsTimer);
    clipEventsTimer = setTimeout(async () => {
      try {
        lastClips = (await fetchClips()) || [];
        renderClipList(lastClips);
      } catch { /* next event or manual refresh will retry */ }
    }, 300);
  });
}
// ── end live library updates ───────────────────────────────────────────────

/** Variation runs from the Generate panel, shown as groups above the other clips. */
function renderVariationGroups(list, clips) {
  const byName = new Map(clips.map((c) => [c.filename, c]));
  const grouped = new Set();
  for (const g of getVariationGroups()) {
    const takes = g.files.filter((f) => byName.has(f));
    if (takes.length < 2) continue;
    takes.forEach((f) => grouped.add(f));

    const head = document.createElement('li');
    head.className = 'clip-group';
    head.draggable = false;
    const title = document.createElement('span');
    title.className = 'clip-group-title';
    title.textContent = `◆ ${g.prompt || 'Variations'} (${takes.length})`;
    title.title = g.label || '';
    const play = document.createElement('button');
    play.className = 'btn-sm';
    play.textContent = isAuditioning(takes) ? '■ Stop' : '▶ Audition';
    play.title = 'Play the takes one after another';
    play.addEventListener('click', () => toggleAudition(takes, { onChange: () => renderClipList(lastClips) }));
    head.append(title, play);
    list.appendChild(head);

    takes.forEach((f, i) => {
      const li = clipItem(byName.get(f), `Take ${i + 1}`);
      li.classList.add('clip-take');
      list.appendChild(li);
    });
  }
  return grouped;
}

/** Render clips into the list (used by both refresh and re-sort) */
function renderClipList(clips) {
  const list = document.getElementById('clip-list');
  list.innerHTML = '';
  const grouped = renderVariationGroups(list, clips);
  sortClips(clips).filter((c) => !grouped.has(c.filename)).forEach((clip) => list.appendChild(clipItem(clip)));
}

/** One draggable library row. */
function clipItem(clip, prefix = '') {
  const li = document.createElement('li');
  li.draggable = true;

  const name = document.createElement('span');
  name.className = 'clip-name';
  name.textContent = prefix ? `${prefix} · ${clip.name || clip.filename}` : (clip.name || clip.filename);
  name.title = clip.filename;
  if (clip.folder) {
    // Session 1: clips live in subfolders (Loops/, One_Shots/, Batch_Generation/...)
    const folder = document.createElement('span');
    folder.className = 'clip-folder';
    folder.textContent = clip.folder;
    folder.style.cssText = 'font-size:9px;opacity:.65;margin-right:4px;padding:0 3px;border:1px solid currentColor;border-radius:3px';
    name.prepend(folder);
  }

  const meta = document.createElement('span');
  meta.className = 'clip-meta';
  const dur = clip.duration != null ? `${Number(clip.duration).toFixed(2)}s` : '';
  const bpm = clip.bpm != null ? ` · ${clip.bpm} BPM` : ''; // analysed BPM shows as a badge instead
  const time = clip.created_at ? ` · ${formatTime(clip.created_at)}` : '';
  meta.textContent = dur + bpm + time;

  li.appendChild(name);
  li.appendChild(meta);

  // Clip meta on drop: MIDI sibling (contract 1 list item) + this browser's generation info.
  const clipMeta = { ...(clip.midi ? { midi: clip.midi } : {}), ...(generationMeta(clip.filename) || {}) };
  li.dataset.clip = JSON.stringify({
    filename: clip.filename,
    duration: clip.duration ?? null,
    bpm: clip.bpm ?? clip.meta?.bpm ?? null,
    key: clip.meta?.key ?? null,
    meta: clipMeta,
  });
  if (clipRowDecorator) {
    try { clipRowDecorator(li, clip); } catch (err) { console.error('clip row decorator failed', err); }
  }

  li.addEventListener('dragstart', (e) => {
    const clipData = JSON.parse(li.dataset.clip);
    e.dataTransfer.setData('application/json', JSON.stringify(clipData));
    e.dataTransfer.effectAllowed = 'copy';
  });

  return li;
}

/** Cycle through sort modes */
export function cycleClipSort() {
  const modes = ['newest', 'oldest', 'alpha'];
  const idx = modes.indexOf(clipSortMode);
  clipSortMode = modes[(idx + 1) % modes.length];
  localStorage.setItem('composer_clip_sort', clipSortMode);
  updateSortLabel();
  if (lastClips.length > 0) renderClipList(lastClips);
}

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

/** Show prompt help dialog */
function showPromptHelp() {
  const html = `
    <div style="font-size:12px;max-width:500px;max-height:400px;overflow-y:auto;line-height:1.5;">
      <h4 style="color:#e94560;margin:0 0 8px">How to Write Prompts</h4>
      <p>Foundation-1 uses <b>tag-based prompts</b>. Combine tags from these categories:</p>

      <h4 style="color:#4dabf7;margin:12px 0 4px">1. Instrument (pick one or two)</h4>
      <p style="color:#aaa">Synth Lead, Synth Bass, Rhodes Piano, Grand Piano, Pluck, Pad, Bell,
      FM Synth, Violin, Cello, Flute, Pan Flute, Marimba, Electric Guitar,
      Saxophone, Alto Sax, Sub Bass, Reese Bass, Harp, Trumpet, Brass,
      Kalimba, Vibraphone, Acoustic Guitar, Church Organ, Choir, Texture...</p>

      <h4 style="color:#4dabf7;margin:12px 0 4px">2. Timbre (1-3 descriptors)</h4>
      <p style="color:#aaa">Warm, Bright, Dark, Soft, Crisp, Rich, Airy, Thick, Gritty, Smooth,
      Metallic, Spacey, Vintage, Clean, Ambient, Wide, Tight, Deep, Analog,
      Punchy, Breathy, Glassy, Fat, Hollow, Dreamy, Sparkly...</p>

      <h4 style="color:#4dabf7;margin:12px 0 4px">3. FX (optional)</h4>
      <p style="color:#aaa">Low/Medium/High Reverb, Low/Medium/High Delay,
      Ping Pong Delay, Low/Medium/High Distortion, Phaser, Chorus, Flanger...</p>

      <h4 style="color:#4dabf7;margin:12px 0 4px">4. Musical Behavior (optional)</h4>
      <p style="color:#aaa">Melody, Chord Progression, Arp, Bassline, Rolling, Staccato,
      Legato, Slow/Medium/Fast Speed, Simple, Complex, Triplets, Alternating...</p>

      <h4 style="color:#e94560;margin:12px 0 8px">Example Prompts</h4>
      <p style="color:#ccc;background:#111;padding:6px;border-radius:4px;font-family:monospace;font-size:11px">
        Rhodes Piano, Warm, Rich, Vintage, Medium Reverb, Chord Progression, Slow Speed
      </p>
      <p style="color:#ccc;background:#111;padding:6px;border-radius:4px;font-family:monospace;font-size:11px;margin-top:4px">
        Sub Bass, Gritty, Dark, Thick, Bassline, 303, Acid
      </p>
      <p style="color:#ccc;background:#111;padding:6px;border-radius:4px;font-family:monospace;font-size:11px;margin-top:4px">
        Kalimba, Sparkly, Bright, Airy, Medium Reverb, Arp, Fast Speed
      </p>

      <h4 style="color:#4dabf7;margin:12px 0 4px">Tips</h4>
      <ul style="color:#aaa;padding-left:16px">
        <li>BPM, Bars, Key are set automatically from project settings</li>
        <li>Start simple (instrument + 2-3 timbre tags), add more if needed</li>
        <li>Seed = -1 means random. Set a specific seed to reproduce results</li>
        <li>More steps = better quality but slower (75-150 is good)</li>
        <li>CFG scale controls how closely it follows the prompt (5-9 works well)</li>
      </ul>
    </div>
  `;

  showDialog('Prompt Guide', html, [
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
        <span class="info-toggle" id="info-toggle-btn">${toggleLabel}</span>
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
        <span style="color:#666;font-size:10px">Settings</span>
        <span class="info-toggle" id="info-toggle-btn">${toggleLabel}</span>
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
  const { summaryMode, ...opts } = advancedOpts;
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
  // Options button
  const optsBtn = document.getElementById('btn-gen-options');
  if (optsBtn) optsBtn.addEventListener('click', showOptionsModal);

  // Help button
  const helpBtn = document.getElementById('btn-gen-help');
  if (helpBtn) helpBtn.addEventListener('click', showPromptHelp);

  // Random prompt button
  const randBtn = document.getElementById('btn-random-prompt');
  if (randBtn) {
    randBtn.addEventListener('click', () => {
      const prompt = generateRandomPrompt();
      document.getElementById('gen-prompt').value = prompt;
    });
  }

  // Autocomplete
  const promptTextarea = document.getElementById('gen-prompt');
  const acDropdown = document.getElementById('prompt-autocomplete');

  promptTextarea.addEventListener('input', () => {
    updateAutocomplete(promptTextarea);
  });

  promptTextarea.addEventListener('keydown', (e) => {
    if (!acVisible) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      acHighlight = (acHighlight + 1) % acFiltered.length;
      renderAutocomplete(acDropdown);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      acHighlight = (acHighlight - 1 + acFiltered.length) % acFiltered.length;
      renderAutocomplete(acDropdown);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      if (acceptSuggestion(promptTextarea)) {
        e.preventDefault();
      }
    } else if (e.key === 'Escape') {
      hideAutocomplete();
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
    if (item) {
      acHighlight = parseInt(item.dataset.index, 10);
      renderAutocomplete(acDropdown);
    }
  });

  // Initial summary
  updateSummary();

  // Generator/mode selectors, schema form, jobs and history (features/generate/panel.js)
  initGeneratePanelForm({ projectState, getOptions: getGenOpts });
  onHistoryChange(() => { if (lastClips.length) renderClipList(lastClips); });
}

// ── Random Prompt ───────────────────────────────────────────────────────────

/** Generate a random prompt combining instrument + timbre + optional FX */
function generateRandomPrompt() {
  const fx = [...TAG_DICTIONARY.fx, '', '', '', ''];
  const behaviors = [...TAG_DICTIONARY.behavior, '', '', ''];

  const pick = (arr, n) => {
    const shuffled = [...arr].sort(() => Math.random() - 0.5);
    return shuffled.slice(0, n).filter(Boolean);
  };

  const parts = [
    ...pick(TAG_DICTIONARY.instrument, 1),
    ...pick(TAG_DICTIONARY.timbre, 2 + Math.floor(Math.random() * 2)),
    ...pick(fx, 1),
    ...pick(behaviors, 1),
  ];

  return parts.filter(Boolean).join(', ');
}
