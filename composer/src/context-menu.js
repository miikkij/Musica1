/**
 * Right-click context menu for clips, track headers, the timeline, the ruler and markers.
 * Active in any mode. Items carry data-kind ("clip" | "track" | "timeline" | "ruler" |
 * "marker"); only the requested kind is shown.
 *
 * - Static items (index.html) report their data-action to the initContextMenu callback;
 *   features add their own items with addContextMenuItems (each with its own handler).
 * - Grouped items (data-group, or the ACTION_GROUPS defaults for clip items registered by
 *   features) live in submenus ("AI ▸", "Tempo & Key ▸", "Loop ▸"). Submenus open on hover,
 *   click, ArrowRight or Enter, and flip left / up near the window edges.
 * - Keyboard: ArrowUp/Down move, Home/End, ArrowRight/Enter open a submenu, ArrowLeft or
 *   Escape go back, Enter/Space activate, Escape at the top closes the menu.
 * - Shortcut hints are right-aligned (data-shortcut, or a resolver set by the actions registry).
 */
import { toast } from './toast.js';

const menu = document.getElementById('context-menu');
let actionCallback = null;
let shortcutResolver = null;
let restoreFocus = null;
const featureHandlers = new WeakMap();

export const GROUP_LABELS = { ai: 'AI', tempo: 'Tempo & Key', loop: 'Loop', gain: 'Gain', midi: 'MIDI' };
/** Default submenu of clip items registered by features without an explicit group. */
const ACTION_GROUPS = {
  'ai-repaint': 'ai', 'ai-extend': 'ai', 'ai-retake': 'ai', 'ai-edit-part': 'ai', 'ai-cover': 'ai', 'ai-add-part': 'ai', 'ai-extract': 'ai', stems: 'ai',
  analyze: 'tempo', 'set-key': 'tempo', 'match-tempo': 'tempo', transpose: 'tempo',
  loop2: 'loop', loop4: 'loop', loopfill: 'loop',
  'clip-gain': 'gain', 'match-loudness': 'gain', 'reset-gain': 'gain',
  'midi-play': 'midi', 'midi-edit': 'midi', 'midi-instrument': 'midi',
};

// ── Structure ────────────────────────────────────────────────────────────────
function decorate(item) {
  item.setAttribute('role', 'menuitem');
  item.tabIndex = -1;
  if (!item.querySelector(':scope > .ctx-label')) {
    const label = document.createElement('span');
    label.className = 'ctx-label';
    label.textContent = item.textContent;
    item.textContent = '';
    item.appendChild(label);
  }
  refreshShortcut(item);
}

function refreshShortcut(item) {
  const action = item.dataset.action;
  const hint = item.dataset.shortcut || (shortcutResolver && action ? shortcutResolver(action) : '') || '';
  let kbd = item.querySelector(':scope > .ctx-shortcut');
  if (!hint) {
    kbd?.remove();
    return;
  }
  if (!kbd) {
    kbd = document.createElement('kbd');
    kbd.className = 'ctx-shortcut';
    kbd.setAttribute('aria-hidden', 'true');
    item.appendChild(kbd);
  }
  kbd.textContent = hint;
  item.setAttribute('aria-keyshortcuts', hint);
}

/** The submenu parent for (kind, group), created before `before` when missing. */
function submenuFor(kind, group, before) {
  let parent = menu.querySelector(`.ctx-parent[data-kind="${kind}"][data-submenu="${group}"]`);
  if (parent) return parent.querySelector(':scope > .ctx-submenu');
  parent = document.createElement('div');
  parent.className = 'ctx-item ctx-parent';
  parent.dataset.kind = kind;
  parent.dataset.submenu = group;
  parent.setAttribute('role', 'menuitem');
  parent.setAttribute('aria-haspopup', 'menu');
  parent.setAttribute('aria-expanded', 'false');
  parent.tabIndex = -1;
  const label = document.createElement('span');
  label.className = 'ctx-label';
  label.textContent = GROUP_LABELS[group] || group;
  const arrow = document.createElement('span');
  arrow.className = 'ctx-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '▸';
  const sub = document.createElement('div');
  sub.className = 'ctx-submenu';
  sub.setAttribute('role', 'menu');
  sub.setAttribute('aria-label', GROUP_LABELS[group] || group);
  parent.append(label, arrow, sub);
  menu.insertBefore(parent, before);
  return sub;
}

