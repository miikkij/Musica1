/**
 * The action registry: every user command with its label, group and keyboard shortcut(s).
 * The keydown dispatcher (main.js), the command palette (features/palette.js), the
 * context-menu hints and the toolbar tooltips all read it, so shortcut hints never drift.
 *
 * action: {
 *   id, label (string or () => string), group, keys: ['Ctrl+Z', ...] (model/keys.js form),
 *   run(), enabled?: () => true | false | 'reason', keywords?: 'extra search words',
 *   dispatch?: false   (the key is handled elsewhere, e.g. Ctrl+B by the sidebar; hint only)
 *   preventDefault?: false, palette?: false (hidden from the palette)
 *   scope?: 'timeline' (the key works only while the timeline has focus; elsewhere it keeps
 *           its normal meaning, e.g. arrows in a list)
 * }
 */
import { eventToKey, normalizeKey, formatKey } from './model/keys.js';

const registry = new Map();
const byKey = new Map();

export function registerActions(list) {
  for (const a of list) {
    const action = {
      group: 'General', dispatch: true, preventDefault: true, palette: true, ...a,
      keys: (a.keys || []).map(normalizeKey),
    };
    registry.set(action.id, action);
    if (action.dispatch) for (const k of action.keys) byKey.set(k, action);
  }
}

export function getAction(id) { return registry.get(id) || null; }
export function allActions() { return [...registry.values()]; }

export function actionLabel(action) {
  return typeof action.label === 'function' ? action.label() : action.label;
}

/** { enabled, reason } from the action's optional enabled() check. */
export function actionState(action) {
  const r = action.enabled ? action.enabled() : true;
  if (r === true || r === undefined || r === null) return { enabled: true, reason: '' };
  return { enabled: false, reason: typeof r === 'string' ? r : '' };
}

/** Display hint of an action's first shortcut ("Ctrl+Z", "Del"), or ''. */
export function shortcutHint(id) {
  const a = registry.get(id);
  return a && a.keys.length ? formatKey(a.keys[0]) : '';
}

/** All shortcuts of an action for display ("Ctrl+Shift+Z / Ctrl+Y"). */
export function shortcutHints(id) {
  const a = registry.get(id);
  return a ? a.keys.map(formatKey).join(' / ') : '';
}

/** The action a keydown event triggers, or null. */
export function actionForEvent(e) {
  const k = eventToKey(e);
  return k ? byKey.get(k) || null : null;
}

/** Run an action if it is enabled. Returns whether it ran. */
export function runAction(id) {
  const a = registry.get(id);
  if (!a || !actionState(a).enabled) return false;
  a.run();
  return true;
}
