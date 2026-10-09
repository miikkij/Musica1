import { defineConfig, devices } from '@playwright/test';

// E2E smoke tests: Chromium against the Vite dev server with /api mocked in each test,
// so no backend, models or GPU are needed. Run with `npm run e2e`.
// E2E_PORT lets two checkouts (e.g. parallel worktrees) run the suite at the same time.
const PORT = Number(process.env.E2E_PORT) || 4173;

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}/`,
    viewport: { width: 1400, height: 800 },
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1400, height: 800 },
        launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
      },
    },
  ],
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