function structure() {
  menu.setAttribute('role', 'menu');
  menu.tabIndex = -1;
  menu.querySelectorAll('.ctx-separator').forEach(s => s.setAttribute('role', 'separator'));
  menu.querySelectorAll('.ctx-item').forEach(decorate);
  for (const item of [...menu.querySelectorAll(':scope > .ctx-item[data-group]')]) {
    submenuFor(item.dataset.kind, item.dataset.group, item).appendChild(item);
  }
}

if (menu) structure();

// ── Visibility helpers ───────────────────────────────────────────────────────
const isShown = (el) => el.style.display !== 'none';
const levelItems = (level) => [...level.querySelectorAll(':scope > .ctx-item')].filter(isShown);

function closeSubmenus(except = null) {
  menu.querySelectorAll('.ctx-parent.open').forEach((p) => {
    if (p === except || p.contains(except)) return;
    p.classList.remove('open');
    p.setAttribute('aria-expanded', 'false');
  });
}

/** Open a parent's submenu, flipping it left/up when it would leave the window. */
function openSubmenu(parent) {
  closeSubmenus(parent);
  const sub = parent.querySelector(':scope > .ctx-submenu');
  parent.classList.add('open');
  parent.setAttribute('aria-expanded', 'true');
  sub.classList.remove('flip-x');
  sub.style.top = '';
  const pr = parent.getBoundingClientRect();
  const sr = sub.getBoundingClientRect();
  if (pr.right + sr.width > window.innerWidth - 4) sub.classList.add('flip-x');
  const overflowY = pr.top + sr.height - (window.innerHeight - 4);
  if (overflowY > 0) sub.style.top = `${-4 - overflowY}px`;
  return sub;
}

function focusItem(item) {
  if (item) item.focus({ preventScroll: true });
}

// ── Public API ───────────────────────────────────────────────────────────────
/** Map an action id to a shortcut hint ("D", "Del"); used for every item without data-shortcut. */
export function setShortcutResolver(fn) {
  shortcutResolver = fn;
  menu?.querySelectorAll('.ctx-item[data-action]').forEach(refreshShortcut);
}

export function initContextMenu(onAction) {
  actionCallback = onAction;

  menu.addEventListener('click', (e) => {
    const item = e.target.closest('.ctx-item');
    if (!item || !menu.contains(item)) return;
    e.stopPropagation();
    activate(item);
  });

  menu.addEventListener('mouseover', (e) => {
    const item = e.target.closest('.ctx-item');
    if (!item || !menu.contains(item)) return;
    if (item.classList.contains('ctx-parent')) {
      if (!item.classList.contains('open')) openSubmenu(item);
    } else if (item.parentElement === menu) {
      closeSubmenus();
    }
    if (document.activeElement !== item && menu.contains(document.activeElement)) focusItem(item);
  });

  menu.addEventListener('keydown', onMenuKey);

  document.addEventListener('click', (e) => {
    if (!menu.contains(e.target)) hideContextMenu();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.contains(document.activeElement)) hideContextMenu();
  });
}

function activate(item) {
  if (item.classList.contains('ctx-parent')) {
    const sub = openSubmenu(item);
    focusItem(levelItems(sub)[0]);
    return;
  }
  if (item.classList.contains('disabled')) {
    // Greyed out: say why (the title tooltip alone never reaches keyboard users).
    if (item.title) toast(item.title, 'info', 5000);
    return;
  }
  const handler = featureHandlers.get(item);
  hideContextMenu();
  if (handler) handler();
  else if (actionCallback) actionCallback(item.dataset.action);
}

function onMenuKey(e) {
  const current = document.activeElement?.closest?.('.ctx-item');
  const level = current ? current.parentElement : menu;
  const items = levelItems(level);
  const i = items.indexOf(current);
  const move = (to) => { e.preventDefault(); focusItem(items[(to + items.length) % items.length]); };
  switch (e.key) {
    case 'ArrowDown': move(i < 0 ? 0 : i + 1); break;
    case 'ArrowUp': move(i < 0 ? items.length - 1 : i - 1); break;
    case 'Home': move(0); break;
    case 'End': move(items.length - 1); break;
    case 'ArrowRight':
      if (current?.classList.contains('ctx-parent')) {
        e.preventDefault();
        focusItem(levelItems(openSubmenu(current))[0]);
      }
      break;
    case 'ArrowLeft':
      if (level !== menu) {
        e.preventDefault();
        const parent = level.parentElement;
        closeSubmenus();
        focusItem(parent);
      }
      break;
    case 'Enter':
    case ' ':
      if (current) {
        e.preventDefault();
        activate(current);
      }
      break;
    case 'Escape':
      e.preventDefault();
      if (level !== menu) {
        const parent = level.parentElement;
        closeSubmenus();
        focusItem(parent);
      } else {
        hideContextMenu();
      }
      break;
    case 'Tab':
      e.preventDefault();
      hideContextMenu();
      break;
    default:
      break;
  }
  e.stopPropagation(); // menu keys never reach the timeline shortcuts
}

