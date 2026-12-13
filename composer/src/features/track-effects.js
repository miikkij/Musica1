/**
 * Track Effects dialog (track menu): the 3-band EQ and the reverb send of one track
 * (model/effects.js, contract 2). Sliders apply live while playing (the store's `change`
 * resyncs the mixer); OK commits once ("Track effects", one undo step), Cancel or Escape
 * restores what was there.
 */
import { findTrack, commit, touch } from '../store.js';
import { showDialog } from '../toast.js';
import {
  sanitizeEq, sanitizeSend, EQ_LIMIT_DB, MID_FREQ_MIN, MID_FREQ_MAX, MID_FREQ_DEFAULT,
} from '../model/effects.js';
import { reverbIR } from '../audio/reverb.js';

const ROWS = [
  { id: 'low', label: 'Low (200 Hz shelf)', min: -EQ_LIMIT_DB, max: EQ_LIMIT_DB, step: 0.5, unit: 'dB' },
  { id: 'mid', label: 'Mid (peak)', min: -EQ_LIMIT_DB, max: EQ_LIMIT_DB, step: 0.5, unit: 'dB' },
  { id: 'midFreq', label: 'Mid frequency', min: MID_FREQ_MIN, max: MID_FREQ_MAX, step: 10, unit: 'Hz' },
  { id: 'high', label: 'High (6 kHz shelf)', min: -EQ_LIMIT_DB, max: EQ_LIMIT_DB, step: 0.5, unit: 'dB' },
  { id: 'reverb', label: 'Reverb send', min: 0, max: 100, step: 1, unit: '%' },
];

function readout(id, v) {
  if (id === 'reverb') return `${Math.round(v)} %`;
  if (id === 'midFreq') return v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`;
  return `${v > 0 ? '+' : ''}${Number(v).toFixed(1)} dB`;
}

function valuesOf(track) {
  const eq = sanitizeEq(track.eq) || { low: 0, mid: 0, midFreq: MID_FREQ_DEFAULT, high: 0 };
  return { ...eq, reverb: Math.round(sanitizeSend(track.reverb) * 100) };
}

function applyValues(track, v) {
  const eq = sanitizeEq({ low: v.low, mid: v.mid, midFreq: v.midFreq, high: v.high });
  if (eq) track.eq = eq; else delete track.eq;
  const send = sanitizeSend(v.reverb / 100);
  if (send) track.reverb = send; else delete track.reverb;
}

export function openTrackEffects(trackId) {
  const track = findTrack(trackId);
  if (!track) return;
  reverbIR(); // start loading the impulse response
  const before = { eq: track.eq ? { ...track.eq } : undefined, reverb: track.reverb };
  const values = valuesOf(track);
  const html = `<div class="fx-grid">${ROWS.map((r) => `
    <label class="fx-row" for="fx-${r.id}"><span class="fx-label">${r.label}</span>
      <input type="range" id="fx-${r.id}" min="${r.min}" max="${r.max}" step="${r.step}">
      <output class="fx-value" id="fx-${r.id}-out"></output></label>`).join('')}
    <p class="fx-note">The EQ comes first in the track (before volume and pan); the reverb is shared by all tracks. Export renders both the same way.</p></div>`;
  let committed = false;
  const restore = () => {
    if (before.eq) track.eq = before.eq; else delete track.eq;
    if (before.reverb) track.reverb = before.reverb; else delete track.reverb;
    touch();
  };
  showDialog(`Effects: ${track.name}`, html, [
    { label: 'Reset', action: () => {
      for (const r of ROWS) {
        const el = document.getElementById(`fx-${r.id}`);
        if (el) { el.value = String(r.id === 'midFreq' ? MID_FREQ_DEFAULT : 0); el.dispatchEvent(new Event('input')); }
      }
      return false; // keep the dialog open
    } },
    { label: 'Cancel', action: () => {} },
    { label: 'OK', primary: true, action: () => {
      committed = true;
      const changed = JSON.stringify(before) !== JSON.stringify({ eq: track.eq, reverb: track.reverb });
      if (changed) commit('Track effects');
    } },
  ], { onClose: () => { if (!committed) restore(); } });
  for (const r of ROWS) {
    const el = document.getElementById(`fx-${r.id}`);
    const out = document.getElementById(`fx-${r.id}-out`);
    if (!el) continue;
    el.value = String(values[r.id]); // a DOM property, never HTML
    out.textContent = readout(r.id, values[r.id]);
    el.addEventListener('input', () => {
      values[r.id] = Number(el.value);
      out.textContent = readout(r.id, values[r.id]);
      applyValues(track, values);
      touch(); // live: the mixer follows while playing
    });
  }
}
