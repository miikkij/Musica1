/**
 * One sidebar preview at a time: the library/results preview and the variation
 * Audition both claim the "preview slot"; claiming it stops whoever held it.
 */
let owner = null;

/** Become the active preview; `stop` of the previous owner runs first. */
export function claimPlayback(stop) {
  if (owner && owner !== stop) {
    const previous = owner;
    owner = null;
    try { previous(); } catch (err) { console.error('stopping the previous preview failed', err); }
  }
  owner = stop;
}

/** Give the slot back (called from the owner's own stop). */
export function releasePlayback(stop) {
  if (owner === stop) owner = null;
}
