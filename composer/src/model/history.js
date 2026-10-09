/**
 * Undo/redo history of document snapshots.
 *
 * Each entry is a JSON string of the serialized document after a committed action,
 * so entries are immutable, cheap to compare, and contain no runtime objects.
 * Snapshot (not command/patch) history was chosen because the document is small
 * (tracks, clips, automation points; no audio data), so a few hundred snapshots cost
 * well under a few MB, and restoring a snapshot can't drift from the real state the
 * way inverse commands can.
 */

export const DEFAULT_LIMIT = 200;
export const DEFAULT_COALESCE_MS = 1000;

export class History {
  constructor({ limit = DEFAULT_LIMIT, coalesceMs = DEFAULT_COALESCE_MS, now = () => Date.now() } = {}) {
    this.limit = limit;
    this.coalesceMs = coalesceMs;
    this.now = now;
    this.entries = [];
    this.index = -1;
  }

  /** Forget everything; `state` becomes the base that cannot be undone. */
  reset(state, label = 'Open') {
    this.entries = [{ label, json: JSON.stringify(state), key: null, time: this.now() }];
    this.index = 0;
  }

  /**
   * Record `state` as the result of action `label`.
   * Unchanged state is ignored. With `coalesceKey`, a commit that follows a commit with
   * the same key within `coalesceMs` replaces it (slider drags, typing a BPM).
   * @returns {boolean} whether history changed
   */
  commit(label, state, { coalesceKey = null } = {}) {
    const json = JSON.stringify(state);
    if (this.index < 0) {
      this.reset(state);
      return false;
    }
    const current = this.entries[this.index];
    if (current.json === json) return false;

    const t = this.now();
    // Branching: a new action after undo drops the redo tail.
    this.entries.length = this.index + 1;

    const canCoalesce = coalesceKey !== null && this.index > 0 && current.key === coalesceKey
      && t - current.time <= this.coalesceMs;
    if (canCoalesce) {
      current.json = json;
      current.time = t;
      // A coalesced run that returns to the state before it is no change at all.
      if (this.entries[this.index - 1].json === json) {
        this.entries.pop();
        this.index--;
      }
      return true;
    }

    this.entries.push({ label, json, key: coalesceKey, time: t });
    this.index++;
    if (this.entries.length > this.limit) {
      const drop = this.entries.length - this.limit;
      this.entries.splice(0, drop);
      this.index -= drop;
    }
    return true;
  }

  /** JSON of the current state (what Save would write, minus non-undoable fields). */
  current() { return this.index >= 0 ? this.entries[this.index].json : null; }

  canUndo() { return this.index > 0; }
  canRedo() { return this.index >= 0 && this.index < this.entries.length - 1; }

  /** Label of the action undo would revert. */
  undoLabel() { return this.canUndo() ? this.entries[this.index].label : null; }
  /** Label of the action redo would re-apply. */
  redoLabel() { return this.canRedo() ? this.entries[this.index + 1].label : null; }

  /** Step back; returns the state to apply, or null. */
  undo() {
    if (!this.canUndo()) return null;
    this.index--;
    this.entries[this.index].key = null; // never coalesce into a state reached by undo
    return JSON.parse(this.entries[this.index].json);
  }

  /** Step forward; returns the state to apply, or null. */
  redo() {
    if (!this.canRedo()) return null;
    this.index++;
    this.entries[this.index].key = null;
    return JSON.parse(this.entries[this.index].json);
  }

  /** Read-only summary for UI and debugging. */
  info() {
    return {
      index: this.index,
      size: this.entries.length,
      labels: this.entries.map(e => e.label),
      undoLabel: this.undoLabel(),
      redoLabel: this.redoLabel(),
    };
  }
}
