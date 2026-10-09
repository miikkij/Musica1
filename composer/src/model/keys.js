/**
 * Keyboard shortcut strings: one canonical form ("Ctrl+Shift+Z", "Space", "D", "Delete")
 * shared by the action registry, the keydown dispatcher and every hint shown in the UI.
 * Ctrl and Cmd are the same modifier. Pure module: no DOM.
 */

const NAMED = {
  ' ': 'Space', space: 'Space', spacebar: 'Space', del: 'Delete', delete: 'Delete', backspace: 'Backspace',
  esc: 'Escape', escape: 'Escape', home: 'Home', end: 'End', enter: 'Enter', tab: 'Tab',
  arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight',
};
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock']);
const DISPLAY = { Delete: 'Del', Escape: 'Esc', Backspace: 'Backspace' };

function keyName(key) {
  if (key === ' ') return 'Space';
  if (key.length === 1) return /[a-z]/i.test(key) ? key.toUpperCase() : key;
  return NAMED[key.toLowerCase()] || key;
}

/** Canonical shortcut of a keyboard event, or null for a bare modifier. */
export function eventToKey(e) {
  if (!e || !e.key || MODIFIER_KEYS.has(e.key)) return null;
  const name = keyName(e.key);
  const ctrl = e.ctrlKey || e.metaKey;
  const letter = /^[A-Z]$/.test(name);
  const parts = [];
  if (ctrl) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  // Shift counts for named keys, and for letters only together with Ctrl/Alt
  // ("+" already is Shift+= on most layouts; a plain Shift+D still means D).
  if (e.shiftKey && (name.length > 1 || (letter && (ctrl || e.altKey)))) parts.push('Shift');
  parts.push(name);
  return parts.join('+');
}

/** "ctrl+shift+z" -> "Ctrl+Shift+Z" (modifier order Ctrl, Alt, Shift). */
export function normalizeKey(s) {
  const raw = String(s).split('+');
  // "+" itself (or a trailing "Ctrl++") is the plus key.
  const tokens = raw.length > 1 && raw[raw.length - 1] === '' ? [...raw.slice(0, -2), '+'] : raw;
  const mods = new Set();
  let name = '';
  for (const tok of tokens) {
    const t = tok.trim();
    const l = t.toLowerCase();
    if (l === 'ctrl' || l === 'cmd' || l === 'meta' || l === 'control') mods.add('Ctrl');
    else if (l === 'alt' || l === 'option') mods.add('Alt');
    else if (l === 'shift') mods.add('Shift');
    else name = keyName(t || ' ');
  }
  return [...['Ctrl', 'Alt', 'Shift'].filter(m => mods.has(m)), name].join('+');
}

/** Display form: "Delete" -> "Del", "Escape" -> "Esc"; the rest as is. */
export function formatKey(canonical) {
  return String(canonical).split('+').map(p => DISPLAY[p] || p).join('+').replace(/\+\+$/, '++');
}
