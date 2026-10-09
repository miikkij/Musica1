/**
 * Generation (sampler) options: defaults and validation. Projects, autosaves and
 * localStorage are untrusted input, so every value is type- and range-checked here
 * before the Options dialog or the settings summary ever sees it.
 */

export const SAMPLERS = ['dpmpp-2m-sde', 'dpmpp-3m-sde', 'k-heun', 'k-lms', 'k-dpmpp-2s-ancestral', 'k-dpm-2', 'k-dpm-fast'];
export const SUMMARY_MODES = ['simple', 'advanced'];
export const MAX_NEGATIVE_PROMPT = 1000;

export const DEFAULT_GEN_OPTS = Object.freeze({
  seed: -1,
  steps: 100,
  cfg_scale: 7.0,
  sampler_type: 'dpmpp-3m-sde',
  sigma_min: 0.03,
  sigma_max: 500.0,
  cfg_rescale: 0.0,
  negative_prompt: '',
  summaryMode: 'simple',
});

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

const RULES = {
  seed: (v) => (isNum(v) && v >= -1 && v <= 2 ** 32 ? Math.round(v) : undefined),
  steps: (v) => (isNum(v) && v >= 1 ? Math.min(500, Math.round(v)) : undefined),
  cfg_scale: (v) => (isNum(v) && v >= 0 && v <= 50 ? v : undefined),
  sampler_type: (v) => (SAMPLERS.includes(v) ? v : undefined),
  sigma_min: (v) => (isNum(v) && v >= 0 && v <= 10 ? v : undefined),
  sigma_max: (v) => (isNum(v) && v > 0 && v <= 1000 ? v : undefined),
  cfg_rescale: (v) => (isNum(v) && v >= 0 && v <= 1 ? v : undefined),
  negative_prompt: (v) => (typeof v === 'string' ? v.slice(0, MAX_NEGATIVE_PROMPT) : undefined),
  summaryMode: (v) => (SUMMARY_MODES.includes(v) ? v : undefined),
};

/**
 * Validated options: each known key from `raw` if valid, else from `base`, else the
 * default. Unknown keys are dropped.
 */
export function sanitizeGenOpts(raw, base = DEFAULT_GEN_OPTS) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const [key, rule] of Object.entries(RULES)) {
    const fromRaw = key in src ? rule(src[key]) : undefined;
    const fromBase = base && key in base ? rule(base[key]) : undefined;
    out[key] = fromRaw ?? fromBase ?? DEFAULT_GEN_OPTS[key];
  }
  return out;
}
