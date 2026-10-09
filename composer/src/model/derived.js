/**
 * Derived clips (tempo-matched / transposed renders), pure logic.
 *
 * A derived clip remembers where it came from in its meta, so the next change is
 * rendered again from the original file instead of stacking processing artefacts:
 *   meta.derivedFrom  original file (contract-1 path)
 *   meta.sourceBpm    tempo of the original file (null when unknown)
 *   meta.semitones    total transposition applied to the original
 *   meta.bpm          tempo of the current render
 */

const EPS = 1e-6;

/**
 * Plan a render of `clip` at `targetBpm` (null = keep tempo) and total `semitones`.
 * @returns {{source: string, sourceBpm: number|null, targetBpm: number|null, semitones: number,
 *            ratio: number, identity: boolean, meta: Object}}
 *   ratio: time scale from the clip as it is now to the new render (offset/length multiply by it).
 *   identity: the original file can be used as is.
 */
export function planRender(clip, { currentBpm = null, targetBpm = null, semitones = 0 } = {}) {
  const meta = clip.meta || {};
  const source = meta.derivedFrom || clip.filename;
  const sourceBpm = meta.derivedFrom ? (meta.sourceBpm ?? null) : (currentBpm ?? meta.bpm ?? null);
  const nowBpm = currentBpm ?? meta.bpm ?? sourceBpm;
  const target = targetBpm ?? nowBpm ?? null;
  const ratio = nowBpm > 0 && target > 0 ? nowBpm / target : 1;
  const tempoChanged = sourceBpm > 0 && target > 0 && Math.abs(target - sourceBpm) > EPS;
  const identity = !tempoChanged && !semitones;
  return {
    source,
    sourceBpm: sourceBpm > 0 ? sourceBpm : null,
    targetBpm: target > 0 ? target : null,
    semitones,
    ratio,
    identity,
    meta: identity
      ? { derivedFrom: null, sourceBpm: null, semitones: null, ...(sourceBpm > 0 ? { bpm: sourceBpm } : {}) }
      : { derivedFrom: source, sourceBpm: sourceBpm > 0 ? sourceBpm : null, semitones, ...(target > 0 ? { bpm: target } : {}) },
  };
}

/**
 * New offset/duration after the audio was re-rendered `ratio` times as long.
 * A clip that played to the end of its old file keeps playing to the end of the new one.
 * @param {{offset?: number, duration: number}} clip
 * @param {number} ratio
 * @param {number} newFileDuration  seconds
 * @param {number|null} oldFileDuration  seconds (null when unknown)
 */
export function rescaleClip(clip, ratio, newFileDuration, oldFileDuration = null) {
  const offset = Math.max(0, (clip.offset || 0) * ratio);
  const available = Math.max(0, newFileDuration - offset);
  const playedToEnd = oldFileDuration != null
    && Math.abs((oldFileDuration - (clip.offset || 0)) - clip.duration) < 0.01;
  const duration = playedToEnd ? available : Math.min(available, clip.duration * ratio);
  if (!(clip.phase > 0)) return { offset, duration };
  // A clip starting mid-loop keeps starting at the same musical point.
  return { offset, duration, phase: Math.min(clip.phase * ratio, Math.max(0, duration - 1e-6)) };
}
