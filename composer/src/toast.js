/**
 * Custom toast notifications and dialog prompts.
 * Replaces all alert() and prompt() usage.
 */
import { toastsToEvict, toastDuration } from './model/toasts.js';

let container = null;

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), '
  + 'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

let dialogSeq = 0;

/** role="dialog", aria-modal and an id for the title that labels it. */
function labelDialog(dialog) {
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', `dialog-title-${++dialogSeq}`);
}

/**
 * Keep Tab / Shift+Tab inside `container` (a dialog) and give focus back to whatever had
 * it before when the returned release function runs. The listener is on the container,
 * so it disappears with it.
 */
export function trapFocus(container) {
  const previous = document.activeElement;
  function onKey(e) {
    if (e.key !== 'Tab') return;
    const items = [...container.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null || el === document.activeElement);
    if (!items.length) {
      e.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || !container.contains(document.activeElement))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (document.activeElement === last || !container.contains(document.activeElement))) {
      e.preventDefault();
      first.focus();
    }
  }
  container.addEventListener('keydown', onKey);
  return () => {
    container.removeEventListener('keydown', onKey);
    if (previous && previous.isConnected && typeof previous.focus === 'function' && previous !== document.body) {
      previous.focus();
    }
  };
}

function ensureContainer() {
  if (container) return container;
  container = document.createElement('div');
  container.id = 'toast-container';
  document.body.appendChild(container);
  return container;
}

/**
 * Show a toast notification (auto-dismisses).
 * @param {string} message
 * @param {'info'|'success'|'error'|'warning'} type
 * @param {number} durationMs
 * @param {{action?: {label: string, run: Function}}} [opts] — one button in the toast (e.g. Undo);
 *   running it closes the toast
 */
export function toast(message, type = 'info', durationMs = 4000, { action = null } = {}) {
  const c = ensureContainer();
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.textContent = message;

  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      el.remove();
      action.run();
    });
    el.appendChild(btn);
  }

  // Close button
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', 'Dismiss notification');
  close.textContent = '\u00d7';
  close.addEventListener('click', () => el.remove());
  el.appendChild(close);

  el.dataset.type = type;
  c.appendChild(el);

  // At most MAX_TOASTS on screen: drop the oldest (errors last, model/toasts.js).
  const live = [...c.children].filter(t => !t.classList.contains('toast-fade'));
  for (const i of toastsToEvict(live.map(t => t.dataset.type))) live[i].remove();

  // Auto-dismiss (errors stay longer)
  setTimeout(() => {
    el.classList.add('toast-fade');
    setTimeout(() => el.remove(), 300);
  }, toastDuration(type, durationMs));
  return el;
}

/**
 * Show a modal dialog with an input field (replaces prompt()).
 * @param {string} title
 * @param {string} defaultValue
 * @param {{suggestions?: string[]}} [opts] — clickable presets shown under the input (fill it in)
 * @returns {Promise<string|null>} — resolved with input value, or null if cancelled
 */
export function dialogPrompt(title, defaultValue = '', { suggestions = [] } = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';

    const dialog = document.createElement('div');
    dialog.className = 'dialog-box';
    labelDialog(dialog);

    const label = document.createElement('div');
    label.className = 'dialog-title';
    label.id = dialog.getAttribute('aria-labelledby');
    label.textContent = title;

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'dialog-input';
    input.value = defaultValue;

    const btnRow = document.createElement('div');
    btnRow.className = 'dialog-buttons';

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'dialog-btn dialog-cancel';
    cancelBtn.textContent = 'Cancel';

    const okBtn = document.createElement('button');
    okBtn.className = 'dialog-btn dialog-ok';
    okBtn.textContent = 'OK';

    btnRow.appendChild(cancelBtn);
    btnRow.appendChild(okBtn);
    dialog.appendChild(label);
    dialog.appendChild(input);
    if (suggestions.length) {
      const chips = document.createElement('div');
      chips.className = 'dialog-chips';
      for (const text of suggestions) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'dialog-chip';
        chip.textContent = text;
        chip.addEventListener('click', () => {
          input.value = text;
          input.focus();
          input.select();
        });
        chips.appendChild(chip);
      }
      dialog.appendChild(chips);
    }
    dialog.appendChild(btnRow);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    const releaseFocus = trapFocus(dialog);
    input.setAttribute('aria-labelledby', label.id);
    input.focus();
    input.select();

    function close(val) {
      overlay.remove();
      releaseFocus();
      resolve(val);
    }

    cancelBtn.addEventListener('click', () => close(null));
    okBtn.addEventListener('click', () => close(input.value));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault(); // focus goes back to the opener: Enter must not activate it
        close(input.value);
      }
    });
    // Escape from anywhere in the dialog (input, chips or buttons).
    dialog.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close(null);
      }
    });
  });
}

