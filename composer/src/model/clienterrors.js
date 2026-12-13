/**
 * Which page errors to report, and a small rate limit. Pure, no DOM.
 * Errors the app already showed (cancelled jobs, stale results, job failures) and
 * browser noise (ResizeObserver loop notices) are not reported again.
 */

/** {message, stack} of an error event's error / a rejection reason, or null to ignore it. */
export function describeClientError(reason, fallbackMessage = '') {
  if (reason && typeof reason === 'object') {
    if (reason.cancelled || reason.stale || reason.jobFailed) return null;
  }
  const message = String((reason && reason.message) || reason || fallbackMessage || 'Unknown error').slice(0, 2000);
  if (/ResizeObserver loop/i.test(message)) return null;
  const stack = reason && typeof reason.stack === 'string' ? reason.stack.slice(0, 8000) : '';
  return { message, stack };
}

/** Allows at most `max` calls per `windowMs` (sliding window over call times). */
export function rateLimiter(max, windowMs, now = () => Date.now()) {
  const times = [];
  return () => {
    const t = now();
    while (times.length && t - times[0] >= windowMs) times.shift();
    if (times.length >= max) return false;
    times.push(t);
    return true;
  };
}
