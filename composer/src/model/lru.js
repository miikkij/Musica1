/**
 * Least-recently-used cache bounded by an estimated byte size.
 * Map iteration order is insertion order, so re-inserting on access keeps the
 * least recently used entry first.
 *
 * Pinned keys (setPinned) are never evicted and don't count towards the budget: the
 * audio cache pins the files on the timeline, so previews can't push them out.
 */
export class ByteLRU {
  /**
   * @param {number} maxBytes
   * @param {(value:any) => number} sizeOf estimated bytes of a value
   * @param {(key:any, value:any) => void} [onEvict]
   */
  constructor(maxBytes, sizeOf, onEvict = null) {
    this.maxBytes = maxBytes;
    this.sizeOf = sizeOf;
    this.onEvict = onEvict;
    this.map = new Map(); // key -> { value, size }
    this.bytes = 0;
    this.pinned = new Set();
  }

  /** Bytes of the entries that count towards the budget (not pinned). */
  get budgetBytes() {
    let pinnedBytes = 0;
    for (const k of this.pinned) pinnedBytes += this.map.get(k)?.size || 0;
    return this.bytes - pinnedBytes;
  }

  /**
   * Replace the pinned keys (keys not cached yet are pinned once they are set). Keys that
   * lose their pin count as just used, so audio deleted from the timeline is the last to go
   * (undo brings it back).
   */
  setPinned(keys) {
    const next = new Set(keys);
    for (const k of this.pinned) {
      if (next.has(k)) continue;
      const e = this.map.get(k);
      if (e) { this.map.delete(k); this.map.set(k, e); }
    }
    this.pinned = next;
    this._evict(null);
  }

  get size() { return this.map.size; }

  has(key) { return this.map.has(key); }

  /** Value for key (marks it most recently used), or undefined. */
  get(key) {
    const e = this.map.get(key);
    if (!e) return undefined;
    this.map.delete(key);
    this.map.set(key, e);
    return e.value;
  }

  set(key, value) {
    const size = Math.max(0, this.sizeOf(value) || 0);
    if (this.map.has(key)) this.delete(key);
    this.map.set(key, { value, size });
    this.bytes += size;
    this._evict(key);
    return this;
  }

  /** Evict the oldest unpinned entries until within budget, never `keep` (the one just added). */
  _evict(keep) {
    let over = this.budgetBytes - this.maxBytes;
    if (over <= 0) return;
    for (const [k, e] of this.map) {
      if (over <= 0) break;
      if (k === keep || this.pinned.has(k)) continue;
      this.map.delete(k);
      this.bytes -= e.size;
      over -= e.size;
      if (this.onEvict) this.onEvict(k, e.value);
    }
  }

  delete(key) {
    const e = this.map.get(key);
    if (!e) return false;
    this.map.delete(key);
    this.bytes -= e.size;
    return true;
  }

  clear() {
    this.map.clear();
    this.bytes = 0;
  }

  keys() { return [...this.map.keys()]; }
}

/** Estimated decoded size of an AudioBuffer (32-bit float per sample per channel). */
export function audioBufferBytes(buffer) {
  return buffer ? buffer.length * buffer.numberOfChannels * 4 : 0;
}
