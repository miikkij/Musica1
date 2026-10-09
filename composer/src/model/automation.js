/**
 * Volume automation: a sorted list of {time, value} points, values are 0..1 multipliers.
 * Pure functions; the mutating helpers operate on the array in place and return indices.
 */

/** Interpolated value at time `t`. No points means a multiplier of 1. */
export function valueAt(points, t) {
  if (!points || points.length === 0) return 1;
  if (t <= points[0].time) return points[0].value;
  const last = points[points.length - 1];
  if (t >= last.time) return last.value;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (t >= a.time && t <= b.time) {
      if (b.time === a.time) return b.value;
      return a.value + ((t - a.time) / (b.time - a.time)) * (b.value - a.value);
    }
  }
  return last.value;
}

export function clampValue(v) {
  return Math.max(0, Math.min(1, v));
}

/** Insert a point keeping the list sorted by time. Returns the new point's index. */
export function insertPoint(points, time, value) {
  const point = { time: Math.max(0, time), value: clampValue(value) };
  let idx = points.findIndex(p => p.time > point.time);
  if (idx === -1) idx = points.length;
  points.splice(idx, 0, point);
  return idx;
}

/** Move point `index` to (time, value), re-sorting. Returns its new index. */
export function movePoint(points, index, time, value) {
  const point = points[index];
  if (!point) return -1;
  point.time = Math.max(0, time);
  point.value = clampValue(value);
  points.sort((a, b) => a.time - b.time);
  return points.indexOf(point);
}

/** Delete point `index`. Returns true if a point was removed. */
export function deletePoint(points, index) {
  if (index < 0 || index >= points.length) return false;
  points.splice(index, 1);
  return true;
}

/** Points that fall inside [t0, t1), for scheduling ramps window by window. */
export function pointsInWindow(points, t0, t1) {
  if (!points) return [];
  return points.filter(p => p.time >= t0 && p.time < t1);
}

/**
 * Web Audio events for one scheduler window [t0, t1] (timeline seconds): a `set` at
 * t0 when playback (re)starts there, a `ramp` to each point inside the window, and
 * always a final `ramp` to the value at t1. With no points that value is 1, so
 * deleting the last point during playback brings the gain back to unity instead of
 * leaving it at the last scheduled value.
 */
export function automationEvents(points, { t0, t1, fromStart }) {
  const events = [];
  if (fromStart) events.push({ type: 'set', time: t0, value: valueAt(points, t0) });
  for (const p of pointsInWindow(points || [], t0, t1)) {
    if (p.time > t0) events.push({ type: 'ramp', time: p.time, value: p.value });
  }
  events.push({ type: 'ramp', time: t1, value: valueAt(points, t1) });
  return events;
}
