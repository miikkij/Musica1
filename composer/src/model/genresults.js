/**
 * Generate panel results (pure): the last finished generations shown under the
 * Generate button, and the request to re-run one ("Again (same seed)" / "New seed").
 *
 * Works on generation history entries (model/genhistory.js); entries recorded by the
 * panel carry `request`, the POST /api/generate body that started them.
 */

export const MAX_RESULTS = 6;

/** Finished entries with takes, newest first, newer than `clearedAt` (ms), at most `max`. */
export function recentResults(history, { clearedAt = 0, max = MAX_RESULTS } = {}) {
  return (history || [])
    .filter((e) => e && e.state === 'done' && Array.isArray(e.files) && e.files.length > 0 && (e.created || 0) > clearedAt)
    .slice(0, max);
}

const isSeed = (v) => Number.isInteger(v) && v >= 0;

/** The seed a result was made with: its first take's meta.seed, else a fixed request seed. */
export function resultSeed(entry) {
  const take = entry?.items?.find((i) => i && i.meta && isSeed(i.meta.seed));
  if (take) return take.meta.seed;
  const requested = entry?.request?.params?.seed;
  return isSeed(requested) ? requested : null;
}

/** A stored request (localStorage: untrusted) that can be sent again, else null. */
function validRequest(req) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) return null;
  if (typeof req.generator !== 'string' || !req.generator || typeof req.mode !== 'string' || !req.mode) return null;
  if (!req.params || typeof req.params !== 'object' || Array.isArray(req.params)) return null;
  if (req.count != null && !Number.isInteger(req.count)) return null;
  return req;
}

/**
 * The POST /api/generate body to run `entry` again.
 * sameSeed: the result's seed (variations restart from the first take's seed);
 * otherwise a random seed (-1). Generators without a seed parameter can only re-roll.
 * @returns {{body: object|null, error: string|null}}
 */
export function rerunRequest(entry, { sameSeed = false } = {}) {
  const req = validRequest(entry?.request);
  if (!req) return { body: null, error: 'This result was made before re-running was possible' };
  const body = JSON.parse(JSON.stringify(req));
  const takesSeed = 'seed' in body.params;
  if (sameSeed) {
    if (!takesSeed) return { body: null, error: "This generator doesn't take a seed" };
    const seed = resultSeed(entry);
    if (seed == null) return { body: null, error: 'The seed of this result is unknown (it was random)' };
    body.params.seed = seed;
  } else if (takesSeed) {
    body.params.seed = -1;
  }
  return { body, error: null };
}

/** Short subtitle for a result: mode, take count and seed ("Variations · 4 takes · seed 1234"). */
export function resultSummary(entry, modeLabels = {}) {
  const bits = [modeLabels[entry.mode] || entry.mode || 'Generation'];
  if (entry.files?.length > 1) bits.push(`${entry.files.length} takes`);
  const seed = resultSeed(entry);
  if (seed != null) bits.push(`seed ${seed}`);
  return bits.join(' · ');
}
