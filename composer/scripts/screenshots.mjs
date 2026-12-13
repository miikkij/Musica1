#!/usr/bin/env node
/**
 * README screenshots (docs/images/*.png) from the running app, so they can be made again
 * after the UI changes:
 *
 *   uv run python -m composer.server.app      # the real backend on :8000
 *   cd composer && npx vite                    # dev page on :3000 (has window.__musica)
 *   node scripts/screenshots.mjs [--base http://localhost:3000] [--out ../docs/images]
 *
 * The demo project is built from the generations folder's clips (the default Foundation
 * loops); a clip that isn't there is left out. It is seeded into a fresh browser profile's
 * autosave, so the user's own autosave and projects are never touched. Start ACE Music
 * first to show its generator in the Generate panel. "Play MIDI with an Instrument" renders
 * one MIDI clip (MIDI/<instrument>-<hash>.wav, a derived file that cleanup can remove).
 */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const here = dirname(fileURLToPath(import.meta.url));
const BASE = opt('base', 'http://localhost:3000');
const OUT = resolve(opt('out', resolve(here, '../../docs/images')));
const VIEW = { width: 1600, height: 900 };
// e2e/fixtures.js LAYOUT: ruler 40, header 160, track 90 + gap 2, 80 px/s at the default zoom.
const timeX = (t) => 160 + t * 80;
const trackY = (i) => 40 + i * 92 + 45;

const FILES = {
  vocal: 'Female_Vocal_Texture_chord_progression_F_minor_8_bars_128BPM_-1.wav',
  saw: 'Saw_Warm_Synth_dance_chord_progression_with_top_melody_with_quarter-beat_gate_high_reverb_with_falling_high-cut_F_minor_8_bars_128BPM_-1.wav',
  buzzy: 'Buzzy_Synth_Square_arp_chord_progression_high_reverb_with_quarter-beat_gate_F_minor_8_bars_128BPM_-1.wav',
  pluck: 'Bell_Pluck_Bright_simple_dance_chord_progression_with_rising_low-pass_F_minor_8_bars_128BPM_-1.wav',
  lead: 'Warm_Synth_Saw_simple_catchy_melody_only_with_rising_low-pass_F_minor_8_bars_128BPM_-1.wav',
  lead2: 'Bright_Sine_Pluck_medium_speed_strummed_chord_progression_with_melody_medium_reverb_F_minor_8_bars_128BPM_-1.wav',
  sax: 'Alto_Sax_Warm_Breathy_Smooth_Rich_Vintage_Complex_Melody_Low_Reverb_8_Bars_120_BPM_F_major_F_minor_8_bars_128BPM_-1.wav',
  flute: 'Pan_Flute_Airy_Warm_Soft_Breathy_Spacey_Melody_High_Reverb_Medium_Delay_Slow_Speed_8_Bars_100_BPM_A_minor_F_minor_8_bars_128BPM_-1.wav',
  sub: 'Sub_Bass_Punchy_Tight_Dark_Bassline_Staccato_F_minor_8_bars_128BPM_-1.wav',
  reese: 'Reese_Bass_Dark_Deep_Thick_Low_Distortion_Bassline_F_minor_8_bars_128BPM_-1.wav',
};

let n = 0;
let listing = new Map(); // filename -> GET /api/clips entry
// As a library drop makes it (features/library/drag.js clipPayload): the MIDI path in meta.
const clip = (file, startTime, loopCount = 1, extra = {}) => {
  const entry = listing.get(FILES[file]);
  return {
    id: `demo-${++n}`, filename: FILES[file], startTime, offset: 0, duration: entry?.duration || 15, loopCount,
    meta: { ...(entry?.midi ? { midi: entry.midi } : {}), ...(entry?.meta?.bpm ? { bpm: entry.meta.bpm } : {}) },
    ...extra,
  };
};

