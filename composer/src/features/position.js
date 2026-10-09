/**
 * LCD position readout in the transport bar: bar.beat.tick and mm:ss.mmm of the playhead.
 * Clicking swaps which one is large. Updated from the overlay loop (≤ 30 fps while playing,
 * and on every seek / redraw), touching the DOM only when the text changes.
 */
import { addOverlayListener } from '../engine.js';
import * as player from '../audio/player.js';
import { doc } from '../store.js';
import { formatPosition, formatClock } from '../model/ruler.js';

const INTERVAL_MS = 1000 / 30;

let primary = 'bars';
let els = null;
let lastUpdate = 0;

function render(force = false) {
  if (!els) return;
  const now = performance.now();
  if (!force && player.isPlaying() && now - lastUpdate < INTERVAL_MS) return;
  lastUpdate = now;
  const t = player.getPlayhead();
  const bars = formatPosition(t, doc.bpm, doc.timeSignature);
  const clock = formatClock(t);
  const [big, small] = primary === 'bars' ? [bars, clock] : [clock, bars];
  if (els.primary.textContent !== big) els.primary.textContent = big;
  if (els.secondary.textContent !== small) els.secondary.textContent = small;
  const label = `Playhead at bar ${bars}, ${clock}`;
  if (els.button.getAttribute('aria-label') !== label && !player.isPlaying()) els.button.setAttribute('aria-label', label);
}

export function getPositionPrimary() { return primary; }

/** @param {{primary?: 'bars'|'time', onChange?: (primary) => void}} opts */
export function initPositionDisplay({ primary: initial = 'bars', onChange } = {}) {
  const button = document.getElementById('position-lcd');
  if (!button) return;
  els = { button, primary: document.getElementById('lcd-primary'), secondary: document.getElementById('lcd-secondary') };
  primary = initial === 'time' ? 'time' : 'bars';
  button.addEventListener('click', () => {
    primary = primary === 'bars' ? 'time' : 'bars';
    render(true);
    if (onChange) onChange(primary);
  });
  addOverlayListener(() => {
    render();
    return false;
  });
  render(true);
}
