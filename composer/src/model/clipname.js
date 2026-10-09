/**
 * Short human names for clips (pure, no DOM). Used by the library rows, the Generate
 * panel's results and the timeline clip labels.
 *
 * Generated file names carry the whole prompt plus musical metadata, e.g.
 * "Loops/20261009_181953_rhodes_piano_warm_a343ff7d.wav" or
 * "Reese_Bass_Dark_Deep_Thick_Low_Distortion_Bassline_F_minor_8_bars_128BPM_-1_1.wav";
 * displayName() turns them into "Rhodes Piano Warm" / "Reese Bass Dark Deep Thick".
 */

export const MAX_WORDS = 5;

const STOP_WORDS = new Set(['a', 'an', 'and', 'the', 'with', 'of', 'in', 'on', 'for', 'to', 'only', 'or']);
const NOTE_RE = /^[A-Ga-g](#|b|sharp|flat)?$/;
const SCALE_RE = /^(maj|major|min|minor|dorian|mixolydian|lydian|phrygian|locrian|aeolian|ionian)$/i;
const BARS_RE = /^bars?$/i;
const BPM_RE = /^bpm$/i;
const NUM_RE = /^\d+(\.\d+)?$/;

/** Last path segment, with its extension ("Loops/x.wav" -> "x.wav"). */
export function fullName(filename) {
  const s = String(filename ?? '');
  return s.split(/[\\/]/).pop() || s;
}

function stripExtension(name) {
  return name.replace(/\.[A-Za-z0-9]{2,4}$/, '');
}

/**
 * Drop musical metadata and generator noise from a token list (already split on "_" or
 * whitespace): "F minor", "8 bars", "128BPM", "120 BPM", "-1", stretch suffixes.
 */
function dropMetadata(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const next = tokens[i + 1] ?? '';
    if (NOTE_RE.test(t) && SCALE_RE.test(next)) { i++; continue; }           // F minor, C_major
    if (NUM_RE.test(t) && (BARS_RE.test(next) || BPM_RE.test(next))) { i++; continue; } // 8 bars, 120 BPM
    if (/^\d+(\.\d+)?bpm$/i.test(t)) continue;                                  // 128BPM, 125.5bpm
    if (/^\d+bars?$/i.test(t)) continue;                                        // 8bars
    if (/^-\d+$/.test(t)) continue;                                             // -1 (random seed)
    if (/^from\d+(\.\d+)?$/i.test(t)) continue;                                 // stretch: _from128
    if (/^[+-]?\d+st$/i.test(t)) continue;                                      // stretch: _+3st
    out.push(t);
  }
  return out;
}

function titleCase(word) {
  return word ? word[0].toUpperCase() + word.slice(1) : word;
}

/** Tokens -> at most MAX_WORDS title-cased words, stop words and punctuation removed. */
function finish(tokens) {
  const words = tokens
    .flatMap((t) => t.split('-'))
    .map((t) => t.replace(/[^\p{L}\p{N}#'+&]/gu, ''))
    .filter((t) => t && !STOP_WORDS.has(t.toLowerCase()));
  return words.slice(0, MAX_WORDS).map(titleCase).join(' ');
}

/** "Rhodes Piano, Warm, Rich, Vintage, Medium Reverb" -> "Rhodes Piano Warm Rich Vintage". */
function nameFromPrompt(prompt) {
  const tokens = String(prompt).split(/[\s,;/|]+/).filter(Boolean);
  return finish(dropMetadata(tokens));
}

function nameFromFile(filename) {
  const path = String(filename ?? '').replace(/\\/g, '/');
  const stretched = /^Stretched\//i.test(path);
  let base = stripExtension(fullName(path));
  base = base.replace(/^\d{8}_\d{6}_/, '');            // ACE / RC v1.4 timestamp prefix
  base = base.replace(/_basic_pitch$/i, '');            // MIDI sibling naming
  if (stretched) {                                     // services/stretch.py output suffixes
    base = base.replace(/(_\d+(?:\.\d+)?bpm_from\d+(?:\.\d+)?)?(_[+-]?\d+st)?(_lr)?(_pad)?$/i, '');
  }
  // Trailing duplicate counters and the random-seed marker: _-1, _-1_1, _1, _2
  for (let prev = null; prev !== base;) {
    prev = base;
    base = base.replace(/_-1$/, '').replace(/_\d{1,2}$/, '')
      .replace(/_[0-9a-f]{8}$/i, '');                   // RC v1.4 hash suffix
  }
  const tokens = base.split(/[_\s]+/).filter(Boolean);
  return finish(dropMetadata(tokens));
}

/**
 * Short human name of a clip: a cleaned `meta.prompt` when known (first words), else the
 * cleaned file name. Never empty: falls back to the basename without extension.
 * @param {string} filename  contract-1 path ("Loops/x.wav")
 * @param {{prompt?: string}} [meta]
 */
export function displayName(filename, meta = {}) {
  const prompt = meta && typeof meta.prompt === 'string' ? meta.prompt.trim() : '';
  if (prompt) {
    const fromPrompt = nameFromPrompt(prompt);
    if (fromPrompt) return fromPrompt;
  }
  const fromFile = nameFromFile(filename);
  if (fromFile) return fromFile;
  return stripExtension(fullName(filename)) || fullName(filename) || 'Clip';
}
