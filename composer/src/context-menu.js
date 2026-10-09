/**
 * Right-click context menu for clips and track headers on the timeline.
 * Active in any mode (not just Move) for usability. Items carry data-kind="clip|track".
 */

const menu = document.getElementById('context-menu');
let actionCallback = null;

export function initContextMenu(onAction) {
  actionCallback = onAction;

  menu.querySelectorAll('.ctx-item').forEach(item => {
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

export function showContextMenu(x, y, kind = 'clip') {
  menu.querySelectorAll('[data-kind]').forEach(el => {
    el.style.display = el.dataset.kind === kind ? '' : 'none';
  });
  menu.style.left = '0px';
  menu.style.top = '0px';
  menu.classList.add('visible');
  const posX = Math.min(x, window.innerWidth - Math.max(170, menu.offsetWidth));
  const posY = Math.max(0, Math.min(y, window.innerHeight - menu.offsetHeight - 4));

  menu.style.left = posX + 'px';
  menu.style.top = posY + 'px';
  menu.classList.add('visible');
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
