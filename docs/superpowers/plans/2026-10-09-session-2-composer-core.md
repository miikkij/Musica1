# Session 2: Composer core: project integrity, undo/redo, mixer, transport, tests

> Wave 1. Runs in parallel with Session 1 (backend + upstream). Self-contained: execute end to end without asking unless genuinely blocked.

## Context — read first
1. `CLAUDE.md` (conventions: vanilla JS ES modules, no framework, no `alert/prompt/confirm` — use `toast.js`).
2. `docs/superpowers/specs/2026-10-09-next-level-report.md` — section 2 (audit findings with file:line) and **section 5 (cross-session contracts — binding)**: clip path format, effective gain formula, project format v2.

You own: `composer/src/**`, `composer/index.html`, `composer/package.json`, `composer/package-lock.json`, `composer/vite.config.js`, new `composer/test/**` / `composer/e2e/**`.
Session 1 owns the backend and may make small edits in `api.js` (generate error surfacing) and `sidebar.js` (EventSource library refresh). **Avoid restructuring `sidebar.js` and `api.js`** so their rebase stays trivial.

## Setup (Windows, PowerShell)
```powershell
git -C E:\dev\GitHub\Musica1 worktree add E:\dev\GitHub\Musica1-s2 -b feat/s2-composer-core main
cd E:\dev\GitHub\Musica1-s2\composer
npm ci
npm run build
```
For live testing run `npx vite` here; it proxies `/api` to `:8000`. Start the backend from the **main checkout** (`cd E:\dev\GitHub\Musica1; uv run python -m composer.server.app`) so real clips/projects are available. Use the browser via Playwright (task 9) or ask nothing — verify with automated checks.

## Rules
- Conventional commits, one per task (or smaller), ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- `npm test` and `npm run build` green before each commit.
- **Never push, never tag.**
- Clip URLs: build as `/api/clips/` + `filename.split('/').map(encodeURIComponent).join('/')` (filenames may contain folders after Session 1, e.g. `Loops/x.wav`).

## Tasks (in order)

### 1. Test harness + extract pure logic
- Add Vitest 5 (`npm i -D vitest@^5`), `"test": "vitest run"`. Node mode.
- Extract pure functions out of `engine.js` into small modules without DOM/audio deps, e.g. `src/model/timebase.js` (time↔px, bars↔seconds at BPM/time signature, snap), `src/model/loop.js` (fractional loop math, clip end), `src/model/automation.js` (value at time, linear interpolation, point insert/move/delete), `src/model/project.js` (serialize/deserialize/migrate). `engine.js` imports them; behaviour unchanged.
- Unit tests for each. Keep `engine.js` working at every commit.

### 2. Project format v2 — save/load that actually works (P0)
- Implement contract 3 in `src/model/project.js`: `serializeProject(state)` → v2 JSON; `deserializeProject(json)` migrating v1/autosave shapes (bare filenames, no `version`, no `id`s, missing pan/automation) to v2. Stable `id`s for tracks/clips (`crypto.randomUUID()`), preserve unknown fields (`meta`, extra keys).
- `project.js` save: send `serializeProject(getState())`; load: `deserializeProject` → `restoreState` + `setProjectBpm` + redraw + minimap. New Project clears state **and** buffer cache.
- Autosave (localStorage) uses the same serializer. **Pause autosave while restoring.** Missing clip files must NOT be dropped: keep them in the model flagged `missing`, draw a red hatched placeholder with the filename, exclude from playback, keep on save. `loadAudioBuffer` must check `res.ok`. Toast once listing missing files.
- Tests: round-trip, v1 migration fixtures (copy `projects/my-project.json` shape + a realistic autosave sample), missing-clip retention.

### 3. Undo/redo
- History of the **document model only** (tracks, clips, automation, bpm, time signature, master volume, loop region) — not playhead, zoom, selection, scroll.
- Approach: snapshot (structured clone of the serialized model) per committed action, capped at 200, or Immer patches if cleaner — pick one and justify in the commit body. One drag/resize/automation gesture = one entry (commit on pointerup). Mixer slider drags coalesce.
- Wire every mutating action (add/remove/move/resize/duplicate/loop clip, add/remove/rename/reorder track, mixer changes, automation edits, BPM change, drops from library) through a single `commit(label)` path.
- Shortcuts: Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y. Toolbar undo/redo buttons with tooltip showing the action label. Update the H help dialog.
- Tests for the history module (push, undo, redo, cap, branch truncation, gesture coalescing).

