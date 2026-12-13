#!/usr/bin/env node
// Release gate: every check CI runs, in order, stopping at the first failure.
// Run from anywhere: `cd composer && npm run gate` (needs uv and Playwright's Chromium).
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const composer = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(composer, '..');

const steps = [
  ['ruff', root, 'uvx ruff@0.17.7 check'],
  ['pytest', root, 'uv run pytest composer/tests -m "not perf" -q'],
  ['eslint', composer, 'npm run lint'],
  ['vitest', composer, 'npm test'],
  ['build', composer, 'npm run build'],
  ['playwright', composer, 'npm run e2e'],
  ['integration', composer, 'npx playwright test -c playwright.integration.config.js'], // real backend, uses the build above
];

for (const [name, cwd, cmd] of steps) {
  console.log(`\n=== ${name}: ${cmd}`);
  const started = Date.now();
  const r = spawnSync(cmd, { cwd, shell: true, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`\nGATE FAILED at ${name} (exit ${r.status})`);
    process.exit(r.status || 1);
  }
  console.log(`=== ${name} ok (${((Date.now() - started) / 1000).toFixed(1)} s)`);
}
console.log('\nGATE PASSED');
