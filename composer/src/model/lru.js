/**
 * Least-recently-used cache bounded by an estimated byte size.
 * Map iteration order is insertion order, so re-inserting on access keeps the
 * least recently used entry first.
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
    // Evict oldest entries, but never the one just added.
    for (const [k, e] of this.map) {
      if (this.bytes <= this.maxBytes || k === key) break;
      this.map.delete(k);
      this.bytes -= e.size;
      if (this.onEvict) this.onEvict(k, e.value);
    }
    return this;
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
