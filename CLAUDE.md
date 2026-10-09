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
│   │   ├── main.js                  # App entry, state management, keyboard shortcuts
│   │   ├── engine.js                # Canvas-based DAW timeline engine (core)
│   │   ├── sidebar.js               # Generate panel + clip library
│   │   ├── minimap.js               # Overview strip with draggable viewport
│   │   ├── toolbar.js               # Mode buttons (cursor/move/select)
│   │   ├── transport.js             # Play/stop/loop via Web Audio API
│   │   ├── context-menu.js          # Right-click menu on clips
│   │   ├── project.js               # Save/load/export UI
│   │   ├── toast.js                 # Toast notifications + dialog system
│   │   ├── api.js                   # Fetch wrappers for all backend endpoints
│   │   └── style.css                # Dark theme CSS
│   ├── index.html                   # App shell
│   ├── vite.config.js               # Vite build config with API proxy
│   ├── package.json                 # npm dependencies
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
- **No circular imports** — backend config lives in `composer/server/config.py`, not `app.py`. All routes import from config, never from app
- **Gradio `/generate` API (upstream v1.4): 25 inputs, mapped by name, never by hand-kept position.** Upstream wraps `generate_cond` in `*args`, so `view_api()` only shows `param_0..param_24`. `gradio_proxy.parse_schema()` maps each input real name → component label → known layout position (v1.4 has 25 inputs, legacy 17), and refuses to call if anything stays unresolved. Canonical order: `prompt, negative_prompt, bars, bpm, note, scale, sample_type_loop, sample_type_oneshot, oneshot_note_name, oneshot_octave, wetdry_dry, wetdry_wet, cfg_scale, steps, preview_every, seed, sampler_type, sigma_min, sigma_max, cfg_rescale, init_audio_checkbox, init_audio_input, init_noise_level, generate_midi, generate_spectrogram`. Gotchas: bars/BPM dropdowns validate **ints** even though the schema says strings, and BPM must be one of the model's choices (100/110/120/128/130/140/150 for Foundation-1); the octave dropdown really uses strings; `steps` must stay an int (a float crashes k-diffusion). The MIDI output comes back as `None` via the API, so the proxy finds the `<stem>_basic_pitch.mid` sibling on disk. A snapshot of the real schema lives in `composer/tests/fixtures/`.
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
```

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

### Known Limitations
- Select mode selects a region but loop playback of selected region not fully wired
- LocalStorage restore of tracks can fail if clip files were deleted
- No undo/redo system yet
- Playback (engine.js) *replaces* track volume with automation while export multiplies them (contract 2); Session 2 aligns playback
- Composer's BPM must be one the loaded model supports to generate (Foundation-1: 100/110/120/128/130/140/150); other values get a 422
- (Fixed: loop-extend is free-form; clips can be dragged between tracks)

## Coding Conventions

- **Frontend**: Vanilla JS, no framework. ES modules. Vite for bundling.
- **Backend**: FastAPI with Pydantic models. Routes import config from `config.py`.
- **CSS**: CSS custom properties for theming. Dark theme only.
- **Commits**: Conventional commits (feat/fix/refactor). Co-authored with Claude.
- **No alerts**: Use `toast()`, `dialogInfo()`, `dialogPrompt()`, `dialogSelect()`, or `showDialog()` from `toast.js` instead of `alert()`/`prompt()`/`confirm()`.
