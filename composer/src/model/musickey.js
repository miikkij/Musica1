/**
 * Musical key and tempo helpers for clip badges (pure, no DOM).
 * Keys are strings like "A minor" / "F# major" (clip meta.key, analysis output) or
 * the project's keyNote + keyScale ("C", "minor").
 */

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS = { Db: 'C#', Eb: 'D#', Gb: 'F#', Ab: 'G#', Bb: 'A#', Cb: 'B', Fb: 'E' };

/** "A minor" | "Am" | "F#" | "Eb major" -> {tonic: 0..11, scale: 'major'|'minor'} or null. */
export function parseKey(key) {
  if (typeof key !== 'string') return null;
  const m = key.trim().match(/^([A-Ga-g])([#b]?)\s*(m(?:in(?:or)?)?|maj(?:or)?)?$/);
  if (!m) return null;
  let name = m[1].toUpperCase() + (m[2] || '');
  name = FLATS[name] || name;
  const tonic = NOTE_NAMES.indexOf(name);
  if (tonic === -1) return null;
  const scale = m[3] && m[3].startsWith('m') && !m[3].startsWith('maj') ? 'minor' : 'major';
  return { tonic, scale };
}

export function formatKey({ tonic, scale }) {
  return `${NOTE_NAMES[((tonic % 12) + 12) % 12]} ${scale}`;
}

/** Badge form: "Am", "F#". */
export function shortKey(key) {
  const k = typeof key === 'string' ? parseKey(key) : key;
  if (!k) return '';
  return NOTE_NAMES[k.tonic] + (k.scale === 'minor' ? 'm' : '');
}

/** Index of the major key sharing this key's pitch set (relative major/minor are equal). */
function pitchSet(k) {
  return k.scale === 'minor' ? (k.tonic + 3) % 12 : k.tonic;
}

/**
 * True when two keys share a pitch set (same key or relative major/minor), or when
 * either is unknown (nothing to warn about).
 */
export function keysCompatible(a, b) {
  const ka = typeof a === 'string' ? parseKey(a) : a;
  const kb = typeof b === 'string' ? parseKey(b) : b;
  if (!ka || !kb) return true;
  return pitchSet(ka) === pitchSet(kb);
}

export function transposeKey(key, semitones) {
  const k = parseKey(key);
  if (!k) return key ?? null;
  return formatKey({ tonic: k.tonic + semitones, scale: k.scale });
}

/** True when the clip tempo differs from the project tempo by more than `tolerance` BPM. */
export function bpmMismatch(clipBpm, projectBpm, tolerance = 0.5) {
  if (!(clipBpm > 0) || !(projectBpm > 0)) return false;
  return Math.abs(clipBpm - projectBpm) > tolerance;
}

export function formatBpm(bpm) {
  if (!(bpm > 0)) return '';
  return Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(1);
}

/**
 * Badge model for a clip: text pieces and whether each one clashes with the project.
 * `minKeyConfidence` hides the key clash for weak key estimates (atonal material).
 */
export function clipBadge(meta, { projectBpm, projectKey, minKeyConfidence = 0.5 } = {}) {
  if (!meta) return null;
  const bpm = meta.bpm > 0 ? meta.bpm : null;
  const key = parseKey(meta.key) ? meta.key : null;
  if (!bpm && !key) return null;
  const confident = !(meta.keyConfidence < minKeyConfidence);
  return {
    bpmText: bpm ? formatBpm(bpm) : '',
    keyText: key ? shortKey(key) : '',
    bpmWarn: bpm ? bpmMismatch(bpm, projectBpm) : false,
    keyWarn: key && confident ? !keysCompatible(key, projectKey) : false,
  };
}

/** The project key for comparisons ("A minor"), or null when the project has no key set. */
export function projectKey(keyNote, keyScale) {
  return keyNote ? `${keyNote} ${keyScale || 'minor'}` : null;
}
