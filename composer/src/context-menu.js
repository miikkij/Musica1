/**
 * Right-click context menu for clips and track headers on the timeline.
 * Active in any mode (not just Move) for usability. Items carry data-kind="clip|track".
 * Static items (index.html) report their data-action to the initContextMenu callback;
 * features add their own items with addContextMenuItems (each with its own handler).
 */

const menu = document.getElementById('context-menu');
let actionCallback = null;

export function initContextMenu(onAction) {
  actionCallback = onAction;

  menu.querySelectorAll('.ctx-item').forEach(item => {
    if (item.dataset.feature) return; // feature items handle their own clicks
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      if (item.classList.contains('disabled')) return; // greyed out: its title says why
      const action = item.dataset.action;
      hideContextMenu();
      if (actionCallback) actionCallback(action);
    });
  });

  document.addEventListener('click', (e) => {
    if (!menu.contains(e.target)) hideContextMenu();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideContextMenu();
  });
}

/**
 * Add feature items to the menu, before the first danger item of that kind (or at the end),
 * preceded by a separator.
 * @param {'clip'|'track'} kind
 * @param {Array<{action: string, label: string, onClick: () => void}>} items
 */
export function addContextMenuItems(kind, items) {
  const anchor = [...menu.querySelectorAll(`.ctx-separator[data-kind="${kind}"]`)].pop() || null;
  const sep = document.createElement('div');
  sep.className = 'ctx-separator';
  sep.dataset.kind = kind;
  sep.dataset.feature = '1';
  menu.insertBefore(sep, anchor);
  for (const { action, label, onClick } of items) {
    const el = document.createElement('div');
    el.className = 'ctx-item';
    el.dataset.kind = kind;
    el.dataset.action = action;
    el.dataset.feature = '1';
    el.textContent = label;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      hideContextMenu();
      onClick();
    });
    menu.insertBefore(el, anchor);
  }
}

export function showContextMenu(x, y, kind = 'clip') {
  menu.querySelectorAll('[data-kind]').forEach(el => {
    el.style.display = el.dataset.kind === kind ? '' : 'none';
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
}

/** Change the label of every item with this action (e.g. Mute / Unmute). */
export function setItemText(action, text) {
  menu.querySelectorAll(`.ctx-item[data-action="${action}"]`).forEach((el) => { el.textContent = text; });
}

/** Grey out (or re-enable) every item with this action; `title` explains why. */
export function setItemState(action, { disabled = false, title = '' } = {}) {
  menu.querySelectorAll(`.ctx-item[data-action="${action}"]`).forEach((el) => {
    el.classList.toggle('disabled', disabled);
    el.title = title;
  });
}

export function hideContextMenu() {
  menu.classList.remove('visible');
}
