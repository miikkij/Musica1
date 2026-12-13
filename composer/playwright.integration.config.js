import { defineConfig, devices } from '@playwright/test';

// Integration suite: the built frontend (dist/) served by the REAL backend on throwaway
// folders (composer/tests/integration_server.py), no Gradio, no models. Catches what the
// mocked e2e suite can't: API shapes, file handling, save/load, export, trash.
// Run with `npm run e2e:integration` (builds first; needs uv). INTEGRATION_PORT moves it.
const PORT = Number(process.env.INTEGRATION_PORT) || 8765;
// CI installed the backend without torch: run it as installed, never re-sync (that would add torch).
const UV_RUN = process.env.CI ? 'uv run --frozen --no-sync' : 'uv run';

export default defineConfig({
  testDir: './e2e/integration',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}/`,
    viewport: { width: 1400, height: 800 },
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'integration',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1400, height: 800 },
        launchOptions: { args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
      },
    },
  ],
  webServer: {
    command: `${UV_RUN} python -m composer.tests.integration_server --port ${PORT}`,
    cwd: '..',
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
