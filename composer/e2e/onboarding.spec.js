import {
  test, expect, mockApi, dragClipToTimeline, getState, trackY, timeX, newProject, makeWav,
} from './fixtures.js';

test('onboarding card: shown on an empty project, focuses the prompt, opens help, hides once a clip exists', async ({ page, pageErrors }) => {
  await mockApi(page);
  await page.goto('/');
  const card = page.locator('.onboarding');
  await expect(card).toBeVisible();
  await expect(card.locator('li')).toHaveText([/^Generate a loop/, /^Drag it here/, /^Press Space/]);

  await card.locator('.onboarding-generate').click();
  await expect(page.locator('#gen-prompt')).toBeFocused();

  await card.locator('.onboarding-help').click();
  await expect(page.locator('.dialog-title', { hasText: 'Help' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Dropping onto the card area still reaches the timeline.
  await dragClipToTimeline(page, 'pad.wav', timeX(2) + 4, trackY(0));
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  await expect(card).toBeHidden();

  // Back to an empty project: the card returns.
  await newProject(page);
  await expect(card).toBeVisible();
});

test('onboarding card never shows while a project is loading', async ({ page, pageErrors }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('composer_autosave', JSON.stringify({
      version: 2, bpm: 120, tracks: [{ id: 't1', name: 'Pad', clips: [{ id: 'c1', filename: 'pad.wav', startTime: 0, duration: 2, loopCount: 1 }] }],
    }));
  });
  await mockApi(page);
  let release;
  const held = new Promise((r) => { release = r; });
  const wav = makeWav();
  await page.route('**/api/clips/pad.wav', async (route) => {
    await held;
    await route.fulfill({ body: wav, contentType: 'audio/wav' });
  });
  await page.goto('/');
  await expect(page.locator('.onboarding')).toHaveCount(1);
  // The restore is waiting for the audio: no card, even though no track is loaded yet.
  await page.waitForTimeout(400);
  await expect(page.locator('.onboarding')).toBeHidden();
  release();
  await expect.poll(async () => (await getState(page)).tracks.length).toBe(1);
  await expect(page.locator('.onboarding')).toBeHidden();
});
