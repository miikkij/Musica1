# CLAUDE.md — Musica1

## Project Overview

Musica1 is an AI music composition suite built on top of [RC Stable Audio Tools](https://github.com/RoyalCities/RC-stable-audio-tools). It combines a Gradio-based audio generation UI with a custom-built browser-based multi-track composer/DAW.

**Two services run side by side:**
- **Gradio app** (port 7860) — AI audio generation from text prompts
- **Composer app** (port 8000) — FastAPI backend + Canvas-based DAW frontend

## Repository Structure

```
Musica1/
├── run_gradio.py                    # Gradio app entry point
├── stable_audio_tools/              # Core audio generation library
│   └── interface/gradio.py          # Gradio UI (modified: "Send to Composer" button)
├── composer/                        # Multi-track composer (our addition)
│   ├── server/                      # FastAPI backend
│   │   ├── app.py                   # App entry, router mounting, static serving
│   │   ├── config.py                # Shared config (dirs, Gradio URL/auth; env overrides)
│   │   ├── routes/                  # API endpoints
│   │   │   ├── clips.py             # Recursive list/serve, POST /notify (Send to Composer)
│   │   │   ├── events.py            # GET /api/events (SSE)
│   │   │   ├── bpm.py               # BPM detection (librosa)
│   │   │   ├── generate.py          # Proxy to Gradio generation API
│   │   │   ├── project.py           # Save/load project JSON
│   │   │   ├── export.py            # Mix tracks to single WAV
│   │   │   ├── stretch.py           # Time-stretch clips
│   │   │   └── loop.py              # Repeat/loop clips
│   │   └── services/
│   │       ├── audio.py             # BPM detection, time-stretch, numpy mix-down
│   │       ├── events.py            # In-process pub/sub: publish(event)
│   │       ├── library.py           # Recursive clip scan, metadata, mtime watcher
│   │       ├── paths.py             # safe_join(), project-name validation
│   │       └── gradio_proxy.py      # Name-based Gradio /generate client + submit() jobs
│   ├── src/                         # Frontend (vanilla JS + Vite)
│   │   ├── main.js                  # App entry: wiring, autosave, keyboard shortcuts, help
│   │   ├── store.js                 # THE document + undo history + every mutating action (commit)
│   │   ├── engine.js                # Canvas timeline view: drawing + pointer interaction
│   │   ├── model/                   # Pure logic, no DOM/audio (unit-tested in test/)
│   │   │   ├── project.js           # Project format v2: serialize / deserialize / migrate
│   │   │   ├── history.js           # Snapshot undo/redo (cap 200, coalescing)
│   │   │   ├── timebase.js          # time<->px, bars<->seconds (time signature), snap
│   │   │   ├── loop.js              # Clip loop math, passes to schedule in a window
│   │   │   ├── automation.js        # Automation value at t, point insert/move/delete
│   │   │   ├── mix.js               # Contract 2 gain law, mute/solo, equal-power pan
│   │   │   ├── transport.js         # PlaybackClock (loop wraps), metronome clicks
│   │   │   ├── peaks.js             # Multi-resolution min/max waveform peaks
│   │   │   ├── lru.js               # Byte-bounded LRU cache
│   │   │   └── ids.js               # UUIDs for tracks/clips
│   │   ├── audio/
│   │   │   ├── context.js           # The shared AudioContext
│   │   │   ├── player.js            # Lookahead scheduler, loop, auto-stop, metronome
│   │   │   ├── mixer.js             # Live node graph per track (gain, automation, pan, master)
│   │   │   ├── buffers.js           # Decoded-audio LRU cache (1.5 GB), folder-safe clip URLs
│   │   │   └── peaks-source.js      # Pluggable waveform peaks source (local by default)
│   │   ├── view/waveform.js         # Cached waveform bitmaps per clip pass and zoom
│   │   ├── sidebar.js               # Generate panel + clip library
│   │   ├── minimap.js               # Overview strip with draggable viewport
│   │   ├── toolbar.js               # Mode buttons, zoom, undo/redo buttons
│   │   ├── context-menu.js          # Right-click menu (clip items / track-header items)
│   │   ├── project.js               # Save/load/new/export UI around model/project.js
│   │   ├── toast.js                 # Toast notifications + dialog system
│   │   ├── api.js                   # Fetch wrappers for all backend endpoints
│   │   └── style.css                # Dark theme CSS
│   ├── test/                        # Vitest unit tests for src/model (+ fixtures/)
│   ├── e2e/                         # Playwright smoke tests (API mocked, no backend needed)
│   ├── index.html                   # App shell
│   ├── vite.config.js               # Vite build config with API proxy + Vitest config
│   ├── playwright.config.js         # Chromium, starts its own Vite on :4173
│   ├── package.json                 # npm scripts; dev dependencies only
│   └── dist/                        # Built frontend (served by FastAPI)
├── models/                          # Downloaded AI models
├── generations/                     # Generated WAV files (shared between both apps)
├── projects/                        # Saved composer projects (JSON)
├── config.json                      # Shared config (models_directory, generations_directory)
├── pyproject.toml / uv.lock         # Python deps (uv); setup.py is upstream's, kept for merges
├── start.bat                        # Windows launcher for both services
└── docs/superpowers/                # Design specs and implementation plans
    ├── specs/                       # Feature design documents
    └── plans/                       # Step-by-step implementation plans
```

## Key Technical Decisions

- **Canvas-based timeline** — waveform-playlist was used initially but replaced with a custom Canvas engine (`engine.js`) because waveform-playlist doesn't support multiple clips per track or drag-between-tracks
- **Composer architecture (frontend):** `store.js` owns the document (`doc`: bpm, timeSignature, masterVolume, loopRegion, tracks). Every edit goes through a store action or ends with `commit(label)`. Never mutate `doc` from UI code without committing. Gestures (drags) mutate live, call `touch()` for redraws, and commit **once on pointerup**. Continuous controls (sliders, BPM typing) commit with a `coalesceKey`. Subscribers: `change` (redraw, mixer sync, reschedule), `history` (toolbar), `applied` (document replaced by load/undo: resync UI and playback). `engine.js` holds only view state (zoom, scroll, selection, drag).
- **Project format v2 (contract 3)** is implemented in `src/model/project.js`. Save, load and autosave all go through `serializeProject` / `deserializeProject`, which migrate v1 files (`{bpm,keyNote,...}`), v1 autosaves (`{engine:{tracks}}`) and the oldest `file`/`startBar` clips. Unknown keys are preserved at project, track and clip level (in memory as `extras` / `extra`). `keyNote`, `keyScale`, `targetLength` are top-level extras. `automationVisible` is saved as an extra track key (view state). Runtime-only clip fields: `trackId`, `buffer`, `missing`.
- **Missing audio** never drops clips. They stay in the model flagged `missing`, are drawn as red hatched placeholders, are skipped by playback, are saved unchanged and are listed once in a toast. Autosave (`localStorage.composer_autosave`, v2 JSON) is paused until the startup restore finishes and while any restore runs. View prefs (zoom, loop, metronome, count-in) live in `localStorage.composer_view`.
- **Undo/redo:** snapshot history (`model/history.js`) of the document only (tracks, clips, automation, bpm, time signature, master, loop region), not zoom, scroll, selection, playhead, key/scale or generation options. Capped at 200 entries. Load/New reset it. Snapshots were chosen over Immer patches because the document is small and restoring a snapshot can't drift.
- **Playback** (`audio/player.js`) is a lookahead scheduler (25 ms timer, 100 ms window) driven by `PlaybackClock`. Loop wraps are window boundaries, so looping is seamless. Mixer edits apply live via `setTargetAtTime`. Structural edits while playing (clips, loop region, tempo) reschedule from the heard position. Graph: source → clip gain → automation gain → track gain (volume × mute/solo) → StereoPanner → master, i.e. contract 2, the same law as export.
- **Rendering:** two stacked canvases. `#timeline-canvas` is static and redrawn only on change through `requestDraw()`. `#timeline-overlay` (playhead) is the only layer repainted during playback. Waveforms are cached bitmaps per (clip pass, zoom) from multi-resolution peaks. `audio/peaks-source.setPeaksProvider()` can plug in server-side peaks.
- **Clip URLs:** use `clipPathUrl()` from `audio/buffers.js` (encodes each path segment, keeps `/`).
- **No circular imports** — backend config lives in `composer/server/config.py`, not `app.py`. All routes import from config, never from app
- **Gradio `/generate` API (upstream v1.4): 25 inputs, mapped by name, never by hand-kept position.** Upstream wraps `generate_cond` in `*args`, so `view_api()` only shows `param_0..param_24`. `gradio_proxy.parse_schema()` maps each input real name → component label → known layout position (v1.4 has 25 inputs, legacy 17), and refuses to call if anything stays unresolved. Canonical order: `prompt, negative_prompt, bars, bpm, note, scale, sample_type_loop, sample_type_oneshot, oneshot_note_name, oneshot_octave, wetdry_dry, wetdry_wet, cfg_scale, steps, preview_every, seed, sampler_type, sigma_min, sigma_max, cfg_rescale, init_audio_checkbox, init_audio_input, init_noise_level, generate_midi, generate_spectrogram`. Gotchas: bars/BPM dropdowns validate **ints** even though the schema says strings, and BPM must be one of the model's choices (100/110/120/128/130/140/150 for Foundation-1); the octave dropdown really uses strings; `steps` must stay an int (a float crashes k-diffusion). The MIDI output comes back as `None` via the API, so the proxy finds the `<stem>_basic_pitch.mid` sibling on disk. A snapshot of the real schema lives in `composer/tests/fixtures/`.
- **Foundation-1.2 (verified 2026-10-09 on the HF API, repo sha `7b10fbbb`, upstream `43dcbb4`):** `Foundation-1.2-Samples.safetensors` and `Foundation-1.2-Keybeds.safetensors` (2.43 GB each) live in the same `RoyalCities/Foundation-1` repo as `Foundation_1.safetensors` and share its `model_config.json`, so `config.json` `hffs` needs no new entry. Upstream's downloader always fetches the whole repo (all three, ~7.3 GB); to get one file use `hf_hub_download("RoyalCities/Foundation-1", "Foundation-1.2-Samples.safetensors", local_dir="models/RoyalCities-Foundation-1")`. The model dropdown lists every checkpoint under `models/` and auto-loads a name matching `foundation…1.2…samples` first. Keybed behaviour is chosen by file name (`keybed` in the name), so don't rename the files. Same BPM/bars choices as Foundation-1.
- **Output folders (v1.4):** `generations/Loops/`, `One_Shots/`, `Batch_Generation/{Loops,One_Shots}/<run>/`. `Keybed_Source/`, `Layered_Keybed_Source/` and `Sampler_Exports/` are instrument internals and are not listed in the library.
- **Clip identifier (contract 1):** POSIX path relative to the generations root (`Loops/x.wav`, legacy `x.wav`). Served at `GET /api/clips/{path:path}`. List items: `filename, name, folder, duration, sampleRate, modified, midi` (+ legacy `file_size`, `created_at`).
- **Security:** every user-supplied path goes through `services/paths.safe_join()` (400 on absolute paths, drive letters, `..`, NUL, `:`, or anything resolving outside the base). Project names: `^[\w\- .]{1,64}$`, no leading dot, no Windows device names. Project bodies: a JSON object, max 5 MB, stored verbatim.
- **Events (contract 4):** `GET /api/events` is SSE with unnamed `data: {"type": ...}` messages, so use `EventSource.onmessage` and dispatch on `type`. Keepalive every 15 s. Backend code calls `services.events.publish({...})` (thread-safe). Types: `clip_added`, `clips_changed` (2 s mtime poll, only while subscribed), `job_progress`, `job_done`, `job_error`.
- **Gain law (contract 2):** export renders `master × trackVolume × automation(t)` with the Web Audio StereoPannerNode equal-power pan; normalisation is opt-in (`?normalize=true`). Upstream clips are about 0 dBFS, so unnormalised multi-track mixes often clip; the response carries `X-Musica1-Warning`.
- **Generation errors** are HTTP errors: 502 (Gradio down or failed) or 422 (bad or unsupported value), never 200 with `status:"error"`.
- **Windows compatibility** — time-stretch uses `librosa.effects.time_stretch` (phase vocoder), NOT `torchaudio.sox_effects` which requires SoX
- **Gradio 6.x** — uses `js=` parameter, not `_js=` for JavaScript callbacks on buttons
- **Static file mount must be last** in `app.py` so API routes take precedence

## Development Workflow

### Running in development

```bash
# Terminal 1: Gradio
uv run python run_gradio.py

# Terminal 2: Composer backend
uv run python -m composer.server.app

# Terminal 3: Vite dev server (hot reload, proxies /api to port 8000)
cd composer && npx vite
```

### Building for production

```bash
cd composer && npm run build
# Then just run the backend — it serves dist/ automatically
uv run python -m composer.server.app
```

### Running tests

```bash
uv run pytest composer/tests/ -v          # add -m "not perf" to skip the timing test
cd composer && npm test                   # Vitest unit tests (src/model/*), node mode
cd composer && npm run e2e                # Playwright smoke tests (Chromium; mocked /api, starts its own Vite)
```

First-time e2e setup: `cd composer && npx playwright install chromium`. In dev builds the app exposes a read-only `window.__musica = { getState, getHistory, getTransport }` hook for tests and the console. Stop any `npx vite` you started from `composer/` before `npm ci` on Windows, because a running Vite locks the rolldown binary (EPERM).

### Python dependencies (uv)

`pyproject.toml` `[project]` is the source of truth and `uv.lock` pins it (Python 3.10 only; torch/torchaudio/torchvision come from the PyTorch cu121 index on Windows/Linux). Add a package with `uv add <pkg>`; heavy ML extras go in the optional groups `audio-ml` / `gen-extra`, are imported lazily, and endpoints return 501 when they are missing (contract 5). `uv sync` removes anything not in the lock; use `uv sync --inexact` to keep manual extras like torchao. Config overrides: `MUSICA1_GENERATIONS_DIR`, `MUSICA1_PROJECTS_DIR`, `MUSICA1_GRADIO_URL`, `MUSICA1_GRADIO_AUTH` (`user:pass`).

## Git Remotes

- **origin** → `miikkij/Musica1` (this repo, push here)
- **upstream** → `RoyalCities/RC-stable-audio-tools` (original, pull updates from here)

```bash
git pull upstream main   # sync with upstream
git push origin main     # push to our repo
```

## Current State (March 2026)

### Completed
- FastAPI backend with all APIs (clips, BPM, generate proxy, project, export, stretch, loop)
- Canvas-based DAW timeline engine with multi-clip tracks
- Drag-and-drop clips from library to timeline
- Clip move, delete, duplicate via context menu
- Loop-extend by dragging right edge of clips
- BPM snap toggle
- Minimap with draggable viewport
- Zoom (Ctrl+scroll, +/- keys)
- Keyboard shortcuts (Space, 1/2/3, H, Delete, +/-)
- Help dialog
- Advanced generation options modal with all sampler parameters
- Prompt guide with Foundation-1 tag reference
- Random prompt generator
- Auto-save to localStorage
- Send to Composer button in Gradio UI
- Project save/load
- Mix export

### Upstream sync (October 2026)
- Merged RC-stable-audio-tools v1.4 (plus the missing `keybed_exporter/__init__.py`). Our "Send to Composer" handler is a JS-only click event (`fn=None`) in `gradio.py`; keep it when resolving future merges.
- Path-traversal fix, recursive clip library, SSE events, name-based Gradio proxy, numpy export, uv lock and robust `start.bat` (see CHANGELOG "Musica1").

### Composer core (October 2026, Session 2)
- Project format v2 with save/load that actually stores the timeline, migration of old files/autosaves, and missing-clip placeholders
- Undo/redo for every document edit (Ctrl+Z, Ctrl+Shift+Z / Ctrl+Y, toolbar buttons with action labels)
- Live mixer: per-track volume, pan (header slider, double-click = centre), mute/solo, master. Changes apply during playback. Track delete (header ×, or right-click header) with confirmation, track rename/reorder from the header menu
- Transport: loop region (drag in Select mode, drag edges on the ruler, double-click the band to clear, `L`), auto-stop at the end, metronome (`M`) with accented downbeat and optional one-bar count-in, time signature selector, latency-compensated playhead
- Vertical scrolling of tracks (wheel; Shift+wheel = horizontal; Ctrl+wheel = zoom), minimap shows the vertical viewport, Loop to Fill asks for the target length
- Performance: LRU audio cache, cached waveform bitmaps, playhead on its own canvas layer
- Vitest unit tests and a Playwright e2e smoke suite. Dead `timeline.js`/`transport.js` and the `tone`/`waveform-playlist` deps were removed

### Known Limitations
- Select mode now only sets the loop region. There is no multi-clip selection, and no copy/paste
- Clip `offset` (trim start) is stored, played and exported, but there's no UI to trim yet
- Undo doesn't cover key/scale, song length or generation options (deliberately not document edits)
- Edits to clips while playing reschedule from the current position, which can cause a tiny audible seam at the edit
- Count-in plays only at play start, not on loop wraps. The metronome isn't rendered into exports
- Waveform peaks are computed on the main thread (about 10 ms per 30 s stereo clip, once per file)
- The minimap only scrolls horizontally when clicked or dragged; vertical scrolling is via wheel or scrollbar
- Composer's BPM must be one the loaded model supports to generate (Foundation-1: 100/110/120/128/130/140/150); other values get a 422
- (Fixed: loop-extend is free-form; clips can be dragged between tracks; loop playback, undo/redo, missing-clip restore and the playback/export gain mismatch)

## Coding Conventions

- **Frontend**: Vanilla JS, no framework. ES modules. Vite for bundling.
- **Backend**: FastAPI with Pydantic models. Routes import config from `config.py`.
- **CSS**: CSS custom properties for theming. Dark theme only.
- **Commits**: Conventional commits (feat/fix/refactor). Co-authored with Claude.
- **No alerts**: Use `toast()`, `dialogInfo()`, `dialogPrompt()`, `dialogSelect()`, or `showDialog()` from `toast.js` instead of `alert()`/`prompt()`/`confirm()`.
- **Frontend logic**: put pure logic in `src/model/*` with a Vitest test. Keep DOM and Web Audio out of it. Never put server- or file-provided text into `innerHTML` unescaped.
- **Line endings**: frontend files are LF. Don't let editors or scripts convert them to CRLF, because it turns every diff into a whole-file rewrite.