### 4. Mixer (contract 2)
- Persistent per-track node chain: sources → clip gain → automation gain → track gain → `StereoPannerNode` → master gain → destination. Built once per playback and **updated live** (mute/solo/volume/pan/master changes apply immediately, use `setTargetAtTime` to avoid clicks).
- Effective gain `master × trackVolume × automation(t)` — fix the current behaviour where automation replaces track volume (`engine.js:385-396`). Automation values 0..1, default 1.
- Track header: pan knob/slider (−1..1, double-click resets), master volume in toolbar. Persist in project v2.
- **Track delete** (header button or context menu, with `showDialog` confirmation) — `removeTrack` exists but has no UI.

### 5. Transport
- Lookahead scheduler (~100 ms window, 25 ms timer) instead of scheduling everything up front; required for loops and metronome.
- **Loop region playback**: selection in Select mode sets `loopRegion`; loop toggle (existing checkbox, currently empty handler `main.js:142-144`) loops seamlessly between region bounds. Visible region markers on ruler; draggable edges.
- **Auto-stop** at end of content (when not looping).
- **Metronome** toggle (button + `M` key if free; check existing shortcuts): short oscillator clicks, accented downbeat, follows BPM and time signature, also as optional 1-bar count-in.
- Playhead uses `ctx.outputLatency`/`baseLatency` compensation.

### 6. Layout and editing fixes
- Canvas height from total track height; vertical scrolling (wheel without modifier = vertical when content overflows, Shift+wheel = horizontal; Ctrl+wheel = zoom stays). Track headers scroll in sync. Minimap reflects vertical viewport if sensible.
- Context-menu loop action must redraw (`main.js:290`). "Loop fill" asks target length via `dialogPrompt`/`dialogSelect` instead of hard-coded ×8.
- Sanitize any `innerHTML` that includes server text (e.g. `sidebar.js:214`) — tiny change, use `textContent`.

### 7. Performance
- Audio buffer cache: LRU by estimated bytes (e.g. 1.5 GB cap), dedupe concurrent decodes (promise cache), clear on New Project.
- Waveform rendering: precompute min/max peaks per clip once (worker if easy), cache rendered waveform per clip per zoom bucket in an `OffscreenCanvas`/bitmap, only draw visible clips; during playback redraw only playhead layer (separate overlay canvas). If a `/api/clips/{path}/peaks` endpoint appears later (Session 3), keep the peaks source pluggable.

### 8. Cleanup
- Delete dead `src/timeline.js`, `src/transport.js`; remove `tone` and `waveform-playlist` from `package.json`. Bump `vite` to latest 8.x. `npm run build` bundle should not grow.

### 9. E2E smoke (Playwright)
- `npm i -D @playwright/test`, Chromium only, launch flag `--autoplay-policy=no-user-gesture-required`. Run against `vite` dev server with **API mocked via `page.route`** (fixture WAV generated in the test setup, fixture clip list) so no backend/GPU is needed.
- Expose a read-only debug hook `window.__musica = { getState, getHistory }` (dev builds only).
- Scenarios: load app → drop clip on track → move it → undo → redo → save project (assert request body is v2 with tracks/clips) → reload project → state equal; mute/pan change during playback doesn't throw; missing-clip placeholder retained after reload.
- Add `npm run e2e`. Document in `CLAUDE.md`.

### 10. Wrap-up
- Update `CLAUDE.md`: new module layout (`src/model/*`), project format v2, undo/redo, mixer, transport/metronome, shortcuts, test commands; remove fixed items from Known Limitations, add any new ones honestly.
- Rebase onto latest `main` (Session 1 may have merged: expect small conflicts in `api.js`/`sidebar.js`; keep both sides' intent). Run `npm test`, `npm run e2e`, `npm run build`, and `uv run pytest composer/tests -v` from the main venv to ensure nothing backend-side broke.
- `git -C E:\dev\GitHub\Musica1 merge --ff-only feat/s2-composer-core` (stop and report if the main checkout has conflicting uncommitted changes). Remove the worktree.
- Final message: what changed, test results, skipped/unverified items, follow-ups. **Do not push.**
