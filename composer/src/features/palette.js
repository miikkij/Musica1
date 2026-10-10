/**
 * Command palette (Ctrl+K): a searchable list of every registered action with its
 * shortcut. Fuzzy matching (model/fuzzy.js), ArrowUp/Down + Enter, Escape closes, a click
 * runs. Disabled actions stay listed, dimmed, with the reason. Labels are text nodes only.
 */
import { allActions, actionLabel, actionState, shortcutHints } from '../actions.js';
import { fuzzyFilter } from '../model/fuzzy.js';
import { trapFocus } from '../toast.js';

let openState = null;

function highlight(label, indices) {
  const frag = document.createDocumentFragment();
  const set = new Set(indices);
  let run = '';
  let runMatched = false;
  const flush = () => {
    if (!run) return;
    if (runMatched) {
      const m = document.createElement('mark');
      m.textContent = run;
      frag.appendChild(m);
    } else {
      frag.appendChild(document.createTextNode(run));
    }
    run = '';
  };
  [...label].forEach((ch, i) => {
    const matched = set.has(i);
    if (matched !== runMatched) {
      flush();
      runMatched = matched;
    }
    run += ch;
  });
  flush();
  return frag;
}

export function isPaletteOpen() {
  return !!openState;
}

export function openPalette() {
  if (openState) return;
  const overlay = document.createElement('div');
  overlay.className = 'dialog-overlay palette-overlay';
  const box = document.createElement('div');
  box.className = 'palette';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', 'Command palette');
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'palette-input';
  input.placeholder = 'Type a command...';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-controls', 'palette-list');
  input.setAttribute('aria-autocomplete', 'list');
  input.spellcheck = false;
  input.autocomplete = 'off';
  const list = document.createElement('ul');
  list.className = 'palette-list';
  list.id = 'palette-list';
  list.setAttribute('role', 'listbox');
  const empty = document.createElement('div');
  empty.className = 'palette-empty';
  empty.textContent = 'No matching command';
  box.append(input, list, empty);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  const releaseFocus = trapFocus(box);

  const actions = allActions().filter(a => a.palette);
  let results = [];
  let active = 0;

  function render() {
    results = fuzzyFilter(input.value, actions, a => actionLabel(a), a => `${a.group} ${a.keywords || ''}`);
    list.replaceChildren();
    results.forEach(({ item, indices }, i) => {
      const li = document.createElement('li');
      li.id = `palette-opt-${i}`;
      li.className = 'palette-item';
      li.dataset.action = item.id;
      li.setAttribute('role', 'option');
      const st = actionState(item);
      if (!st.enabled) {
        li.classList.add('disabled');
        li.setAttribute('aria-disabled', 'true');
        if (st.reason) li.title = st.reason;
      }
      const label = document.createElement('span');
      label.className = 'palette-label';
      label.appendChild(highlight(actionLabel(item), indices));
      const group = document.createElement('span');
      group.className = 'palette-group';
      group.textContent = st.enabled || !st.reason ? item.group : st.reason;
      li.append(label, group);
      const hint = shortcutHints(item.id);
      if (hint) {
        const kbd = document.createElement('kbd');
        kbd.className = 'palette-kbd';
        kbd.textContent = hint;
        li.appendChild(kbd);
      }
      li.addEventListener('mousemove', () => { if (active !== i) setActive(i); });
      li.addEventListener('click', () => run(i));
      list.appendChild(li);
    });
    empty.hidden = results.length > 0;
    setActive(Math.min(active, Math.max(0, results.length - 1)));
  }

  function setActive(i) {
    active = i;
    [...list.children].forEach((li, j) => li.setAttribute('aria-selected', String(j === i)));
    const li = list.children[i];
    if (li) {
      input.setAttribute('aria-activedescendant', li.id);
      li.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function close() {
    if (!openState) return;
    overlay.remove();
    releaseFocus();
    openState = null;
  }

  function run(i) {
    const r = results[i];
    if (!r || !actionState(r.item).enabled) return;
    close();
    // Run after the triggering event has finished: an action that opens a dialog would
    // otherwise see the same Enter keydown reach its document listener and close at once.
    setTimeout(() => r.item.run(), 0);
  }

  input.addEventListener('input', () => { active = 0; render(); });
  input.addEventListener('keydown', (e) => {
    const handled = ['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(e.key);
    if (!handled) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!results.length) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((active + step + results.length) % results.length);
    } else if (e.key === 'Enter') {
      run(active);
    } else {
      close();
    }
  });
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });

  openState = { close };
  render();
  input.focus();
}
