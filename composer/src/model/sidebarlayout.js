/**
 * Sidebar width / collapsed state (pure, no DOM): limits, drag and keyboard resizing,
 * and the persisted preferences (localStorage can hold anything).
 */

export const SIDEBAR_MIN = 220;
export const SIDEBAR_MAX = 440;
export const SIDEBAR_DEFAULT = 280;
const KEY_STEP = 10;
const KEY_STEP_LARGE = 40;

/** Width clamped to the allowed range (whole px); anything unusable -> the default. */
export function clampSidebarWidth(width) {
  const usable = typeof width === 'number' || (typeof width === 'string' && width.trim() !== '');
  const w = usable ? Number(width) : NaN;
  if (!Number.isFinite(w)) return SIDEBAR_DEFAULT;
  return Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w)));
}

/** Width while dragging the handle from `startX` (width `startWidth`) to `x`. */
export function dragWidth(startWidth, startX, x) {
  return clampSidebarWidth(startWidth + (x - startX));
}

/**
 * Keyboard resizing on the focused handle: arrows step 10 px (Shift: 40), Home/End jump
 * to the limits. Returns the new width, or null when the key isn't a resize key.
 */
export function keyboardWidth(width, key, { shift = false } = {}) {
  const step = shift ? KEY_STEP_LARGE : KEY_STEP;
  if (key === 'ArrowLeft') return clampSidebarWidth(width - step);
  if (key === 'ArrowRight') return clampSidebarWidth(width + step);
  if (key === 'Home') return SIDEBAR_MIN;
  if (key === 'End') return SIDEBAR_MAX;
  return null;
}

/** Stored prefs (JSON string or object) -> {width, collapsed}, validated. */
export function parseSidebarPrefs(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { data = null; }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { width: SIDEBAR_DEFAULT, collapsed: false };
  return { width: clampSidebarWidth(data.width), collapsed: data.collapsed === true };
}