function demoProject(available) {
  const has = (c) => available.has(c.filename);
  const track = (id, name, color, clips, extra = {}) => ({
    id, name, color, volume: 0.8, pan: 0, mute: false, solo: false, automation: [], ...extra, clips: clips.filter(has),
  });
  const tracks = [
    track('t-vocal', 'Vocal Texture', '#8e44ad', [clip('vocal', 0, 4)], { pan: -0.3 }),
    track('t-chords', 'Chords', '#2e86de', [clip('saw', 0, 2), clip('buzzy', 30, 2)]),
    track('t-pluck', 'Pluck', '#27ae60', [clip('pluck', 15, 3, { fadeIn: 1.5 })], {
      pan: 0.35, eq: { low: -3, mid: 2, midFreq: 1800, high: 3 }, reverb: 0.3,
      automation: { visible: true, points: [{ time: 0, value: 0.55 }, { time: 15, value: 0.8 }, { time: 45, value: 0.8 }, { time: 60, value: 0.35 }] },
    }),
    track('t-lead', 'Lead', '#f1c40f', [clip('lead', 15), clip('lead2', 45, 1, { fadeOut: 2 })], {
      takesVisible: true,
      takes: [
        { id: 'take-1', name: 'Take 1', clips: [clip('sax', 15)].filter(has) },
        { id: 'take-2', name: 'Take 2', clips: [clip('flute', 15)].filter(has) },
      ].filter((t) => t.clips.length),
    }),
    track('t-sub', 'Sub Bass', '#e94560', [clip('sub', 15, 3)]),
    track('t-reese', 'Reese', '#e67e22', [clip('reese', 30, 2, { fadeOut: 3 })]),
  ];
  return {
    version: 2, name: 'Midnight Drive', bpm: 128, timeSignature: [4, 4], masterVolume: 0.9,
    loopRegion: { start: 30, end: 45 },
    markers: [
      { id: 'm1', time: 0, name: 'Intro', color: '#2ecc71' },
      { id: 'm2', time: 15, name: 'Build', color: '#f1c40f' },
      { id: 'm3', time: 30, name: 'Drop', color: '#e94560', prompt: 'driving synthwave drop, gated snare, big pads' },
      { id: 'm4', time: 45, name: 'Outro', color: '#8e44ad' },
    ],
    keyNote: 'F', keyScale: 'minor', generationOpts: {},
    tracks,
  };
}

async function shot(locatorOrPage, name, options = {}) {
  const path = resolve(OUT, name);
  await locatorOrPage.screenshot({ path, ...options });
  console.log(`wrote ${path}`);
}

/** Screenshot the union of some elements' boxes, padded, clamped to the viewport. */
async function shotAround(page, locators, name, pad = 12) {
  const boxes = (await Promise.all(locators.map((l) => l.boundingBox()))).filter(Boolean);
  const x0 = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad);
  const y0 = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad);
  const x1 = Math.min(VIEW.width, Math.max(...boxes.map((b) => b.x + b.width)) + pad);
  const y1 = Math.min(VIEW.height, Math.max(...boxes.map((b) => b.y + b.height)) + pad);
  await shot(page, name, { clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } });
}

async function openSubmenu(page, group, kind = 'clip') {
  const parent = page.locator(`#context-menu .ctx-parent[data-kind="${kind}"][data-submenu="${group}"]`);
  await parent.hover();
  await parent.locator('.ctx-submenu').waitFor({ state: 'visible' });
  return parent;
}

/** Page coordinates of a canvas point (x, y relative to #timeline-canvas). */
async function at(page, x, y) {
  const b = await page.locator('#timeline-canvas').boundingBox();
  return [b.x + x, b.y + y];
}

/** Run an action-registry command through the palette (Ctrl+K). */
async function runCommand(page, text, id) {
  await page.locator('#playlist-container').focus();
  await page.keyboard.press('Control+k');
  await page.locator('.palette-input').fill(text);
  const item = page.locator('.palette-item', { hasText: new RegExp(text, 'i') }).first();
  await item.waitFor({ state: 'visible' });
  await item.click();
  if (id) console.log(`ran ${id}`);
}

async function closeMenus(page) {
  for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
}

let currentPage = null;