/**
 * Add feature items to the menu, before the last separator of that kind (or at the end).
 * Items with a group (or a default group for their action) go into that submenu.
 * @param {'clip'|'track'|'timeline'} kind
 * @param {Array<{action: string, label: string, onClick: () => void, group?: string, shortcut?: string}>} items
 */
export function addContextMenuItems(kind, items) {
  const anchor = [...menu.querySelectorAll(`:scope > .ctx-separator[data-kind="${kind}"]`)].pop() || null;
  const loose = items.filter(it => !(it.group || (kind === 'clip' && ACTION_GROUPS[it.action])));
  if (loose.length) {
    const sep = document.createElement('div');
    sep.className = 'ctx-separator';
    sep.dataset.kind = kind;
    sep.dataset.feature = '1';
    sep.setAttribute('role', 'separator');
    menu.insertBefore(sep, anchor);
  }
  for (const { action, label, onClick, group, shortcut } of items) {
    const el = document.createElement('div');
    el.className = 'ctx-item';
    el.dataset.kind = kind;
    el.dataset.action = action;
    el.dataset.feature = '1';
    if (shortcut) el.dataset.shortcut = shortcut;
    el.textContent = label;
    decorate(el);
    featureHandlers.set(el, onClick);
    const g = group || (kind === 'clip' ? ACTION_GROUPS[action] : null);
    if (g) submenuFor(kind, g, anchor).appendChild(el);
    else menu.insertBefore(el, anchor);
  }
}

export function showContextMenu(x, y, kind = 'clip') {
  closeSubmenus();
  menu.querySelectorAll('[data-kind]').forEach(el => {
    el.style.display = el.dataset.kind === kind ? '' : 'none';
  });
  // A submenu whose items are all hidden for this kind hides its parent as well.
  menu.querySelectorAll('.ctx-parent').forEach((p) => {
    if (p.style.display !== 'none' && !levelItems(p.querySelector(':scope > .ctx-submenu')).length) p.style.display = 'none';
  });
  menu.style.left = '0px';
  menu.style.top = '0px';
  menu.classList.add('visible');
  const w = menu.offsetWidth || 170;
  const h = menu.offsetHeight || 210;
  const posX = Math.max(0, Math.min(x, window.innerWidth - w - 4));
  const posY = Math.max(0, Math.min(y, window.innerHeight - h - 4));

  menu.style.left = posX + 'px';
  menu.style.top = posY + 'px';
  if (!menu.contains(document.activeElement)) restoreFocus = document.activeElement;
  menu.focus({ preventScroll: true }); // arrow keys navigate from here
}

export function isContextMenuOpen() {
  return menu.classList.contains('visible');
}

/** Change the label of every item with this action (e.g. Mute / Unmute). */
export function setItemText(action, text) {
  menu.querySelectorAll(`.ctx-item[data-action="${action}"]`).forEach((el) => {
    const label = el.querySelector(':scope > .ctx-label');
    if (label) label.textContent = text;
    else el.textContent = text;
  });
}

/** Grey out (or re-enable) every item with this action; `title` explains why. */
export function setItemState(action, { disabled = false, title = '' } = {}) {
  menu.querySelectorAll(`.ctx-item[data-action="${action}"]`).forEach((el) => {
    el.classList.toggle('disabled', disabled);
    el.setAttribute('aria-disabled', String(disabled));
    el.title = title;
  });
}

export function hideContextMenu() {
  if (!menu.classList.contains('visible')) return;
  closeSubmenus();
  menu.classList.remove('visible');
  const target = restoreFocus;
  restoreFocus = null;
  if (menu.contains(document.activeElement)) {
    if (target && target.isConnected && target !== document.body && typeof target.focus === 'function') target.focus();
    else document.activeElement.blur();
  }
}
