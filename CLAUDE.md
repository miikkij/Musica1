# CLAUDE.md — Musica1

Musica1 is an AI music composition suite built on [RC Stable Audio Tools](https://github.com/RoyalCities/RC-stable-audio-tools): a Gradio audio-generation UI plus our own browser multi-track composer/DAW.

**Two services run side by side:**
- **Gradio app** (port 7860): AI audio generation from text prompts (upstream, plus our "Send to Composer" button).
- **Composer app** (port 8000): FastAPI backend + Canvas DAW frontend (ours). Runs without Gradio too (ACE Music, arranging).

## Where things are documented

| Read this | For |
|---|---|
| `composer/src/CLAUDE.md` | Frontend: file map, store/undo, timeline engine, playback, library, dialogs, action registry, AI action placement |
| `composer/server/CLAUDE.md` | Backend: file map, `config.json` keys, security, generators (RC Gradio, ACE-Step, ACE Music), jobs, audio tools, import, takes/cleanup |
| `docs/contracts.md` | What both sides must agree on: clip identifier, gain law and fades/crossfades, project format v2, SSE events, optional heavy deps |
| `docs/dependencies.md` | Python pins and why, `audio-ml`, config overrides (env vars), advisories, upstream watch, external generator versions |
| `docs/ace-music-prompting.md` | Song prompts for ACE Music: rules, measurements, symptoms, sources. Skills `make-songs`, `explore-song-prompts` in `.claude/skills/` |
| `docs/known-limitations.md` | Known limitations and a feature overview |
| `CHANGELOG.md` ("Musica1" section) | History; `README.md` is the user guide |

Nested CLAUDE.md files load when you work in their folder; read the one for the side you change.

## Repository layout

```
Musica1/
├── run_gradio.py, stable_audio_tools/   # Upstream Gradio app + library (interface/gradio.py: Send to Composer)
├── composer/                            # The Composer (ours)
│   ├── server/                          # FastAPI backend          -> composer/server/CLAUDE.md
│   ├── src/                             # Vanilla JS frontend      -> composer/src/CLAUDE.md
│   ├── test/ tests/ e2e/                # Vitest / pytest / Playwright (e2e/integration: real backend)
│   ├── scripts/                         # gate.mjs (release gate), check-node.mjs, screenshots.mjs (README images)
│   └── dist/                            # Built frontend (served by FastAPI)
├── generations/ projects/ models/       # Clips (shared by both apps), saved projects, model weights
├── config.json                          # Shared config (keys: composer/server/CLAUDE.md)
├── pyproject.toml / uv.lock             # Python deps (uv); setup.py is upstream's, kept for merges
├── setup.bat|.sh, start.bat|.sh         # Setup (needs only uv) and launchers (--no-gradio, --ace-music)
├── start_ace_step.bat, start_ace_music*.bat
├── tools/                               # audit_check.py (+ audit-accepted.json), upstream_deps.py, songs.py (song prompts -> MP3s)
└── docs/                                # contracts, dependencies, limitations; superpowers/ = specs and plans
```

## Rules that hold everywhere

- **Document edits go through the store** (`composer/src/store.js`): a store action or `commit(label)`, one undo step per user action; gestures commit once on pointerup. Async work captures `documentGeneration()` and gives up when it changed.
- **Contracts are shared**: change `docs/contracts.md` items on both sides with their tests (`test/fixtures/fade-curve.json` pins fades for Vitest and pytest).
- **Backend config lives in `composer/server/config.py`**; routes import it, never `app.py` (no circular imports). The static mount is last in `app.py`.
- **Every user-supplied path goes through `services/paths.safe_join()`**; projects and autosaves are untrusted input; server/file text never goes into `innerHTML` unescaped.
- **Generation errors are HTTP errors** (502 backend down/failed, 422 bad value), never 200 with an error status.
- **One EventSource** (`features/events.js`); the backend publishes with `services.events.publish()`.
- **Heavy ML imports are lazy**; without `audio-ml` features fall back or answer 501. CI has no torch.
- **External generators (ACE-Step, ACE Music) are separate installs** outside this repo: never add their dependencies to `pyproject.toml`.
- Windows: time-stretch uses Signalsmith (`python-stretch`) / librosa, not SoX.

## Development

```bash
uv run python run_gradio.py                  # Gradio (optional)
uv run python -m composer.server.app         # Composer backend (logs to .musica1_cache/logs/composer.log)
cd composer && npx vite                      # Vite dev server on :3000, proxies /api to :8000
cd composer && npm run build                 # production build; the backend then serves dist/
```

`start.bat` / `start.sh` do all of it (build only when a source is newer than `dist/`; npm is needed only then). Stop any `npx vite` you started from `composer/` before `npm ci` on Windows (a running Vite locks the rolldown binary, EPERM). First-time e2e setup: `cd composer && npx playwright install chromium`. After UI changes that show in the README images, run `node scripts/screenshots.mjs` from `composer/` (backend + `npx vite` running).

### Tests

```bash
uv run pytest composer/tests/ -q             # -m "not perf" skips the timing test; --run-slow = real models (downloads)
cd composer && npm test                      # Vitest (src/model), node mode
cd composer && npm run e2e                   # Playwright, /api mocked, own Vite on :4173 (E2E_PORT)
cd composer && npm run e2e:integration       # built page + real backend on temp folders (needs uv)
cd composer && npm run lint                  # eslint; Python: uvx ruff@0.17.7 check
cd composer && npm run gate                  # RELEASE GATE: ruff, pytest, eslint, Vitest, build, Playwright, integration
```

**CI** (`.github/workflows/ci.yml`): every push to `main`, pull requests and nightly (03:17 UTC): frontend (lint, Vitest, build, Playwright), backend (ruff + pytest on Ubuntu and Windows, installed **without torch** and without `audio-ml`: tests must pass on librosa fallbacks; check `stretch.default_engine()`), integration (built page + real backend). Nightly only: `nightly-ml` (CPU torch + `audio-ml`, `--run-slow`, perf with `MUSICA1_PERF_FACTOR=5`) and a non-blocking `audit`. `upstream.yml` watches upstream weekly. Read runs with `gh run list -R miikkij/Musica1 --branch main` (without `-R`, gh may read the `upstream` remote and list nothing).

**Release:** the full test run for a release is `npm run gate` on the release commit plus a green CI run for it. Versions in `pyproject.toml` and `composer/package.json` must match (a Vitest test checks it; `/api/health` and Help show them). Tags and publishing are the owner's.

### Python dependencies

`pyproject.toml` is the source of truth, `uv.lock` pins it (Python 3.11, `.python-version`; torch 2.8 + CUDA 12.8). Add with `uv add`; heavy ML goes in the `audio-ml` extra. After any dependency change, load a model in `run_gradio.py` and generate once before merging. Pins, caps and env overrides: `docs/dependencies.md`.

## Git remotes

- **origin** → `miikkij/Musica1` (push here)
- **upstream** → `RoyalCities/RC-stable-audio-tools` (`git pull upstream main`; keep the Send to Composer button in `gradio.py`, then update `.github/upstream-main`)

## Plan and progress (AIMEAT)

The improvement plan and its status live on the AIMEAT node (aimeat.io), in the **public** organism **Musica1** (`015fdd7b-8aea-48df-98ae-8f1eeeb21bc0`), workspace **Development** (`ws-mxkn2gjra3v`):
- `docs` → "Project analysis 2026-12-12": the full review (findings with file:line, reasoning, order of work).
- `docs` → "Project analysis 2026-12-12 (round 2)" and "ACE Music V1 Flash review (2026-12-12)": the **current** plan's reasoning (round 1 is done and kept as history).
- `plan` records: the work list, one record per item (`id` like `r2-csrf`; `round` 2 = current, records without `round` are round 1; `phase`, `area`, `status` todo/doing/done/deferred/wontfix, `priority`, `effort` S/M/L, `problem`, `fix`, `evidence`, `commits`).

Before starting improvement work, read the plan there (AIMEAT MCP: `aimeat_workspace_read` / `aimeat_organism_search`). When you finish an item, set its record to `done` with the commit hashes and publish it. The organism is public, so write nothing private there (no secrets, no personal data).

## Coding conventions

- **Frontend**: vanilla JS, no framework, ES modules, Vite. Pure logic in `src/model/*` with a Vitest test; no DOM or Web Audio there.
- **Backend**: FastAPI with Pydantic models; routes import config from `config.py`.
- **CSS**: custom properties for theming, dark theme only.
- **No alerts**: `toast()`, `dialogInfo()`, `dialogPrompt()`, `dialogSelect()`, `showDialog()` from `toast.js`, never `alert()`/`prompt()`/`confirm()`.
- **Commits**: conventional commits (feat/fix/refactor), co-authored with Claude.
- **Line endings**: frontend files are LF, batch files CRLF. Don't let editors or scripts convert them (Python text-mode writes on Windows turn LF into CRLF).
- Keyboard shortcuts are registered once in `main.js` (the action registry); the Help dialog (`H`) and the palette read them, so no shortcut table is kept here.