async function main() {
  mkdirSync(OUT, { recursive: true });
  const clips = await (await fetch(`${BASE}/api/clips`)).json();
  const available = new Set(clips.map((c) => c.filename));
  listing = new Map(clips.map((c) => [c.filename, c]));
  const project = demoProject(available);
  const missing = Object.values(FILES).filter((f) => !available.has(f));
  if (missing.length) console.warn(`not in the generations folder, left out: ${missing.join(', ')}`);

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1 });
  await context.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, project);
  const page = await context.newPage();
  currentPage = page;
  page.on('pageerror', (e) => console.warn('page error:', e.message));
  await page.goto(BASE);
  await page.waitForFunction(() => window.__musica?.getState().tracks.length > 0);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500); // waveforms

  // Generate panel: ACE Music Flash (when running), Full song, a prompt.
  const gens = await page.locator('#gen-generator option').evaluateAll((o) => o.map((x) => x.value));
  if (gens.includes('ace_music')) {
    await page.selectOption('#gen-generator', 'ace_music');
    await page.selectOption('#gen-mode', 'song').catch(() => {});
  }
  await page.fill('#gen-prompt', 'synthwave, driving bass, warm analog pads, gated snare, female vocal');

  // 1. Clip menu with the AI submenu (default zoom: known geometry).
  await page.mouse.click(...(await at(page, timeX(5), trackY(1))), { button: 'right' });
  const ai = await openSubmenu(page, 'ai');
  await page.waitForTimeout(200);
  await shotAround(page, [page.locator('#context-menu'), ai.locator('.ctx-submenu')], 'context-menu.png');
  await closeMenus(page);

  // 2. The whole arrangement (hero) and the sidebar.
  await page.click('#btn-zoom-fit');
  const box = await page.locator('#timeline-canvas').boundingBox();
  const fitPps = (box.width - 160) / 60;
  await page.mouse.click(box.x + 160 + 37.5 * fitPps * 0.97, box.y + 30);
  await page.locator('#gen-prompt').blur();
  await page.waitForTimeout(800);
  await shot(page, 'composer.png');
  await shot(page.locator('#sidebar'), 'sidebar.png');

  // 3. Export dialog.
  await page.click('#btn-export');
  const exportBox = page.locator('.dialog-box').last();
  await exportBox.waitFor({ state: 'visible' });
  await page.waitForTimeout(200);
  await shot(exportBox, 'export-dialog.png');
  await closeMenus(page);

  // 4. Command palette.
  await page.locator('#playlist-container').focus();
  await page.keyboard.press('Control+k');
  await page.locator('.palette-input').fill('take');
  await page.waitForTimeout(200);
  await shot(page.locator('.palette'), 'command-palette.png');
  await closeMenus(page);

  // 5. Track effects (EQ, reverb) of the Pluck track.
  await page.click('#btn-zoom-fit');
  const tracksNow = await page.evaluate(() => window.__musica.getState().tracks.map((t) => t.name));
  const pluckIndex = tracksNow.indexOf('Pluck');
  if (pluckIndex >= 0) {
    // The header's name row (no lanes above the Pluck track); Fit doesn't change heights.
    await page.mouse.click(box.x + 80, box.y + trackY(pluckIndex) - 30, { button: 'right' });
    const fx = page.locator('#context-menu .ctx-item[data-kind="track"][data-action="track-effects"]');
    if (await fx.count()) {
      await fx.click();
      const fxBox = page.locator('.dialog-box').last();
      await fxBox.waitFor({ state: 'visible' });
      await page.waitForTimeout(200);
      await shot(fxBox, 'track-effects.png');
      await page.locator('.dialog-box .dialog-cancel').last().click();
    }
    await closeMenus(page);
  }

  // 6. A MIDI clip from the Chords clip's MIDI (basic-pitch), then its piano roll, through
  // palette commands on the selected clip. x at 2-5 s hits the clips at any zoom; track
  // heights don't depend on it.
  const chordsIndex = tracksNow.indexOf('Chords');
  if (chordsIndex >= 0) {
    const before = await page.evaluate(() => window.__musica.getState().tracks.length);
    await page.mouse.click(...(await at(page, timeX(5), trackY(chordsIndex))));
    await runCommand(page, 'Play the selected clip', 'midi-play');
    await page.locator('.dialog-list-item', { hasText: /electric piano/i }).first().click();
    await page.waitForFunction((b) => window.__musica.getState().tracks.length > b, before, { timeout: 60000 });
    const state = await page.evaluate(() => window.__musica.getState());
    const midiTrack = state.tracks.findIndex((t) => t.clips.some((c) => c.synth));
    const midiClip = state.tracks[midiTrack].clips.find((c) => c.synth);
    await page.waitForTimeout(800);
    await page.mouse.click(...(await at(page, timeX(midiClip.startTime + 2), trackY(midiTrack))));
    await runCommand(page, 'Edit the notes', 'midi-edit');
    const roll = page.locator('.piano-roll');
    await roll.waitFor({ state: 'visible' });
    await page.waitForTimeout(400);
    await shot(roll, 'piano-roll.png');
    await page.locator('.piano-roll .dialog-cancel').last().click();
  }

  await browser.close();
}

main().catch(async (err) => {
  console.error(err);
  // What the page looked like when it failed.
  await currentPage?.screenshot({ path: resolve(OUT, 'screenshots-failure.png') }).catch(() => {});
  process.exit(1);
});
