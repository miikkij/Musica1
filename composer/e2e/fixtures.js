/**
 * Shared E2E helpers: a generated WAV fixture, a mocked /api, and canvas helpers.
 */
import { test as base, expect } from '@playwright/test';

/** 16-bit mono PCM WAV with an amplitude-modulated sine, generated in memory. */
export function makeWav(seconds = 2, sampleRate = 44100, freq = 220) {
  const n = Math.floor(seconds * sampleRate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const env = Math.abs(Math.sin((Math.PI * 2 * i) / sampleRate));
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 12000 * env), 44 + i * 2);
  }
  return buf;
}

/**
 * Mock every /api route the composer uses. Returns the in-memory backend state
 * (saved projects, PUT bodies) so tests can assert on requests.
 */
export async function mockApi(page, { clips = ['Loops/beat.wav', 'pad.wav'], projects = {} } = {}) {
  const wav = makeWav();
  const api = { clips: [...clips], projects: { ...projects }, puts: [] };
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const path = decodeURIComponent(new URL(req.url()).pathname);

    if (path === '/api/clips') {
      return route.fulfill({
        json: api.clips.map((f) => ({
          filename: f,
          name: f.split('/').pop(),
          folder: f.includes('/') ? f.split('/').slice(0, -1).join('/') : '',
          duration: 2,
          sampleRate: 44100,
          modified: 0,
        })),
      });
    }
    if (path.startsWith('/api/clips/')) {
      const f = path.slice('/api/clips/'.length);
      if (!api.clips.includes(f)) return route.fulfill({ status: 404, json: { detail: 'Clip not found' } });
      return route.fulfill({ body: wav, contentType: 'audio/wav' });
    }
    if (path === '/api/project') return route.fulfill({ json: Object.keys(api.projects) });
    if (path.startsWith('/api/project/')) {
      const name = path.slice('/api/project/'.length);
      if (req.method() === 'PUT') {
        const body = JSON.parse(req.postData());
        api.projects[name] = body;
        api.puts.push({ name, body });
        return route.fulfill({ json: { status: 'saved', name } });
      }
      if (api.projects[name]) return route.fulfill({ json: api.projects[name] });
      return route.fulfill({ status: 404, json: { detail: 'Project not found' } });
    }
    if (path === '/api/events') {
      // SSE channel (Session 1): an empty stream; EventSource will just reconnect.
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': ok\n\n' });
    }
    return route.fulfill({ status: 404, json: { detail: `unmocked ${path}` } });
  });
  return api;
}

/** Layout constants mirrored from engine.js (canvas CSS px). */
export const LAYOUT = { ruler: 40, header: 160, track: 90, gap: 2, pps: 80 };

/** Canvas-relative y of the middle of track `i` (no automation lanes, no scroll). */
export const trackY = (i) => LAYOUT.ruler + i * (LAYOUT.track + LAYOUT.gap) + 45;
/** Canvas-relative x of timeline second `t` at default zoom, no horizontal scroll. */
export const timeX = (t) => LAYOUT.header + t * LAYOUT.pps;

/** Drag a library item onto the timeline canvas with real HTML5 drag-and-drop. */
export async function dragClipToTimeline(page, filename, x, y) {
  const item = page.locator('#clip-list li', { has: page.locator(`.clip-name[data-filename="${filename}"]`) });
  await item.dragTo(page.locator('#timeline-canvas'), { targetPosition: { x, y } });
}

/**
 * Click New; when the project has unsaved changes, confirm the "Unsaved changes" dialog.
 * (The dialog only appears while dirty, and synchronously on the click.)
 */
export async function newProject(page) {
  await page.click('#btn-new');
  const discard = page.locator('.dialog-box button', { hasText: 'Discard and start new' });
  if (await discard.count()) await discard.click();
}

/** Open a context-menu submenu ("ai", "tempo", "loop") by hovering its parent item. */
export async function openSubmenu(page, group, kind = 'clip') {
  const parent = page.locator(`#context-menu .ctx-parent[data-kind="${kind}"][data-submenu="${group}"]`);
  await parent.hover();
  await expect(parent.locator('.ctx-submenu')).toBeVisible();
}

export const getState = (page) => page.evaluate(() => window.__musica.getState());
export const getHistory = (page) => page.evaluate(() => window.__musica.getHistory());
export const getTransport = (page) => page.evaluate(() => window.__musica.getTransport());

/** Test fixture that fails the test on any uncaught page error. */
export const test = base.extend({
  pageErrors: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await use(errors);
    expect(errors, 'uncaught page errors').toEqual([]);
  },
});

export { expect };