/**
 * Show an info dialog with HTML content and an OK button.
 * @param {string} title
 * @param {string} htmlContent
 * @returns {Promise<void>}
 */
export function dialogInfo(title, htmlContent) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';

    const dialog = document.createElement('div');
    dialog.className = 'dialog-box dialog-wide';
    labelDialog(dialog);

    const titleEl = document.createElement('div');
    titleEl.className = 'dialog-title';
    titleEl.id = dialog.getAttribute('aria-labelledby');
    titleEl.textContent = title;

    const body = document.createElement('div');
    body.className = 'dialog-body';
    body.innerHTML = htmlContent;

    const okBtn = document.createElement('button');
    okBtn.className = 'dialog-btn dialog-ok';
    okBtn.textContent = 'OK';
    okBtn.style.marginTop = '12px';

    dialog.appendChild(titleEl);
    dialog.appendChild(body);
    dialog.appendChild(okBtn);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    // Every way of closing removes the document listener (not only Escape/Enter).
    function onKey(e) {
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault(); // focus goes back to the opener: the key must not activate it
        close();
      }
    }
    const releaseFocus = trapFocus(dialog);
    function close() {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      releaseFocus();
      resolve();
    }

    okBtn.addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onKey);
    okBtn.focus();
  });
}

/**
 * Show a selection dialog (replaces prompt() with numbered list).
 * @param {string} title
 * @param {string[]} options
 * @returns {Promise<string|null>} — resolved with selected option, or null
 */
export function dialogSelect(title, options) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';

    let releaseFocus = () => {};
    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(null);
      }
    }
    function finish(value) {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      releaseFocus();
      resolve(value);
    }

    const dialog = document.createElement('div');
    dialog.className = 'dialog-box';
    labelDialog(dialog);

    const label = document.createElement('div');
    label.className = 'dialog-title';
    label.id = dialog.getAttribute('aria-labelledby');
    label.textContent = title;
    dialog.appendChild(label);

    const list = document.createElement('div');
    list.className = 'dialog-list';
    list.setAttribute('role', 'group');
    list.setAttribute('aria-labelledby', label.id);

    for (const opt of options) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'dialog-list-item';
      item.textContent = opt;
      item.addEventListener('click', () => finish(opt));
      list.appendChild(item);
    }
    // Arrow keys move between the options.
    list.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const items = [...list.children];
      const i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    });

    dialog.appendChild(list);

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'dialog-btn dialog-cancel';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.style.marginTop = '8px';
    cancelBtn.addEventListener('click', () => finish(null));
    dialog.appendChild(cancelBtn);

    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
    releaseFocus = trapFocus(dialog);
    (list.firstChild || cancelBtn).focus();

    overlay.addEventListener('click', (e) => { if (e.target === overlay) finish(null); });
    document.addEventListener('keydown', onKey);
  });
}

/**
 * Show a dialog with custom HTML content and action buttons.
 * @param {string} title
 * @param {string} htmlContent
 * @param {Array<{label: string, primary?: boolean, action: Function}>} buttons — an action that
 *   returns `false` keeps the dialog open (e.g. a required field is empty)
 * @param {{onClose?: Function}} [opts] — onClose runs after every close (button, Esc, backdrop)
 * @returns {() => void} closes the dialog (for controls inside the content)
 */
export function showDialog(title, htmlContent, buttons = [], { onClose = null } = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'dialog-overlay';

  const dialog = document.createElement('div');
  dialog.className = 'dialog-box dialog-wide';
  labelDialog(dialog);

  const titleEl = document.createElement('div');
  titleEl.className = 'dialog-title';
  titleEl.id = dialog.getAttribute('aria-labelledby');
  titleEl.textContent = title;

  const body = document.createElement('div');
  body.className = 'dialog-body';
  body.innerHTML = htmlContent;

  const btnRow = document.createElement('div');
  btnRow.style.cssText = 'display:flex;gap:8px;margin-top:12px;justify-content:flex-end;';

  dialog.appendChild(titleEl);
  dialog.appendChild(body);

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  }
  let releaseFocus = () => {};
  function close() {
    document.removeEventListener('keydown', onKey);
    overlay.remove();
    releaseFocus();
    if (onClose) onClose();
  }

  for (const btn of buttons) {
    const el = document.createElement('button');
    el.className = btn.primary ? 'dialog-btn dialog-ok' : 'dialog-btn dialog-cancel';
    el.textContent = btn.label;
    el.addEventListener('click', () => {
      if (btn.action() === false) return;
      close();
    });
    btnRow.appendChild(el);
  }

  dialog.appendChild(btnRow);
  overlay.appendChild(dialog);
  document.body.appendChild(overlay);
  releaseFocus = trapFocus(dialog);
  (btnRow.querySelector('.dialog-ok') || btnRow.firstChild)?.focus();

  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onKey);
  return close;
}
