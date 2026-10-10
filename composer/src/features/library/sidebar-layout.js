/**
 * Resizable, collapsible sidebar: a drag handle on its right edge (220–440 px,
 * double-click resets to 280), keyboard resizing on the focused handle, Ctrl+B or the
 * « button to collapse, and a slim tab to re-open it. Width and state persist per browser.
 *
 * The timeline re-lays itself out through its ResizeObserver; a window `resize` event is
 * dispatched as well for anything that only listens to the window.
 */
import {
  SIDEBAR_DEFAULT, SIDEBAR_MIN, SIDEBAR_MAX, dragWidth, keyboardWidth, clampSidebarWidth, parseSidebarPrefs,
} from '../../model/sidebarlayout.js';
import { textEntryKind } from '../../model/keys.js';

const PREFS_KEY = 'composer_sidebar';

let prefs = { width: SIDEBAR_DEFAULT, collapsed: false };
try { prefs = parseSidebarPrefs(localStorage.getItem(PREFS_KEY)); } catch { /* defaults */ }

const els = {};

function save() {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* storage blocked */ }
}

function relayout() {
  window.dispatchEvent(new Event('resize'));
}

function apply() {
  document.documentElement.style.setProperty('--sidebar-width', `${prefs.width}px`);
  els.main?.classList.toggle('sidebar-collapsed', prefs.collapsed);
  if (els.sidebar) els.sidebar.hidden = prefs.collapsed;
  if (els.reopen) els.reopen.hidden = !prefs.collapsed;
  if (els.handle) {
    els.handle.hidden = prefs.collapsed;
    els.handle.setAttribute('aria-valuenow', String(prefs.width));
  }
  els.collapse?.setAttribute('aria-expanded', String(!prefs.collapsed));
}

export function setSidebarWidth(width) {
  prefs.width = clampSidebarWidth(width);
  apply();
  save();
  relayout();
}

export function setSidebarCollapsed(collapsed) {
  if (prefs.collapsed === !!collapsed) return;
  const hadFocus = els.sidebar?.contains(document.activeElement);
  prefs.collapsed = !!collapsed;
  apply();
  save();
  relayout();
  if (prefs.collapsed && hadFocus) els.reopen?.focus();
  else if (!prefs.collapsed && document.activeElement === els.reopen) els.collapse?.focus();
}

export function toggleSidebar() {
  setSidebarCollapsed(!prefs.collapsed);
}

export function isSidebarCollapsed() { return prefs.collapsed; }

function wireHandle(handle) {
  let drag = null;
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    drag = { startX: e.clientX, startWidth: prefs.width };
    document.body.classList.add('sidebar-resizing');
  });
  handle.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const w = dragWidth(drag.startWidth, drag.startX, e.clientX);
    if (w === prefs.width) return;
    prefs.width = w;
    apply(); // the timeline's ResizeObserver follows; persisted on release
  });
  const end = () => {
    if (!drag) return;
    drag = null;
    document.body.classList.remove('sidebar-resizing');
    save();
    relayout();
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  handle.addEventListener('dblclick', () => setSidebarWidth(SIDEBAR_DEFAULT));
  handle.addEventListener('keydown', (e) => {
    const w = keyboardWidth(prefs.width, e.key, { shift: e.shiftKey });
    if (w == null) return;
    e.preventDefault();
    setSidebarWidth(w);
  });
}

/** Wire the handle, the collapse/re-open buttons and Ctrl+B. Call once at startup. */
export function initSidebarLayout() {
  Object.assign(els, {
    main: document.getElementById('main'),
    sidebar: document.getElementById('sidebar'),
    handle: document.getElementById('sidebar-resizer'),
    reopen: document.getElementById('btn-sidebar-open'),
    collapse: document.getElementById('btn-sidebar-collapse'),
  });
  if (els.handle) {
    els.handle.setAttribute('aria-valuemin', String(SIDEBAR_MIN));
    els.handle.setAttribute('aria-valuemax', String(SIDEBAR_MAX));
    wireHandle(els.handle);
  }
  els.reopen?.addEventListener('click', () => setSidebarCollapsed(false));
  els.collapse?.addEventListener('click', () => setSidebarCollapsed(true));
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || (e.key !== 'b' && e.key !== 'B')) return;
    if (document.querySelector('.dialog-overlay')) return;
    if (textEntryKind(e.target)) return; // typing: Ctrl+B belongs to the field
    e.preventDefault();
    toggleSidebar();
  });
  apply();
}
