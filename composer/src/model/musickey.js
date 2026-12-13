/**
 * Musical key and tempo helpers for clip badges (pure, no DOM).
 * Keys are strings like "A minor" / "F# major" (clip meta.key, analysis output) or
 * the project's keyNote + keyScale ("C", "minor").
 */

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
// Conventional spelling: flat keys are F, Bb, Eb, Ab, Db, Gb major and D, G, C, F, Bb, Eb minor.
const FLAT_MAJOR = new Set([5, 10, 3, 8, 1, 6]);
const FLAT_MINOR = new Set([2, 7, 0, 5, 10, 3]);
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

/** Tonic as musicians spell it in that key: Eb major, C# minor, Bb minor, F# minor, Gb major. */
export function tonicName(tonic, scale) {
  const t = ((tonic % 12) + 12) % 12;
  const flat = scale === 'minor' ? FLAT_MINOR.has(t) : FLAT_MAJOR.has(t);
  return (flat ? FLAT_NAMES : NOTE_NAMES)[t];
}

/** Display form of a key, conventionally spelled: "D# major" -> "Eb major". '' when unknown. */
export function spellKey(key) {
  const k = typeof key === 'string' ? parseKey(key) : key;
  if (!k) return '';
  return `${tonicName(k.tonic, k.scale)} ${k.scale}`;
}

/** Badge form, conventionally spelled: "Am", "Eb", "F#m", "Bbm". */
export function shortKey(key) {
  const k = typeof key === 'string' ? parseKey(key) : key;
  if (!k) return '';
  return tonicName(k.tonic, k.scale) + (k.scale === 'minor' ? 'm' : '');
}

/**
 * Key badge tooltip: "Key: Eb major (detected, confidence 0.82)" or
 * "Key: F minor (set by hand)". '' without a key. `meta` = clip meta / list meta.
 */
export function keyDescription(meta) {
  if (!parseKey(meta?.key)) return '';
  if (meta.keySource === 'manual') return `Key: ${spellKey(meta.key)} (set by hand)`;
  if (meta.keySource === 'generator') return `Key: ${spellKey(meta.key)} (from the generator)`;
  const conf = Number.isFinite(meta.keyConfidence) ? `, confidence ${meta.keyConfidence.toFixed(2)}` : '';
  return `Key: ${spellKey(meta.key)} (detected${conf})`;
}

// ── Manual key correction (the key badge dialog) ────────────────────────────

export const AUTO_KEY_CHOICE = 'Auto (use the detected key)';
const CURRENT_MARK = ' ✓';

/**
 * Options for the key correction dialog: "Auto" first, then all 24 keys in conventional
 * spelling (by tonic, major before minor); the clip's current key is marked with ✓.
 */
export function keyChoices(currentKey = null) {
  const current = spellKey(currentKey);
  const out = [AUTO_KEY_CHOICE];
  for (let t = 0; t < 12; t++) {
    for (const scale of ['major', 'minor']) {
      const label = `${tonicName(t, scale)} ${scale}`;
      out.push(label === current ? label + CURRENT_MARK : label);
    }
  }
  return out;
}

/**
 * A picked dialog option -> {auto: true} | {key, scale} with the backend's sharp key name
 * ("Eb minor" -> {key: "D#", scale: "minor"}) | null for anything else.
 */
export function parseKeyChoice(choice) {
  if (typeof choice !== 'string') return null;
  if (choice === AUTO_KEY_CHOICE) return { auto: true };
  const label = choice.endsWith(CURRENT_MARK) ? choice.slice(0, -CURRENT_MARK.length) : choice;
  if (!/ (major|minor)$/.test(label)) return null;
  const k = parseKey(label);
  return k ? { key: NOTE_NAMES[k.tonic], scale: k.scale } : null;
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

/**
 * Key state of every file on the timeline: Map(filename -> {key, manual}) from clip meta
 * (a key correction updates every clip of the file in one commit, so the first clip wins).
 */
export function clipKeyStates(tracks) {
  const out = new Map();
  for (const t of tracks || []) {
    for (const c of t.clips || []) {
      if (!c.filename || out.has(c.filename)) continue;
      out.set(c.filename, { key: c.meta?.key || null, manual: c.meta?.keySource === 'manual' });
    }
  }
  return out;
}

/**
 * Server overrides to re-post after undo/redo replaced the document (`before` -> `after`,
 * both from clipKeyStates): for every file on the timeline in both whose key or manual flag
 * changed, {filename, key, scale} for POST /api/analyze/override (key null = back to the
 * detected key). The server override is the source of truth for the library and analysis,
 * so undoing "Set clip key" undoes it there too.
 */
export function keyOverrideResync(before, after) {
  const out = [];
  for (const [filename, now] of after) {
    const was = before.get(filename);
    if (!was || (was.key === now.key && was.manual === now.manual)) continue;
    const k = now.manual ? parseKey(now.key) : null;
    out.push(k ? { filename, key: NOTE_NAMES[k.tonic], scale: k.scale } : { filename, key: null, scale: null });
  }
  return out;
}
