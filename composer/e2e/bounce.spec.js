/**
 * Bounce: track / clips / loop region -> POST /api/bounce -> a new track with the file.
 */
import { test, expect, mockApi, getState, getHistory, trackY, timeX } from './fixtures.js';

const clip = (id, filename, startTime, extra = {}) => ({ id, filename, startTime, offset: 0, duration: 2, loopCount: 1, meta: {}, ...extra });
const project = {
  version: 2, name: 'bounce', bpm: 120, timeSignature: [4, 4], masterVolume: 1, generationOpts: {},
  loopRegion: { start: 0.5, end: 1.5 },
  tracks: [
    { id: 't1', name: 'Keys', volume: 0.5, pan: -0.5, automation: [], clips: [clip('c1', 'Loops/beat.wav', 1), clip('c2', 'Loops/beat.wav', 3, { gain: 3 })] },
    { id: 't2', name: 'Pad', volume: 1, pan: 0, automation: [], clips: [clip('c3', 'pad.wav', 0)] },
  ],
};

async function setup(page) {
  await page.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('composer_autosave', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, project);
  const api = await mockApi(page);
  const posts = [];
  await page.route('**/api/bounce', (route) => {
    const body = JSON.parse(route.request().postData());
    posts.push(body);
    const filename = `Bounced/${body.name}${posts.length > 1 ? `_${posts.length}` : ''}.wav`;
    api.clips.push(filename);
    return route.fulfill({ json: { filename, duration: body.end - body.start, sampleRate: 44100 } });
  });
  await page.goto('/');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(2);
  return posts;
}

const canvas = async (page) => page.locator('#timeline-canvas').boundingBox();

test('Bounce Track: the track as heard becomes one clip on a new track below, the original muted, one undo', async ({ page, pageErrors }) => {
  const posts = await setup(page);
  const box = await canvas(page);
  await page.mouse.click(box.x + 60, box.y + trackY(0) - 30, { button: 'right' }); // track header
  await page.click('#context-menu .ctx-item[data-action="track-bounce"]');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(3);
  expect(posts[0]).toMatchObject({ start: 1, end: 5, name: 'Keys bounce' });
  expect(posts[0].project.tracks[0]).toMatchObject({ volume: 0.5, pan: -0.5 });
  expect(posts[0].project.tracks[0].clips[1].gain).toBe(3);
  const state = await getState(page);
  expect(state.tracks.map((t) => t.name)).toEqual(['Keys', 'Keys (bounced)', 'Pad']);
  expect(state.tracks[0].mute).toBe(true);
  expect(state.tracks[1].clips[0]).toMatchObject({ filename: 'Bounced/Keys bounce.wav', startTime: 1, offset: 0 });
  expect(state.tracks[1].volume).toBe(1);
  expect((await getHistory(page)).undoLabel).toBe('Bounce track');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(2);
  expect((await getState(page)).tracks[0].mute).toBeFalsy();
  expect(pageErrors).toEqual([]);
});

test('Bounce Clips mutes the clips; Bounce Loop Region mutes nothing', async ({ page, pageErrors }) => {
  const posts = await setup(page);
  const box = await canvas(page);
  await page.keyboard.press('Control+a');
  await page.mouse.click(box.x + timeX(1.5), box.y + trackY(0), { button: 'right' });
  await page.click('#context-menu .ctx-item[data-action="bounce-clips"]');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(3);
  expect(posts[0]).toMatchObject({ start: 0, end: 5 });
  expect(posts[0].project.tracks.map((t) => t.clips.length)).toEqual([2, 1]);
  let state = await getState(page);
  expect(state.tracks.flatMap((t) => t.clips).filter((c) => c.mute).length).toBe(3);
  expect((await getHistory(page)).undoLabel).toBe('Bounce 3 clips');

  await page.mouse.click(box.x + timeX(8), box.y + trackY(0), { button: 'right' }); // empty timeline
  await page.click('#context-menu .ctx-item[data-action="bounce-region"]');
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(4);
  expect(posts[1]).toMatchObject({ start: 0.5, end: 1.5, name: 'Region bounce' });
  state = await getState(page);
  expect(state.tracks[3].name).toBe('Region (bounced)');
  expect(state.tracks.filter((t) => t.mute).length).toBe(0);
  expect(pageErrors).toEqual([]);
});
