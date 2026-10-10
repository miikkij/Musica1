/**
 * Toast stack policy (pure): at most MAX_TOASTS visible, errors stay longest.
 */

/** Toasts visible at once; older ones are dropped. */
export const MAX_TOASTS = 4;
/** Errors stay at least this long (ms). */
export const ERROR_MIN_MS = 8000;

/**
 * Which toasts to drop (indices into `types`, oldest first = index 0) so that at most `cap`
 * remain. Non-errors go first, oldest first; errors only when nothing else is left. The
 * newest toast (last index) is never dropped.
 */
export function toastsToEvict(types, cap = MAX_TOASTS) {
  const excess = types.length - Math.max(1, cap);
  if (excess <= 0) return [];
  const candidates = types.slice(0, -1).map((type, i) => ({ type, i }));
  candidates.sort((a, b) => (a.type === 'error') - (b.type === 'error') || a.i - b.i);
  return candidates.slice(0, excess).map((c) => c.i).sort((a, b) => a - b);
}

/** How long a toast stays: errors at least ERROR_MIN_MS. */
export function toastDuration(type, durationMs) {
  return type === 'error' ? Math.max(durationMs, ERROR_MIN_MS) : durationMs;
}
