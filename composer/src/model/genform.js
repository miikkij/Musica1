/**
 * Generate panel form logic (pure, no DOM): which modes a generator offers, which
 * schema fields a mode shows, and how form values plus project settings become
 * the `params` of POST /api/generate.
 *
 * Schema = generator.params_schema (JSON schema) with UI hints on properties:
 *   x-modes:   modes the field applies to (default: all)
 *   x-advanced: shown under "More"
 *   x-project: filled from the project ("bpm" | "key" | "timeSignature"), not shown
 *   x-widget:  "prompt" (the main textarea), "options" (the Options dialog),
 *              "clip" (a clip picker), "textarea", "hidden" (filled by timeline actions)
 */

/** Modes the Generate panel offers; the others need source audio (timeline actions). */
export const PANEL_MODES = ['loop', 'oneshot', 'variations', 'song'];
export const MODE_LABELS = {
  loop: 'Loop',
  oneshot: 'One-shot',
  variations: 'Variations',
  song: 'Full song',
  repaint: 'Regenerate region',
  extend: 'Extend',
  add_part: 'Add part',
  extract_stem: 'Extract stem',
};

export function panelModes(generator) {
  const caps = new Set(generator?.capabilities || []);
  return PANEL_MODES.filter((m) => caps.has(m));
}

/** The mode to show when the remembered one doesn't apply: one take before Variations. */
export function defaultMode(modes) {
  return (modes || []).find((m) => m !== 'variations') || (modes || [])[0] || null;
}

export const DEFAULT_PROMPT_PLACEHOLDER = 'Enter prompt... (e.g. Rhodes Piano, Warm, Rich, Chord Progression)';

/** The prompt box's example: the generator's own prompt description, else the default. */
export function promptPlaceholder(generator) {
  const props = generator?.params_schema?.properties || {};
  const prompt = Object.values(props).find((p) => p['x-widget'] === 'prompt');
  const text = String(prompt?.description || '').trim();
  return text ? `Enter prompt... (${text})` : DEFAULT_PROMPT_PLACEHOLDER;
}

/**
 * Generators for the <select>, each with a label. An unavailable one stays selectable
 * when the panel can start it (`controls`, e.g. ACE Music's Start button).
 */
export function generatorOptions(generators) {
  return [...(generators || [])]
    .filter((g) => panelModes(g).length > 0)
    .map((g) => {
      const controllable = Array.isArray(g.controls) && g.controls.length > 0;
      return {
        id: g.id,
        label: g.available ? g.name : `${g.name} (${controllable ? 'not ready' : 'unavailable'})`,
        disabled: !g.available && !controllable,
        title: g.available ? '' : g.reason || 'Unavailable',
      };
    });
}

/**
 * The generator the panel shows: the saved choice while it is listed (even unavailable),
 * else the first available one, else the first selectable one (e.g. ACE Music, which the
 * panel can start), else null.
 */
export function pickGenerator(generators, savedId) {
  const opts = generatorOptions(generators);
  if (savedId && opts.some((o) => o.id === savedId)) return savedId;
  const available = new Set((generators || []).filter((g) => g.available).map((g) => g.id));
  return (opts.find((o) => available.has(o.id)) || opts.find((o) => !o.disabled) || opts[0])?.id || null;
}

function appliesTo(prop, mode) {
  const modes = prop['x-modes'];
  return !Array.isArray(modes) || modes.includes(mode);
}

/**
 * Fields the panel renders for `mode`: [{name, ...prop}] in schema order, without
 * the prompt, Options-dialog and project-derived fields.
 */
export function fieldsFor(schema, mode) {
  const props = schema?.properties || {};
  return Object.entries(props)
    .filter(([, p]) => appliesTo(p, mode))
    .filter(([, p]) => !p['x-project'] && !['prompt', 'options', 'hidden'].includes(p['x-widget']))
    .map(([name, p]) => ({ name, ...p }));
}

/** Does this generator use the Options dialog (sampler settings)? */
export function usesOptionsDialog(schema) {
  return Object.values(schema?.properties || {}).some((p) => p['x-widget'] === 'options');
}

