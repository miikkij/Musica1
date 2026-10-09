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
│   │   │   ├── bpm.py               # POST /api/bpm: thin wrapper over analysis (old shape)
│   │   │   ├── analyze.py           # POST /api/analyze (inline < 30 s, else a job)
│   │   │   ├── stems.py             # GET /api/stems/presets, POST /api/stems (-> GPU job)
│   │   │   ├── peaks.py             # GET /api/clips/{path}/peaks (mounted BEFORE clips.py)
│   │   │   ├── jobs.py              # GET /api/jobs, GET /api/jobs/{id}, POST /api/jobs/{id}/cancel
│   │   │   ├── generate.py          # GET /api/generators, POST /api/generate (-> job)
│   │   │   ├── project.py           # Save/load project JSON
│   │   │   ├── export.py            # Mix tracks to one file (+ target_lufs, start/end)
│   │   │   ├── stretch.py           # Time-stretch / transpose clips (Signalsmith)
│   │   │   └── loop.py              # Repeat/loop clips
│   │   └── services/
│   │       ├── audio.py             # BPM detection, time-stretch, numpy mix-down
│   │       ├── events.py            # In-process pub/sub: publish(event), add_listener(fn)
│   │       ├── jobs.py              # Shared job runner: submit(kind, fn, gpu=), progress, cancel
│   │       ├── analysis.py          # BPM/beats/downbeats (beat_this), key, LUFS; cache; bg worker
│   │       ├── stretch.py           # Signalsmith (python-stretch) / librosa stretch + transpose
│   │       ├── stems.py             # Demucs presets + optional audio-separator CLI
│   │       ├── peaks.py             # int8 min/max waveform peaks, disk cache
│   │       ├── loudness.py          # LUFS target + true-peak brick-wall limiter (export)
│   │       ├── filecache.py         # .musica1_cache/<kind>/ keyed by path+mtime+size
│   │       ├── mlutil.py            # Lazy heavy imports -> 501, device choice, free_gpu()
│   │       ├── library.py           # Recursive clip scan, metadata, mtime watcher
│   │       ├── paths.py             # safe_join(), project-name validation
│   │       ├── gradio_proxy.py      # Name-based Gradio /generate client + submit() jobs
│   │       └── generators/          # Generator protocol + registry (Session 4)
│   │           ├── base.py          # Generator protocol, capabilities, errors, result shape
│   │           ├── __init__.py      # Registry: register/get/describe_all, cached health checks
│   │           ├── common.py        # Clip/source resolution, output paths, progress throttling
│   │           ├── rc_gradio.py     # Foundation/SAO via gradio_proxy: loop, oneshot, variations
│   │           └── ace_step.py      # ACE-Step 1.5 REST client: song, repaint, extend, lego, extract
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
│   │   │   ├── peak-codec.js        # Decode server int8 peaks into levels
│   │   │   ├── musickey.js          # Key parse/format/compatibility, BPM mismatch, badge model
│   │   │   ├── derived.js           # Re-render plans for stretched/transposed clips (derivedFrom)
│   │   │   ├── jobs.js              # Job state folding for the jobs panel
│   │   │   ├── lru.js               # Byte-bounded LRU cache
│   │   │   └── ids.js               # UUIDs for tracks/clips
│   │   ├── audio/
│   │   │   ├── context.js           # The shared AudioContext
│   │   │   ├── player.js            # Lookahead scheduler, loop, auto-stop, metronome
│   │   │   ├── mixer.js             # Live node graph per track (gain, automation, pan, master)
│   │   │   ├── buffers.js           # Decoded-audio LRU cache (1.5 GB), folder-safe clip URLs
│   │   │   └── peaks-source.js      # Pluggable waveform peaks source (server, local fallback)
│   │   ├── view/waveform.js         # Cached waveform bitmaps per clip pass and zoom
│   │   ├── sidebar.js               # Prompt tools (autocomplete, guide, Options) + clip library
│   │   ├── features/generate/       # Generate panel: panel.js (form/jobs/history), state.js, audition.js
│   │   ├── features/region-ai.js    # Timeline AI actions (context menu) -> jobs -> placeGeneratedClip
│   │   ├── features/events.js       # The one shared EventSource: onServerEvent(fn), onServerEventsOpen(fn)
│   │   ├── features/jobs.js         # Jobs panel (progress, cancel) + trackJob(job) -> Promise<result>
│   │   ├── features/audio-tools.js  # BPM/key badges; Analyze, Match tempo, Transpose, Split to stems
│   │   ├── features/peaks.js        # Plugs GET .../peaks into peaks-source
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
- **Project format v2 (contract 3)** is implemented in `src/model/project.js`. Clips may carry `mute: true` (per-clip mute; omitted when off). Save, load and autosave all go through `serializeProject` / `deserializeProject`, which migrate v1 files (`{bpm,keyNote,...}`), v1 autosaves (`{engine:{tracks}}`) and the oldest `file`/`startBar` clips. Unknown keys are preserved at project, track and clip level (in memory as `extras` / `extra`). `keyNote`, `keyScale`, `targetLength` are top-level extras. `automationVisible` is saved as an extra track key (view state). Runtime-only clip fields: `trackId`, `buffer`, `missing`.
- **Missing audio** never drops clips. They stay in the model flagged `missing`, are drawn as red hatched placeholders, are skipped by playback, are saved unchanged and are listed once in a toast. Autosave (`localStorage.composer_autosave`, v2 JSON) is paused until the startup restore finishes and while any restore runs. View prefs (zoom, loop, metronome, count-in) live in `localStorage.composer_view`.
- **Undo/redo:** snapshot history (`model/history.js`) of the document only (tracks, clips, automation, bpm, time signature, master, loop region), not zoom, scroll, selection, playhead, key/scale or generation options. Capped at 200 entries. Load/New reset it. Snapshots were chosen over Immer patches because the document is small and restoring a snapshot can't drift.
- **Playback** (`audio/player.js`) is a lookahead scheduler (25 ms timer, 100 ms window) driven by `PlaybackClock`. Loop wraps are window boundaries, so looping is seamless. Mixer edits apply live via `setTargetAtTime`. Structural edits while playing (clips, loop region, tempo) reschedule from the heard position. Graph: source → clip gain → automation gain → track gain (volume × mute/solo) → StereoPanner → master, i.e. contract 2, the same law as export.
- **Rendering:** two stacked canvases. `#timeline-canvas` is static and redrawn only on change through `requestDraw()`. `#timeline-overlay` (playhead) is the only layer repainted during playback. Waveforms are cached bitmaps per (clip pass, zoom) from multi-resolution peaks. `audio/peaks-source.setPeaksProvider()` can plug in server-side peaks.
- **Clip URLs:** use `clipPathUrl()` from `audio/buffers.js` (encodes each path segment, keeps `/`).
- **No circular imports** — backend config lives in `composer/server/config.py`, not `app.py`. All routes import from config, never from app
- **Gradio `/generate` API (upstream v1.4): 25 inputs, mapped by name, never by hand-kept position.** Upstream wraps `generate_cond` in `*args`, so `view_api()` only shows `param_0..param_24`. `gradio_proxy.parse_schema()` maps each input real name → component label → known layout position (v1.4 has 25 inputs, legacy 17), and refuses to call if anything stays unresolved. Canonical order: `prompt, negative_prompt, bars, bpm, note, scale, sample_type_loop, sample_type_oneshot, oneshot_note_name, oneshot_octave, wetdry_dry, wetdry_wet, cfg_scale, steps, preview_every, seed, sampler_type, sigma_min, sigma_max, cfg_rescale, init_audio_checkbox, init_audio_input, init_noise_level, generate_midi, generate_spectrogram`. Gotchas: bars/BPM dropdowns validate **ints** even though the schema says strings, and BPM must be one of the model's choices (100/110/120/128/130/140/150 for Foundation-1); the octave dropdown really uses strings; `steps` must stay an int (a float crashes k-diffusion). The MIDI output comes back as `None` via the API, so the proxy finds the `<stem>_basic_pitch.mid` sibling on disk. A snapshot of the real schema lives in `composer/tests/fixtures/`.
- **Foundation-1.2 (verified 2026-10-09 on the HF API, repo sha `7b10fbbb`, upstream `43dcbb4`):** `Foundation-1.2-Samples.safetensors` and `Foundation-1.2-Keybeds.safetensors` (2.43 GB each) live in the same `RoyalCities/Foundation-1` repo as `Foundation_1.safetensors` and share its `model_config.json`, so `config.json` `hffs` needs no new entry. Upstream's downloader always fetches the whole repo (all three, ~7.3 GB); to get one file use `hf_hub_download("RoyalCities/Foundation-1", "Foundation-1.2-Samples.safetensors", local_dir="models/RoyalCities-Foundation-1")`. The model dropdown lists every checkpoint under `models/` and auto-loads a name matching `foundation…1.2…samples` first. Keybed behaviour is chosen by file name (`keybed` in the name), so don't rename the files. Same BPM/bars choices as Foundation-1.
- **Output folders (v1.4):** `generations/Loops/`, `One_Shots/`, `Batch_Generation/{Loops,One_Shots}/<run>/`. `Keybed_Source/`, `Layered_Keybed_Source/` and `Sampler_Exports/` are instrument internals and are not listed in the library.
- **Clip identifier (contract 1):** POSIX path relative to the generations root (`Loops/x.wav`, legacy `x.wav`). Served at `GET /api/clips/{path:path}`. List items: `filename, name, folder, duration, sampleRate, modified, midi, meta` (+ legacy `file_size`, `created_at`). `meta` is the cached analysis `{bpm, bpmSource, key, keyConfidence, lufs}` or `{}`.
- **Security:** every user-supplied path goes through `services/paths.safe_join()` (400 on absolute paths, drive letters, `..`, NUL, `:`, or anything resolving outside the base). Project names: `^[\w\- .]{1,64}$`, no leading dot, no Windows device names. Project bodies: a JSON object, max 5 MB, stored verbatim. `TrustedHostMiddleware` only answers `Host: 127.0.0.1` / `localhost` (DNS rebinding); tests use `TestClient(app, base_url="http://127.0.0.1")`. Projects and autosaves are untrusted input: generation options go through `model/genopts.js` `sanitizeGenOpts()` and are set as DOM properties, never interpolated into HTML.
- **Events (contract 4):** `GET /api/events` is SSE with unnamed `data: {"type": ...}` messages, so use `EventSource.onmessage` and dispatch on `type`. Keepalive every 15 s. Backend code calls `services.events.publish({...})` (thread-safe). Types: `clip_added`, `clips_changed` (2 s mtime poll, only while subscribed; `{added, removed}` plus `analyzed: [...]` when background analysis finished), `job_progress`, `job_done`, `job_error`. In-process hooks use `events.add_listener(fn)` (called synchronously in the publisher's thread; keep it quick). The frontend opens **one** EventSource in `features/events.js`; never create another.
- **Gain law (contract 2):** export renders `master × trackVolume × automation(t)` with the Web Audio StereoPannerNode equal-power pan; normalisation is opt-in (`?normalize=true`, or a real bool `"normalize"` in the body; anything else is 422). A mono clip uses the mono pan law unless a stereo clip on the same track is playing at that moment (then it is up-mixed, as the browser's panner input does). Muted clips (`clip.mute`) are skipped. Upstream clips are about 0 dBFS, so unnormalised multi-track mixes often go over 0 dBFS: without a loudness target they are **limited** to -1 dBTP (`loudness.limit`, gain reduction only, never a hard clip) and the response carries `X-Musica1-Warning`. A `start`/`end` range shorter than one sample is 422.
- **Generators (Session 4):** `services/generators/` defines a `Generator` protocol: `id`, `name`, `capabilities` ⊂ {loop, oneshot, variations, song, repaint, extend, add_part, extract_stem, init_audio}, `available() -> (ok, reason)`, `params_schema()`, `prepare(request)`, `run(request, ctx)`.
  - `prepare` runs synchronously in the route: 422 for bad input, 502 when the backend is down.
  - `run` runs as a `services/jobs.py` job with `gpu=True`, so generations and Session 3's GPU jobs never overlap. It returns `{files, midi, items: [{filename, midi, meta}], meta}`. To end a job as cancelled, raise `GenerationCancelled`; the route maps it to `jobs.JobCancelled`.
  - `GET /api/generators` lists generators with their availability reason and schema. Health checks are cached for 5 s; `?fresh=1` skips the cache.
  - `POST /api/generate {generator, mode, params, count}` returns 202 `{job_id, ...}`. The old flat body still works for `rc_gradio`.
  - Results land under the generations root and publish `clip_added`.
  - Registration order decides which generator the timeline actions use for a capability.
- **params_schema UI hints:**
  - `x-modes`: the modes a field applies to.
  - `x-advanced`: shown under "More".
  - `x-project`: `bpm` / `key` / `timeSignature`; filled from the project and not shown.
  - `x-widget`: `prompt` = main textarea, `options` = the sampler Options dialog, `clip` = "use selected clip", `textarea`, `hidden` = set by timeline actions.
  - The panel's form logic is in `src/model/genform.js` (Vitest).
- **RC Gradio generator:**
  - Polls `client.submit()` + `job.status()`. The queue rank is exact. While sampling, progress is an ETA estimate: upstream has no `gr.Progress`, so seconds-per-step is learned from finished takes.
  - Variations = N submissions with `seed, seed+1, ...`. Upstream's Batch tab has no `api_name`; only `/generate` is exposed.
  - MIDI is recorded in item meta.
  - `init_audio` (a clip path) turns on style transfer via `handle_file`.
  - `job.cancel()` only drops queued work; a take Gradio has already started finishes on the GPU.
- **ACE-Step 1.5** (verified against github.com/ACE-Step/ACE-Step-1.5 @ `ca1e85fe`, 2026-08-29; MIT licensed):
  - **Install:** separate install with its own venv (Python 3.11, torch 2.7.1+cu128) at `ace_step_dir`, default `../ACE-Step-1.5`.
  - **Start:** `start_ace_step.bat`, or `start.bat` when `ace_step_autostart` is true. It listens on `ace_step_url`, default **8011**, because ACE's own default 8001 is often taken.
  - **Envelope:** every response is `{data, code, error, timestamp, extra}`.
  - **Submit:** `POST /release_task` (JSON, or multipart with a `src_audio` file) returns a `task_id`.
  - **Poll:** `POST /query_result {"task_id_list": [id]}`.
    - `status` is 0 running, 1 done, 2 failed.
    - `result` is a **JSON string** of items: `progress` and `stage`, then `file` = `/v1/audio?path=...`.
    - An unknown task id stays at `status 0, result "[]"` forever, so we time out after 120 s.
    - Poll errors are tolerated for 120 s, because a GPU-bound ACE misses polls.
  - **Cancel:** there is no cancel endpoint, so cancelling only stops waiting.
  - **Health:** `/health` must say `service: "ACE-Step API"`.
  - **Mode mapping:**
    - song = `text2music`. Send `thinking`/`use_cot_*: false`, an int `bpm`, `key_scale` like "A minor", only the numerator for `time_signature`, `audio_duration`, and the lyrics or `[Instrumental]`.
    - repaint = `repaint` with `repainting_start`/`repainting_end`.
    - extend = `repaint` with the window past the source end; ACE right-pads and outpaints (`padding_utils.py`).
    - add_part = `lego` + `track_name`.
    - extract_stem = `extract`.
  - **Base model:** lego and extract need `acestep-v15-base`, loaded in slot 2 via `ACESTEP_CONFIG_PATH2`. ACE silently falls back to its primary model for an unknown `model`, so we check `/v1/model_inventory` first.
  - **Output:** 48 kHz WAV in `generations/ACE/{Songs,Repaint,Extend,Parts,Stems}/`.
  - **Track names:** `vocals, backing_vocals, drums, bass, guitar, keyboard, percussion, strings, synth, fx, brass, woodwinds`.
- **Timeline AI actions:**
  - **Menus:** the clip menu has Regenerate Region, Extend Clip, Add Part Over Region and Extract Instrument; the empty-timeline menu has Add Part and Full Song Draft.
  - **Sources** are sent as `{project, start, end}` and rendered server-side with the contract-2 mix (`common.render_source`), so trimmed or looped clips are sent exactly as heard. A clip on its own is rendered at unity gain; Add Part sends the audible mix of the region.
  - **Placement** (`model/regionai.js`):
    - repaint: only the region is placed (cut from the full-length result via the clip `offset`), on a new track; only the original **clip** is muted (`clip.mute`), the rest of its track keeps playing.
    - extend: appended on the same track, with `offset` = source length.
    - add part: a new track at the region start.
  - One `placeGeneratedClip()` store action = one undo entry. It takes `expectGeneration` (`documentGeneration()` when the action started, bumped by `loadDocument`/`clearDocument`): after New/Load, or when the target track was deleted, the result is not placed (`StaleDocumentError`); it stays in the library and a toast names the file. The generator is re-fetched after the action's dialogs.
  - Menu items are greyed out with the reason when no available generator has the capability.
  - `POST /api/export` also takes `start`/`end`.
- **Job runner (Session 3, shared with Session 4):** `services/jobs.py`. Use `submit(kind, fn, gpu=False) -> Job`, where `fn(ctx)` returns a JSON dict.
  - `ctx.progress(p, msg)` is throttled to about 10 events/s. Check for cancellation with `ctx.cancelled()` / `ctx.raise_if_cancelled()`, or raise `JobCancelled`.
  - **GPU:** `gpu=True` jobs run one at a time on a dedicated single-thread executor (the GPU is shared with the resident Gradio model), so waiting GPU jobs never occupy the CPU pool. A cancelled generation keeps its GPU slot ("Cancelling: waiting for ... to finish") until the external backend really finished the running take, at most `CANCEL_DRAIN_TIMEOUT` (5 min); RC Gradio takes time out after `TAKE_TIMEOUT` (20 min). `_reset_for_tests()` also replaces the executors.
  - **Events:** every state change publishes `job_progress` (queued, running, progress), `job_done` (with `result`) or `job_error` (with `error`; cancelled jobs are `job_error` with `state: "cancelled"`). Payload: `{type, id, kind, state, progress, message, result|error}`.
  - **Retention:** the last 200 finished jobs are kept.
  - **Frontend:** `trackJob(job, {label})` from `features/jobs.js` resolves with the result. A job the backend no longer knows (poll 404, or missing from `GET /api/jobs` on SSE reconnect, e.g. after a restart) ends as "Interrupted". `features/events.js` recreates the EventSource with backoff (1–30 s) when it gives up on an HTTP error. The jobs panel already toasts job errors (the rejection has `err.jobFailed`), and cancels reject with `err.cancelled`, so callers shouldn't toast those again.
- **Audio tools (Session 3):**
  - **Clip analysis** (`services/analysis.py`):
    - Beats and downbeats come from `beat_this` (`Audio2Beats`, `final0` checkpoint, about 77 MB in the torch hub cache), on **CPU** so it never competes for the GPU (about 1 s per 15 s clip). librosa is the fallback.
    - BPM is the least-squares slope of the beat times, then a **loop-length prior**: generated loops are exactly 2^n bars at an integer tempo (15.0 s = 8 bars at 128). Tracker tempos within 6 % (octaves) or 2 % (triplets) of an exact loop tempo snap to it (`bpm_source` `beats+loop`). Beatless loops use the loop tempo nearest 120 (`loop`).
    - Key is CQT chroma of the harmonic part vs Krumhansl-Kessler profiles. S-KEY isn't on PyPI, and Essentia has no Windows wheel and is AGPL.
    - LUFS uses pyloudnorm.
    - Results are cached in `.musica1_cache/analysis/` (gitignored, `MUSICA1_CACHE_DIR`). Bump `ANALYSIS_VERSION` to invalidate.
    - New clips (`clip_added`, `clips_changed.added`) and unanalysed listed clips are queued to a background worker (`auto_analyze`). It publishes `clips_changed {analyzed}` and unloads the model when the queue drains.
    - Measured against the prompted values in the 33 generated clips' file names: BPM 26/33, key 9/33 exact and 14/33 same pitch set. The prompted key is weak ground truth: the model often writes F dorian for "F minor".
  - **Badges:** library rows and timeline clips show BPM and key (`Am`, `F#`), amber when the tempo is more than 0.5 BPM off the project's or the key shares no pitch set with the project key (`keyNote`/`keyScale`; relative major/minor is fine; `keyConfidence` < 0.5 never warns). The project key is optional (`keyNote: ''`, the "–" option, default for new projects): without one, keys never warn and generators get no key. Timeline badges read `clip.meta`, then fall back to the library's analysis of the same file (display only).
  - **Stretch / transpose** (`services/stretch.py`):
    - Signalsmith with librosa fallback. Loops get circular context padding (seamless), `One_Shots/` get silence padding, and output length is exactly `len / rate`.
    - Output goes to `Stretched/<src folder>/<stem>[_<bpm>bpm_from<src bpm>][_<+n>st][_lr][_pad].wav`; the name is the cache key (tempos rounded to 0.01 BPM; `_pad` = silence padding), and a file is reused while newer than the source. The tempo ratio must be 0.25..4 (422).
    - "Match Project Tempo" / "Transpose..." keep `meta.derivedFrom`, `sourceBpm` and `semitones`, so every re-render starts from the original file (`model/derived.js`).
    - A/B on real loops: Signalsmith keeps spectral flux at ×0.96–1.02 vs ×0.52–0.62 for librosa, round-trip LSD is 4.4–6.7 dB vs 10.4–10.8 dB, and it is 2–5× faster.
  - **Stems** (`services/stems.py`):
    - Demucs 4.1 presets: `vocals` (the vocals specialist of htdemucs_ft; instrumental = mix − vocals), `4stem` (htdemucs_ft) and `6stem` (htdemucs_6s). Weights come from the HF hub into `models/separator/` (`separator_models_directory`); the first run downloads about 320 MB.
    - Runs as a `gpu=True` job; afterwards the model is dropped and `torch.cuda.empty_cache()` runs. Measured on an RTX 4090: 4 stems of an 8 s loop in 2.9 s, peak about 0.6 GiB VRAM.
    - Output: `Stems/<clip path slug>/<preset>/<stem>.wav` (float, source length).
    - The composer adds one track per stem below the source (`<clip> – <stem>`, same start/offset/duration/loopCount, `meta.stemOf`) and mutes the source, as one commit.
    - `vocals-roformer` (BS-RoFormer) runs the **audio-separator CLI** as a subprocess (output to a temp log file, never an undrained pipe; errors quote its last 800 chars; killed after `CLI_TIMEOUT`, 30 min) (`audio_separator_cmd`, or `audio-separator` on PATH). It can't live in our venv: every Roformer-capable release needs scipy>=1.13 (upstream pins 1.8.1), and onnx needs protobuf>=3.20 (descript-audiotools pins <3.20). Install it isolated with `uv tool install "audio-separator[gpu]"`.
  - **Peaks** (`services/peaks.py`):
    - `GET /api/clips/{path}/peaks?spp=256` returns int8 `[min,max]` pairs across channels, with `X-Peaks-*` headers and an ETag; the client builds coarser levels itself. The route must stay mounted before the clips router.
    - `peaks-source.js` waits for a pending server answer (no local scan meanwhile) and falls back to local peaks if the server has none.
    - 20-clip project: first full render went from 595 to 500 ms, and main-thread peak work from 83 to 3 ms.
  - **Loudness on export** (`services/loudness.py`):
    - `target_lufs` (−30..−5) is a gain to target, then a true-peak brick-wall limiter at `true_peak_limit_db` (default −1): a 4× oversampled envelope, a minimum filter, then a box smoothing of the same width, so there are no overs.
    - pedalboard's `Limiter` isn't used: it is two compressors plus a hard clip at 0 dBFS.
    - It pushes at most 12 dB past the linear gain. A missed target comes back as `X-Musica1-Warning`, and every export reports `X-Musica1-LUFS` / `X-Musica1-True-Peak`.
  - **Licences:** beat-this MIT; python-stretch / Signalsmith Stretch MIT; demucs MIT, but check the Demucs model weights' own terms before commercial use; pyloudnorm MIT; audio-separator MIT, but the BS-RoFormer weights carry their own licences. All heavy imports are lazy. Without `audio-ml`, analysis uses librosa beat tracking and stretch uses librosa (`default_engine()`); Demucs stems, or `engine: "signalsmith"` requested explicitly, return HTTP 501 with `uv sync --extra audio-ml`.
- **Generation errors** are HTTP errors: 502 (Gradio down or failed) or 422 (bad or unsupported value), never 200 with `status:"error"`.
- **Windows compatibility** — time-stretch uses Signalsmith Stretch (`python-stretch`, wheels for Windows) with `librosa.effects.time_stretch` as fallback, NOT `torchaudio.sox_effects` which requires SoX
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

### Optional generator: ACE-Step 1.5

Install it **outside** this repo, in its own venv. Never add its dependencies to Musica1's `pyproject.toml`.
```powershell
git clone https://github.com/ACE-Step/ACE-Step-1.5 E:\dev\GitHub\ACE-Step-1.5
cd E:\dev\GitHub\ACE-Step-1.5; uv sync                     # Python 3.11 + torch 2.7.1+cu128
uv run acestep-download --model acestep-v15-base             # turbo (main) + base, ~15 GB
cd E:\dev\GitHub\Musica1; .\start_ace_step.bat            # port from config.json ace_step_url (8011)
```

### Running tests

```bash
uv run pytest composer/tests/ -v          # add -m "not perf" to skip the timing test; --run-slow runs real-model tests (downloads, GPU)
cd composer && npm test                   # Vitest unit tests (src/model/*), node mode
cd composer && npm run e2e                # Playwright smoke tests (Chromium; mocked /api, starts its own Vite)
```

First-time e2e setup: `cd composer && npx playwright install chromium`. `E2E_PORT=4183 npm run e2e` runs a second checkout's suite alongside (default port 4173). In dev builds the app exposes a read-only `window.__musica = { getState, getHistory, getTransport }` hook for tests and the console. Stop any `npx vite` you started from `composer/` before `npm ci` on Windows, because a running Vite locks the rolldown binary (EPERM).

### Python dependencies (uv)

`pyproject.toml` `[project]` is the source of truth and `uv.lock` pins it (Python 3.10 only; torch/torchaudio/torchvision come from the PyTorch cu121 index on Windows/Linux). Add a package with `uv add <pkg>`; heavy ML extras go in the optional group `audio-ml`, are imported lazily, and features either fall back (analysis, stretch: librosa) or return 501 when they are missing (contract 5). External generators (ACE-Step) are separate services and add no dependencies. `uv sync` removes anything not in the lock; use `uv sync --inexact` to keep manual extras like torchao.

- **`audio-ml` extra:** `beat-this`, `python-stretch` and `demucs` (`uv sync --extra audio-ml`). `pyloudnorm` is a base dependency. Before installing anything into the shared venv, dry-run with a constraints file pinning `torch==2.5.1+cu121`, `torchaudio==2.5.1+cu121`, `numpy==1.24.4`, `scipy==1.8.1`, `librosa==0.9.2` and `protobuf==3.19.6`, e.g. `uv pip install --dry-run -c constraints.txt <pkg>`.
- **Config overrides:** `MUSICA1_GENERATIONS_DIR`, `MUSICA1_PROJECTS_DIR`, `MUSICA1_GRADIO_URL`, `MUSICA1_GRADIO_AUTH` (`user:pass`), `MUSICA1_CACHE_DIR`, `MUSICA1_AUDIO_ML_DEVICE` (`auto|cuda|cpu`), `MUSICA1_AUTO_ANALYZE` (`0` turns background analysis off) and `MUSICA1_AUDIO_SEPARATOR_CMD`. The same settings exist in `config.json` as `cache_directory`, `audio_ml_device`, `auto_analyze`, `audio_separator_cmd` and `separator_models_directory`.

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

### Generation hub (October 2026, Session 4)
- Generator registry and `GET /api/generators`. `POST /api/generate` runs as a job, with progress and cancel over SSE, and is re-attached after a page reload.
- Generate panel:
  - Generator and mode selectors; unavailable generators are disabled and show the reason.
  - Schema-driven form, a progress bar with queue position and ETA, Cancel, and a list of recent generations.
  - Variations ×N land as a group in the library, with "Audition" to play the takes in sequence.
  - Library drags carry clip meta (MIDI path, prompt, seed).
- RC Gradio modes: Loop, One-shot (note/octave), Variations, MIDI, and style transfer from a selected clip. Foundation-1.2 Samples was verified live.
- ACE-Step 1.5 generator and the timeline AI actions (see Key Technical Decisions).
- Stable Audio 3: feasibility study only, blocked on gated weights (`docs/superpowers/specs/2026-10-09-sa3-feasibility.md`).

### Audio intelligence (October 2026, Session 3)
- Shared job runner (`/api/jobs`, jobs panel, one shared EventSource)
- Clip analysis (BPM, beats/downbeats, key, LUFS) with a cache, background analysis of new clips, and `/api/analyze`; `/api/bpm` now wraps it
- BPM/key badges with tempo/key warning tints; context menu Analyze, Match Project Tempo, Transpose..., Split to Stems...
- Signalsmith time-stretch/transpose, Demucs stems, server-side waveform peaks, and a loudness target with a true-peak limiter on export

### Known Limitations
- Select mode now only sets the loop region. There is no multi-clip selection, and no copy/paste
- Clip `offset` (trim start) is stored, played and exported, but there's no UI to trim yet
- Undo doesn't cover key/scale, song length or generation options (deliberately not document edits)
- Edits to clips while playing reschedule from the current position, which can cause a tiny audible seam at the edit
- Count-in plays only at play start, not on loop wraps. The metronome isn't rendered into exports
- Waveform peaks come from the backend. Only when that fails are they computed on the main thread (about 4 ms per 15 s clip). The browser keeps server peaks per filename for the session, so a file overwritten in place keeps its old waveform until reload
- Key detection is a chroma/profile estimate: it often names the relative major/minor or the dorian neighbour, and has no notion of modulation. BPM for non-loop audio relies on the beat tracker alone
- Stems: the BS-RoFormer preset (audio-separator CLI) is only tested with a fake CLI. The Demucs presets were verified on real clips, but separation quality was not measured
- Background analysis covers every listed clip once (about 1 s CPU each); a very large library takes a while to fill in
- Every export now measures loudness and true peak (about 2 s per 3-minute mix)
- The minimap only scrolls horizontally when clicked or dragged; vertical scrolling is via wheel or scrollbar
- Foundation-1 only generates at 100/110/120/128/130/140/150 BPM. For other project tempos the Generate panel offers "Generate at <nearest> BPM and match tempo", which stretches the takes (a stretched take is no longer bit-exact with the model's output; its MIDI stays at the generated tempo, `meta.sourceMidi`). One-shots ignore the tempo
- Cancelling a generation can't abort a Gradio take that already started or an ACE-Step task: the job holds the GPU until the backend finished (at most 5 min), then ends as cancelled.
- RC Gradio progress during sampling is an estimate (upstream reports no step progress). The queue position is exact.
- ACE-Step turbo + base + Gradio don't all fit fully resident on one 24 GB GPU when other apps also use VRAM.
  - `start_ace_step.bat` therefore defaults to `ACESTEP_OFFLOAD_TO_CPU=true`. Without it, extract crawled until ACE's 600 s timeout.
  - `ACE_STEP_NO_BASE=1` skips the base model, which disables Add part and Extract.
- ACE-Step lego/extract output quality, and how well repaint/extend seams fit musically, have only been checked by ear, not measured. Regenerated regions are placed with hard edges (no crossfade).
- Generation meta (prompt, seed) is attached to library drags only for clips generated in this browser; the history lives in `localStorage.composer_gen_history`. The MIDI path comes from the backend, so everyone gets it.
- Projects and autosaves saved before the key became optional usually store `keyNote: "C"`, so they keep C minor (and its tints) until the key is set to "–"
- Export approximates the browser's mixed mono/stereo up-mix by clip spans; the browser decides per 128-frame render quantum, so the first/last few milliseconds of an overlap can differ slightly
- The Playwright test for "autosave resumes after a failed restore" injects the failure (a throwing select setter): no stored document makes the sanitising loader throw on its own
- (Fixed in the review hardening pass: stored XSS via generation options, the audio-separator pipe deadlock, stale stretch cache, AI results landing in another project, hard-clipped exports, jobs stuck after a backend restart, focus loss every 20 s, CPU jobs starved by queued GPU jobs, right-click seeking/dragging, frozen automation gain, louder mono clips in export, autosave staying paused, whole-track mute on Regenerate Region)
- (Fixed: loop-extend is free-form; clips can be dragged between tracks; loop playback, undo/redo, missing-clip restore and the playback/export gain mismatch)

## Coding Conventions

- **Frontend**: Vanilla JS, no framework. ES modules. Vite for bundling.
- **Backend**: FastAPI with Pydantic models. Routes import config from `config.py`.
- **CSS**: CSS custom properties for theming. Dark theme only.
- **Commits**: Conventional commits (feat/fix/refactor). Co-authored with Claude.
- **No alerts**: Use `toast()`, `dialogInfo()`, `dialogPrompt()`, `dialogSelect()`, or `showDialog()` from `toast.js` instead of `alert()`/`prompt()`/`confirm()`.
- **Frontend logic**: put pure logic in `src/model/*` with a Vitest test. Keep DOM and Web Audio out of it. Never put server- or file-provided text into `innerHTML` unescaped.
- **Line endings**: frontend files are LF. Don't let editors or scripts convert them to CRLF, because it turns every diff into a whole-file rewrite.
