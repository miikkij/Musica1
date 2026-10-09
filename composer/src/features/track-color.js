/**
 * Track colour palette: a small popover of preset colours, opened from the colour strip
 * of a track header. Keyboard: arrows move, Enter/Space pick, Escape closes.
 */
import { setTrackColor, findTrack } from '../store.js';

export const TRACK_PALETTE = [
  '#e94560', '#ff6b35', '#fbbc04', '#94d82d', '#4caf82', '#17a2b8',
  '#4dabf7', '#3b5bdb', '#533483', '#b197fc', '#f06595', '#adb5bd',
];

let popover = null;
let restoreFocus = null;

function close() {
  if (!popover) return;
  popover.remove();
  popover = null;
  document.removeEventListener('mousedown', onOutside, true);
  document.removeEventListener('keydown', onDocKey, true);
  if (restoreFocus?.isConnected) restoreFocus.focus();
  restoreFocus = null;
}

/** Escape closes even when focus never reached the popover (it opens on a canvas mousedown). */
function onDocKey(e) {
  if (e.key === 'Escape' && popover) {
    e.preventDefault();
    e.stopPropagation();
    close();
  }
}

function onOutside(e) {
  if (popover && !popover.contains(e.target)) close();
}

/** Open the palette for `track` near (clientX, clientY). */
export function showTrackColorPopover(track, clientX, clientY) {
  close();
  restoreFocus = document.activeElement;
  popover = document.createElement('div');
  popover.className = 'color-popover';
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', `Colour of track ${track.name}`);
  const grid = document.createElement('div');
  grid.className = 'color-grid';
  grid.setAttribute('role', 'listbox');
  for (const color of TRACK_PALETTE) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'color-swatch';
    b.style.background = color;
    b.dataset.color = color;
    b.setAttribute('role', 'option');
    b.setAttribute('aria-label', color);
    b.setAttribute('aria-selected', String(color.toLowerCase() === String(track.color).toLowerCase()));
    b.addEventListener('click', () => {
      if (findTrack(track.id)) setTrackColor(track.id, color);
      close();
    });
    grid.appendChild(b);
  }
  popover.appendChild(grid);
  popover.addEventListener('keydown', (e) => {
    const items = [...grid.children];
    const i = items.indexOf(document.activeElement);
    const cols = 6;
    const move = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
    if (move) {
      e.preventDefault();
      items[(i + move + items.length) % items.length].focus();
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
  document.body.appendChild(popover);
  const w = popover.offsetWidth || 170;
  const h = popover.offsetHeight || 70;
  popover.style.left = `${Math.max(4, Math.min(clientX, window.innerWidth - w - 4))}px`;
  popover.style.top = `${Math.max(4, Math.min(clientY + 8, window.innerHeight - h - 4))}px`;
  const first = grid.querySelector('[aria-selected="true"]') || grid.firstChild;
  // Focus after the opening mousedown finished (its default action would move focus to <body>).
  setTimeout(() => {
    if (first.isConnected) first.focus();
    document.addEventListener('mousedown', onOutside, true);
  }, 0);
  document.addEventListener('keydown', onDocKey, true);
}

export function isTrackColorPopoverOpen() {
  return !!popover;
}