export function defaultValue(prop) {
  if ('default' in prop) return prop.default;
  if (Array.isArray(prop.enum) && prop.enum.length) return prop.enum[0];
  if (prop.type === 'boolean') return false;
  return '';
}

/** Turn a raw form value (string from an <input>, bool from a checkbox) into the field's type. */
export function coerce(prop, raw) {
  if (raw === undefined || raw === null) return null;
  switch (prop.type) {
    case 'boolean':
      return raw === true || raw === 'true' || raw === 'on';
    case 'integer': {
      if (raw === '') return null;
      const n = Number(raw);
      return Number.isFinite(n) ? Math.round(n) : null;
    }
    case 'number': {
      if (raw === '') return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    }
    default:
      return String(raw);
  }
}

/** Project value for an x-project field. `project` = {bpm, keyNote, keyScale, timeSignature}. */
export function projectValue(kind, project) {
  if (kind === 'bpm') return project?.bpm ?? null;
  // No project key: send none (RC Gradio then uses its own default, ACE-Step picks freely).
  if (kind === 'key') return project?.keyNote ? `${project.keyNote} ${project.keyScale || 'minor'}` : null;
  if (kind === 'timeSignature') {
    const ts = project?.timeSignature;
    return Array.isArray(ts) ? `${ts[0]}/${ts[1]}` : null;
  }
  return null;
}

/**
 * Build the POST /api/generate body.
 * @param {object} generator   entry from GET /api/generators
 * @param {string} mode
 * @param {object} values      field name -> raw form value (prompt included)
 * @param {object} project     {bpm, keyNote, keyScale, timeSignature}
 * @param {object} options     Options-dialog values (seed, steps, ...); only schema keys are sent
 * @returns {{body: object, errors: string[]}}
 */
export function buildRequest(generator, mode, values, project, options = {}) {
  const schema = generator?.params_schema || {};
  const props = schema.properties || {};
  const params = {};
  const errors = [];

  for (const [name, prop] of Object.entries(props)) {
    if (!appliesTo(prop, mode)) continue;
    let value;
    if (prop['x-project']) {
      value = projectValue(prop['x-project'], project);
    } else if (prop['x-widget'] === 'options') {
      if (!(name in options)) continue;
      value = options[name];
    } else {
      if (!(name in values)) continue;
      value = coerce(prop, values[name]);
    }
    if (value === null || value === undefined || value === '') continue;
    if (Array.isArray(prop.enum) && !prop.enum.map(String).includes(String(value))) {
      const what = prop['x-project'] ? `Project ${prop.title || name}` : (prop.title || name);
      errors.push(`${what} ${value} isn't supported by ${generator.name}; allowed: ${prop.enum.join(', ')}`);
      continue;
    }
    if (typeof value === 'number') {
      if (prop.minimum != null && value < prop.minimum) errors.push(`${prop.title || name} must be ≥ ${prop.minimum}`);
      if (prop.maximum != null && value > prop.maximum) errors.push(`${prop.title || name} must be ≤ ${prop.maximum}`);
    }
    params[name] = value;
  }

  for (const name of schema.required || []) {
    if (params[name] === undefined || params[name] === '') errors.push(`${props[name]?.title || name} is required`);
  }

  const body = { generator: generator.id, mode, params };
  if ('count' in params) {
    body.count = params.count;
    delete params.count;
  }
  return { body, errors };
}

/**
 * Credits the Generate panel must show ({text, url, prefix}): those of the selected
 * generator and of every available one (a model licence, e.g. ACE Music's, asks for the
 * link on the screen where music is made). Only https links; one entry per url.
 */
export function attributionsFor(generators, selectedId) {
  const out = [];
  const seen = new Set();
  for (const g of generators || []) {
    const a = g?.attribution;
    if (!a || !(g.available || g.id === selectedId)) continue;
    const url = String(a.url || '');
    const text = String(a.text || '').trim();
    if (!/^https:\/\/[^\s"'<>]+$/.test(url) || !text || seen.has(url)) continue;
    seen.add(url);
    out.push({ text, url, prefix: String(a.prefix || '').trim() });
  }
  return out;
}

/**
 * The service row under the generator selector, for a generator with `controls`
 * (ACE Music): {text, action, label, title} or null. `action` is 'start' | 'stop' | null.
 */
export function serviceControl(generator) {
  if (!generator || !Array.isArray(generator.controls)) return null;
  const can = new Set(generator.controls);
  const name = generator.name || generator.id;
  switch (generator.state) {
    case 'ready':
      return can.has('stop')
        ? { text: 'Running', action: 'stop', label: 'Stop', title: `Stop ${name} and free its GPU memory` }
        : { text: 'Running', action: null };
    case 'starting':
    case 'warming':
      return { text: 'Loading models…', action: can.has('stop') ? 'stop' : null, label: 'Stop',
        title: `Stop ${name}` };
    case 'stopping':
      return { text: 'Stopping…', action: null };
    case 'cold':
      return { text: 'Models not loaded', action: can.has('start') ? 'start' : null, label: 'Start',
        title: `Load ${name}'s models` };
    case 'failed':
      return { text: 'Failed to load', action: can.has('stop') ? 'stop' : null, label: 'Stop', title: `Stop ${name}` };
    default:
      return can.has('start')
        ? { text: 'Not running', action: 'start', label: 'Start', title: `Start ${name} (loading takes 1-4 min)` }
        : null;
  }
}

/** A short label for a job in the history list / job widget. */
export function jobLabel(generator, mode, prompt) {
  const p = String(prompt || '').trim();
  const short = p.length > 28 ? `${p.slice(0, 28)}…` : p;
  return `${MODE_LABELS[mode] || mode}${short ? `: ${short}` : ''}${generator ? ` (${generator.name})` : ''}`;
}

/** Same generator list (ids, availability, reasons, schemas)? Used to skip no-op refreshes. */
export function generatorsEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Identity of the rendered form: rebuild the fields only when this changes. */
export function fieldsKey(generator, mode) {
  if (!generator) return '';
  return JSON.stringify([generator.id, mode, generator.params_schema || {}]);
}

/**
 * The project tempo isn't one the generator accepts for `mode` (e.g. Foundation-1 only
 * knows 100/110/120/128/130/140/150): {requested, nearest, allowed}, else null.
 * Ties go to the lower tempo.
 */
export function tempoMismatch(generator, mode, project) {
  const props = generator?.params_schema?.properties || {};
  const prop = Object.values(props).find((p) => p['x-project'] === 'bpm' && appliesTo(p, mode));
  const bpm = project?.bpm;
  if (!prop || !Array.isArray(prop.enum) || !prop.enum.length || !(bpm > 0)) return null;
  const allowed = prop.enum.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (allowed.includes(bpm)) return null;
  let nearest = allowed[0];
  for (const v of allowed) if (Math.abs(v - bpm) < Math.abs(nearest - bpm)) nearest = v;
  return { requested: bpm, nearest, allowed };
}

/**
 * Generate into the loop region: how the Generate panel's request changes so N takes fit
 * the region. Variations mode with `count` takes; a `bars` choice (the smallest allowed
 * that covers the region, else the largest) or a `duration` in seconds (the region,
 * within the field's limits). Generators without Variations can't do it.
 * @returns {{mode: 'variations', values: object} | {error: string}}
 */
export function regionRequest(generator, regionSeconds, barSeconds, count) {
  if (!panelModes(generator).includes('variations')) {
    return { error: `${generator?.name || 'This generator'} can't make variations: pick one that can (RC Gradio, ACE Music)` };
  }
  const props = generator.params_schema?.properties || {};
  const values = {};
  const c = props.count || {};
  values.count = Math.max(c.minimum ?? 2, Math.min(c.maximum ?? 8, Math.round(count)));
  if (props.bars && appliesTo(props.bars, 'variations')) {
    const want = regionSeconds / barSeconds;
    const choices = (props.bars.enum || []).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    if (choices.length) values.bars = choices.find((b) => b >= want - 0.01) ?? choices[choices.length - 1];
    else values.bars = Math.max(1, Math.ceil(want - 0.01));
  }
  if (props.duration && appliesTo(props.duration, 'variations')) {
    const d = props.duration;
    values.duration = Math.max(d.minimum ?? 1, Math.min(d.maximum ?? 600, Math.ceil(regionSeconds)));
  }
  return { mode: 'variations', values };
}
