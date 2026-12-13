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
├── stable_audio_tools/              # Core audio generation library (upstream)
│   └── interface/gradio.py          # Gradio UI (modified: "Send to Composer" button)
├── composer/                        # Multi-track composer (our addition)
│   ├── server/                      # FastAPI backend
│   │   ├── app.py                   # App entry, routers, CORS, TrustedHost, static serving (last)
│   │   ├── config.py                # Shared config (config.json + env overrides)
│   │   ├── routes/                  # API endpoints
│   │   │   ├── clips.py             # Recursive list/serve, POST /notify, POST /import, POST /favorite, DELETE + POST /restore
│   │   │   ├── peaks.py             # GET /api/clips/{path}/peaks (mounted BEFORE clips.py)
│   │   │   ├── events.py            # GET /api/events (SSE)
│   │   │   ├── jobs.py              # GET /api/jobs, GET /api/jobs/{id}, POST /api/jobs/{id}/cancel
│   │   │   ├── generate.py          # GET /api/generators, POST /api/generate (-> job)
│   │   │   ├── analyze.py           # POST /api/analyze (inline < 30 s, else a job), POST /api/analyze/override (manual key)
│   │   │   ├── stems.py             # GET /api/stems/presets, POST /api/stems (-> GPU job)
│   │   │   ├── stretch.py           # POST /api/stretch: time-stretch / transpose (Signalsmith)
│   │   │   ├── project.py           # Save/load project JSON
│   │   │   └── export.py            # Mix to WAV/MP3 (+ start/end, target_lufs, normalize)
│   │   └── services/
│   │       ├── audio.py             # Contract-2 mix-down (gain, pan laws, clip mute, -1 dBTP limiter), windowed render, crop, WAV/MP3 encode
│   │       ├── events.py            # In-process pub/sub: publish(event), add_listener(fn)
│   │       ├── jobs.py              # Job runner: CPU pool + single-thread GPU executor, progress, cancel
│   │       ├── analysis.py          # BPM/beats/downbeats (beat_this, librosa fallback), key, LUFS; cache; bg worker
│   │       ├── stretch.py           # Signalsmith (python-stretch) / librosa stretch + transpose
│   │       ├── stems.py             # Demucs presets + optional audio-separator CLI
│   │       ├── peaks.py             # int8 min/max waveform peaks, disk cache
│   │       ├── loudness.py          # LUFS target + true-peak brick-wall limiter
│   │       ├── filecache.py         # .musica1_cache/<kind>/ keyed by path+mtime+size
│   │       ├── mlutil.py            # Lazy heavy imports -> 501, device choice, free_gpu()
│   │       ├── library.py           # Recursive clip scan, metadata, mtime watcher
│   │       ├── takes.py             # Favourite takes (cache/library/favorites.json), delete to .trash, restore
│   │       ├── filestate.py         # Per-file stores (star, manual key, generator facts) that follow delete/restore
│   │       ├── cleanup.py           # Empty trash, unused Stretched/Stems -> trash, cache sweep (startup)
│   │       ├── importer.py          # Own audio -> Imported/<name>.wav (any libsndfile format, 24-bit WAV, never overwrites)
│   │       ├── abc.py               # ABC score (ACE Music Flash) -> type-1 MIDI (voices + chord track), no external tool
│   │       ├── paths.py             # safe_join(), project-name validation
│   │       ├── gradio_proxy.py      # Name-based Gradio /generate client (submit() jobs)
│   │       └── generators/          # Generator protocol + registry
│   │           ├── base.py          # Generator protocol, capabilities, errors, result shape
│   │           ├── __init__.py      # Registry: register/get/describe_all, cached health checks
│   │           ├── defaults.py      # Built-in registration (order = preference per capability)
│   │           ├── common.py        # as_int/as_float, clip/source resolution, output paths, progress
│   │           ├── rc_gradio.py     # Foundation/SAO via gradio_proxy: loop, oneshot, variations
│   │           ├── ace_music.py     # ACE Music V1 Flash client: song, variations (port scan, attribution)
│   │           └── ace_step.py      # ACE-Step 1.5 REST client: song, repaint, extend, lego, extract
│   ├── src/                         # Frontend (vanilla JS + Vite)
│   │   ├── main.js                  # App entry: wiring, autosave, action registrations (shortcuts), help
│   │   ├── actions.js               # Action registry: labels, shortcuts, run(); keydown, palette, hints read it
│   │   ├── store.js                 # THE document + undo history + every mutating action (commit)
│   │   ├── engine.js                # Timeline public API (re-exports engine/*), store subscriptions, initEngine
│   │   ├── engine/                  # The timeline, split by concern (all share engine/state.js S)
│   │   │   ├── state.js             # S: mutable view/interaction state (zoom, scroll, selection, drag, canvases)
│   │   │   ├── constants.js         # Layout constants (ruler 40, header 160, gaps, handle sizes)
│   │   │   ├── geometry.js          # Track layout, time<->x, snap, hit tests (clip/edge/fade/marker/automation)
│   │   │   ├── selection.js         # Clip selection, clipboard ops, selected automation point
│   │   │   ├── view.js              # Mode, snap, zoom, scroll, ruler mode, follow, callbacks
│   │   │   ├── render.js            # requestDraw/overlay loops, static draw, track rows, scrollbar, meters
│   │   │   ├── draw-ruler.js / draw-header.js / draw-clip.js / draw-automation.js  # Drawing parts
│   │   │   ├── input.js             # mousedown (starts drags), hover, mouseup, dblclick, wheel
│   │   │   ├── drags.js             # DRAGS registry: {move(d, pos, e), end(d, e)} per drag type
│   │   │   └── placement.js         # Drops, file imports, insert at playhead
│   │   ├── model/                   # Pure logic, no DOM/audio (unit-tested in test/)
│   │   │   ├── project.js           # Project format v2: serialize / deserialize / migrate
│   │   │   ├── history.js           # Snapshot undo/redo (cap 200, coalescing)
│   │   │   ├── timebase.js          # time<->px, bars<->seconds (time signature), snap
│   │   │   ├── loop.js              # Clip loop math, passes to schedule in a window
│   │   │   ├── clipedit.js          # Left trim, split, loop phase, sourcePositionAt (sample mapping)
│   │   │   ├── fades.js             # Equal-power clip fades + 5 ms de-click, scheduled envelope events
│   │   │   ├── selection.js         # Group move planning, rubber-band hits, group span
│   │   │   ├── markers.js           # Section markers: sanitise, section bounds, Duplicate Section plan
│   │   │   ├── ruler.js             # Ruler ticks (bars/beats or time), bar.beat.tick / mm:ss.mmm readouts
│   │   │   ├── tracklayout.js       # Track tops as prefix sums + binary-search hit test (engine rebuilds it per change)
│   │   │   ├── dragmath.js          # Loop-edge, fade-handle and loop-extend drag math (seconds, no pixels)
│   │   │   ├── trackheader.js       # Track header layout + hit tests, dB readout, pan knob drag, height limits
│   │   │   ├── meter.js             # Peak-meter ballistics, short-term loudness (LUFS) on preallocated buffers
│   │   │   ├── view.js              # Zoom limits, zoom to fit, follow-playhead paging
│   │   │   ├── savestate.js         # Dirty state (hash of the history snapshot), project-name rule
│   │   │   ├── exportopts.js        # Export dialog ranges, file name, /api/export query
│   │   │   ├── fuzzy.js             # Command palette fuzzy match + ranking
│   │   │   ├── keys.js              # Canonical shortcut strings (eventToKey, normalizeKey, formatKey)
│   │   │   ├── midi.js              # Dependency-free SMF parser (notes, tempo map), midiPathOf(clip)
│   │   │   ├── clipboard.js         # Clip copy/paste as data (relative tracks/times)
│   │   │   ├── automation.js        # Automation value at t, point edits, per-window events
│   │   │   ├── mix.js               # Contract 2 gain law, mute/solo, equal-power pan
│   │   │   ├── transport.js         # PlaybackClock (loop wraps), metronome, structureSignature
│   │   │   ├── peaks.js             # Multi-resolution min/max waveform peaks
│   │   │   ├── peak-codec.js        # Decode server int8 peaks into levels
│   │   │   ├── musickey.js          # Key parse/format/spelling/compatibility, projectKey, badge model, key dialog choices
│   │   │   ├── clipname.js          # displayName(filename, meta) / fullName(filename): short clip names
│   │   │   ├── libraryfilter.js     # Library search + folder/tempo/key chips, persisted filter state
│   │   │   ├── sidebarlayout.js     # Sidebar width limits, drag/keyboard resize, persisted prefs
│   │   │   ├── genresults.js        # Generate panel results, re-run requests (same/new seed)
│   │   │   ├── derived.js           # Re-render plans for stretched/transposed clips (derivedFrom)
│   │   │   ├── genform.js           # Generate panel form: modes, schema fields, request, tempo mismatch
│   │   │   ├── genhistory.js        # Generation history, variation groups, clip meta for drags
│   │   │   ├── genopts.js           # Sampler options: defaults + validation (untrusted input)
│   │   │   ├── regionai.js          # Timeline AI actions: sources, placement, menu states
│   │   │   ├── apierror.js          # Readable API error messages (FastAPI 422 arrays)
│   │   │   ├── jobs.js              # Job state folding, missing-job detection
│   │   │   ├── lru.js               # Byte-bounded LRU cache (pinned keys: never evicted, outside the budget)
│   │   │   ├── wavetiles.js         # Waveform tile geometry: fixed-width tiles of file time per zoom
│   │   │   ├── prompttags.js        # Prompt tag dictionary: autocomplete, random prompt, Prompt Guide
│   │   │   ├── toasts.js            # Toast stack policy (at most 4, errors dropped last)
│   │   │   └── ids.js               # UUIDs for tracks/clips
│   │   ├── audio/
│   │   │   ├── context.js           # The shared AudioContext
│   │   │   ├── player.js            # Lookahead scheduler, loop, auto-stop, metronome
│   │   │   ├── mixer.js             # Live node graph per track (gain, automation, pan, master)
│   │   │   ├── buffers.js           # Decoded-audio LRU cache (1.5 GB + pinned timeline files), folder-safe clip URLs, 60 s fetch timeout
│   │   │   ├── envelope.js          # Applies fade envelope param ops to a clip GainNode
│   │   │   └── peaks-source.js      # Pluggable waveform peaks source (server, local fallback)
│   │   ├── view/waveform.js         # Cached waveform tiles per file and zoom (model/wavetiles.js)
│   │   ├── features/
│   │   │   ├── generate/            # Generate panel: panel.js (form/jobs/history), results.js, state.js, audition.js
│   │   │   ├── library/             # Clip library (library.js), preview(.js, -ui.js), drag.js, exclusive.js, sidebar-layout.js
│   │   │   ├── region-ai.js         # Timeline AI actions (context menu) -> jobs -> placeGeneratedClip
│   │   │   ├── events.js            # The one shared EventSource (reconnects with backoff)
│   │   │   ├── jobs.js              # Jobs panel (progress, cancel) + trackJob(job) -> Promise<result>
│   │   │   ├── audio-tools.js       # BPM/key badges; Analyze, Match tempo, Transpose, Split to stems
│   │   │   ├── markers.js           # Marker prompts, colour swatches, section actions (select/duplicate/loop)
│   │   │   ├── meters.js            # Track + master meters, loudness readout (overlay loop, ≤ 30 fps)
│   │   │   ├── position.js          # LCD position readout in the transport bar
│   │   │   ├── project-status.js    # Project name, dirty dot, "Saved hh:mm", New/Load warnings, beforeunload
│   │   │   ├── export-dialog.js     # The export modal (format, loudness, range, file name, result)
│   │   │   ├── palette.js           # Command palette (Ctrl+K) over the action registry
│   │   │   ├── help.js              # Help dialog (H), shortcuts read from the action registry
│   │   │   ├── import.js            # Own audio: OS file drops on the timeline + "Import audio files..."
│   │   │   ├── autosave.js          # localStorage autosave: writes only on change, off until the restore finished
│   │   │   ├── midi-viewer.js       # Piano-roll dialog for a clip's MIDI + Download .mid
│   │   │   ├── track-color.js       # Track colour palette popover
│   │   │   ├── onboarding.js        # Empty-project card (three steps)
│   │   │   └── peaks.js             # Plugs GET .../peaks into peaks-source
│   │   ├── sidebar.js               # Prompt tools (autocomplete as an ARIA combobox: Enter accepts, Tab leaves; guide; Options); re-exports the library API
│   │   ├── minimap.js               # Overview strip with draggable viewport
│   │   ├── toolbar.js               # Mode buttons, snap grid select, zoom, undo/redo buttons
│   │   ├── context-menu.js          # Right-click menu: kinds, submenus (Loop/AI/Tempo & Key), keyboard nav, hints
│   │   ├── project.js               # Save/load/new/export UI around model/project.js
│   │   ├── toast.js                 # Toast notifications + dialog system
│   │   ├── api.js                   # Fetch wrappers for all backend endpoints
│   │   ├── style.css                # Dark theme CSS
│   │   └── chrome.css               # Ruler/header/meter/transport/menu/palette/dialog styles + a11y pass (loaded after style.css)
│   ├── scripts/check-node.mjs       # Node.js 22.12+ check (start.bat)
│   ├── test/                        # Vitest unit tests for src/model (+ fixtures/)
│   ├── tests/                       # pytest suite for the backend (+ fixtures/: real Gradio schema)
│   ├── e2e/                         # Playwright tests (API mocked, no backend needed)
│   ├── index.html                   # App shell
│   ├── vite.config.js               # Vite build config with API proxy + Vitest config
│   ├── playwright.config.js         # Chromium, starts its own Vite on :4173 (E2E_PORT)
│   ├── package.json                 # npm scripts; dev dependencies only; engines node >=22.12
│   ├── start.sh                     # Linux/macOS: build if needed, start the Composer backend
│   └── dist/                        # Built frontend (served by FastAPI)
├── models/                          # Downloaded AI models
├── generations/                     # Generated WAV files (shared between both apps)
├── projects/                        # Saved composer projects (JSON)
├── config.json                      # Shared config (see "config.json keys" below)
├── pyproject.toml / uv.lock         # Python deps (uv); setup.py is upstream's, kept for merges
├── setup.bat / setup_musica1.py     # First-time setup: checks Python, uv, Node 22.12+, git, models
├── start.bat                        # Windows launcher (Gradio + Composer, optional ACE-Step/ACE Music; --no-gradio, --ace-music)
├── start_ace_step.bat               # Starts the optional ACE-Step API if installed
├── start_ace_music.bat              # Starts the optional ACE Music service (low-VRAM) if installed
├── start_ace_music_only.bat         # start.bat --ace-music: Composer + ACE Music, no Gradio/Foundation
├── CHANGELOG.md                     # Upstream versions + the "Musica1" section
└── docs/superpowers/                # Design specs and implementation plans
    ├── specs/                       # Feature design documents (incl. SA3 feasibility)
    └── plans/                       # Step-by-step implementation plans
```

**config.json keys:** `models_directory`, `generations_directory`, `hffs` (upstream model downloader), `projects_directory`, `gradio_url`, `gradio_auth` (`["user", "pass"]`), `cache_directory`, `trash_keep_days`, `separator_models_directory`, `audio_ml_device` (`auto|cuda|cpu`, Demucs only), `auto_analyze`, `audio_separator_cmd`, `gradio_autostart`, `ace_music_url`, `ace_music_cmd`, `ace_music_models`, `ace_music_out`, `ace_music_low_vram`, `ace_music_autostart`, `ace_step_url`, `ace_step_dir`, `ace_step_autostart`, `ace_step_api_key`, `ace_step_base_model`. Only the first few are in the shipped file; the rest have defaults.

## Key Technical Decisions

- **Canvas-based timeline** — waveform-playlist was used initially but replaced with a custom Canvas engine (`engine.js`) because waveform-playlist doesn't support multiple clips per track or drag-between-tracks
- **Composer architecture (frontend):** `store.js` owns the document (`doc`: bpm, timeSignature, masterVolume, loopRegion, markers, tracks). Every edit goes through a store action or ends with `commit(label)`. Never mutate `doc` from UI code without committing. Gestures (drags) mutate live, call `touch()` for redraws, and commit **once on pointerup**. Continuous controls (master slider, BPM typing) commit with a `coalesceKey` that only merges the input events of one gesture or key burst (the master slider keys it per pointer press / key burst); header pan/volume drags commit once without a key, and double-click resets ("Reset track pan/volume") are their own step, so separate gestures never merge into one undo entry. Subscribers: `change` (redraw, mixer sync, reschedule), `history` (toolbar), `applied` (document replaced by load/undo: resync UI and playback). The timeline (`engine.js` + `engine/`) holds only view state, all of it in `engine/state.js` `S` (zoom, scroll, selection, drag, canvases); modules read and write `S.x` and never keep their own module-level `let`. A new drag type is an entry in `engine/drags.js` `DRAGS` plus the `S.dragState = { type, ... }` that starts it in `input.js` onMouseDown (`test/drags.test.js` checks the two match). Other modules keep importing from `engine.js`, the facade. **Async safety:** `loadDocument` / `applyProject` are superseded by a later load or New (they then change nothing and resolve `{stale: true}`; `isRestoring()` is true only for the newest load). Async work that writes into the document captures `documentGeneration()` first and gives up when it changed (`placeGeneratedClip`, `addClipFromLibrary`, Match tempo/Transpose, stems); drops during a load are refused. The engine registers a gesture finisher (`setGestureFinisher`): `commit`, `undo`, `redo` and async writers (`endGesture()`) end an active drag first, so a half-dragged state never lands in someone else's undo step. A drag also ends when the left button is no longer held or the window loses focus. Clip fetches time out after 60 s (`FETCH_TIMEOUT_MS`).
- **Project format v2 (contract 3)** is implemented in `src/model/project.js`. Clips may carry `mute: true` (per-clip mute; omitted when off), `phase` (seconds into the loop segment where the first pass starts, 0 ≤ phase < duration; set by left-trimming or splitting a looped clip), and `fadeIn` / `fadeOut` (seconds, equal-power). All three are optional, serialized only when > 0, and migrate absent → 0. Partial fades add the optional progress fields `fadeInFrom` (default 0), `fadeInTo` (1), `fadeOutFrom` (1), `fadeOutTo` (0), each in 0..1, serialized only when non-default and only with their fade, sanitised on load (out of range, not rising, or without a fade → default); see Clip fades below. The sample heard at clip time t is `offset + ((phase + t) mod duration)` (`model/clipedit.js` `sourcePositionAt`); `passesInWindow`, the waveform view and export's `_clip_samples` all follow it. Save, load and autosave all go through `serializeProject` / `deserializeProject`, which migrate v1 files (`{bpm,keyNote,...}`), v1 autosaves (`{engine:{tracks}}`) and the oldest `file`/`startBar` clips. Unknown keys are preserved at project, track and clip level (in memory as `extras` / `extra`). `keyNote`, `keyScale`, `targetLength` are top-level extras. `automationVisible` is saved as an extra track key (view state). Tracks may carry `height` (px, 72..240, clamped on load; omitted for the default 90), which is part of the document and of undo. Runtime-only clip fields: `trackId`, `buffer`, `missing`.
  - **Section markers:** top-level `markers: [{id, time, name, color}]` (seconds, sorted by time; `color` `#rrggbb`; `name` ≤ 40 chars, shown as canvas text only). Omitted when empty, absent → `[]`, sanitised by `model/markers.js` `cleanMarkers`, which keeps unknown marker fields (in memory as `extra`, saved back and copied by Duplicate Section). They are part of the document and of undo snapshots. A marker's section runs to the next marker at a later time; the last one to the arrangement end (at least one bar). `planDuplicateSection` copies the clips that **start** in the section (and its markers) to right after it and shifts every clip and marker at or after the section end by the section length; clips that start before the section are left alone. Volume automation follows (`duplicateSectionAutomation`: the section's points are copied into the duplicate, later points shift) and a loop region that starts at or after the section end shifts too (`shiftLoopRegion`; one that straddles the section end stays), all in the same undo step. One store action each (`addMarker`, `renameMarker`, `setMarkerColor`, `deleteMarker`, `duplicateSection`; marker drags commit `Move marker` on pointerup).
- **Selection model:** clip selection is view state in the timeline (`engine/selection.js`, state in `S.selection`) (a set of clip ids plus the last-clicked "primary" clip that single-clip features get from `getSelectedClip()`; `getSelectedClips()` returns all). It is never in the document or undo history; undo prunes ids that no longer exist, load/New clears it. Click selects one clip, Shift/Ctrl-click toggles, Ctrl+A selects all, Esc clears, and in Move mode a drag on empty timeline draws a rubber band. Dragging a selected clip moves the group (`model/selection.js` `planGroupMove`: the leftmost clip snaps, a track change applies only if every target track exists). Delete, D, S, Ctrl+C/X/V and the clip menu act on the whole selection (the menu only when the right-clicked clip is part of it). The clipboard is in memory (`model/clipboard.js`): paste goes to the snapped playhead, onto the source tracks or onto the track whose header was clicked last, creating tracks as needed. Every one of these is a single store action = one undo step.
- **Snap grid** (toolbar select, view pref `snap` in `localStorage.composer_view`): Bar, 1/2, 1/4, 1/8, 1/16 (note values at the quarter-note tempo, grid restarting at every bar line) or Off; `model/timebase.js` `snapTime`. It applies to move, left trim, loop-extend, loop region, Split Here, paste and library drops; Alt while dragging bypasses it. Fade lengths are never snapped.
- **Missing audio** never drops clips. They stay in the model flagged `missing`, are drawn as red hatched placeholders, are skipped by playback, are saved unchanged and are listed once in a toast. Autosave (`localStorage.composer_autosave`, v2 JSON) is paused until the startup restore finishes and while any restore runs. View prefs (zoom, loop, metronome, count-in) live in `localStorage.composer_view`.
- **Undo/redo:** snapshot history (`model/history.js`) of the document only (tracks, clips, automation, bpm, time signature, master, loop region), not zoom, scroll, selection, playhead, key/scale or generation options. Capped at 200 entries. Load/New reset it. Snapshots were chosen over Immer patches because the document is small and restoring a snapshot can't drift.
- **Playback** (`audio/player.js`) is a lookahead scheduler (25 ms timer, 100 ms window) driven by `PlaybackClock`. Loop wraps are window boundaries; clips sounding across the wrap get a 5 ms de-click ramp down into the loop end and up again at the loop start (`passesInWindow` `wrapOut`/`wrapIn`, playback only; export has no loop region). Mixer edits apply live via `setTargetAtTime` (only params whose target changed). Structural edits while playing (clips, fades, loop region, tempo) reschedule from the heard position: a committed change at once, a live drag at most every 120 ms (`LIVE_RESCHEDULE_MS`). Graph: source → clip gain (fade envelope) → automation gain → track gain (volume × mute/solo) → StereoPanner → master, i.e. contract 2, the same law as export.
- **Rendering:** two stacked canvases. `#timeline-canvas` is static and redrawn only on change through `requestDraw()`. `#timeline-overlay` (playhead, header level meters) is the only layer repainted during playback. `engine.addOverlayListener(fn)` hooks run at the start of every overlay frame (`features/position.js`, `features/meters.js`; a `true` return repaints the meter column); `setTrackMeterPainter` draws into each header's meter well. Waveforms are cached tiles per (file, zoom, tile of file time) from multi-resolution peaks (`model/wavetiles.js`; trimming, splitting and copies reuse them), and the first/repeat pass alpha multiplies the clip's own (a muted clip stays dimmed). Seams and crossfades come from a per-track memo (`model/fades.js` `makeEdgeMemo`, keyed by `edgeSignature`), so the scheduler and the redraw don't recompute them every tick. **Audio buffers:** the store pins every timeline file in the buffer LRU after each committed change (`pinBuffers`: never evicted, outside the 1.5 GB budget that previews and auditions share; files that lose their pin count as just used), `applySnapshot` reuses the replaced clips' buffers by filename, and the library calls `store.filesAvailable(listed files)` after each fetch, so a clip shown as missing loads again when its file comes back (restored take). Clips outside the visible x range are skipped; track tops come from `model/tracklayout.js`. The minimap redraws through `engine.addDrawListener` and a ResizeObserver (no polling). `audio/peaks-source.setPeaksProvider()` can plug in server-side peaks.
- **Clip URLs:** use `clipPathUrl()` from `audio/buffers.js` (encodes each path segment, keeps `/`).
- **Timeline geometry:** the ruler is 40 px: a 15 px marker lane on top, the loop band below it, then the bar/beat (or time) ticks (`model/ruler.js`). Track headers are 160 px wide; their controls come from `model/trackheader.js` `headerLayout(height)` (all hit targets ≥ 20 px). A track's height is the optional `height` (72..240 px, default 90) plus the automation lane. e2e geometry lives in `e2e/fixtures.js` `LAYOUT`.
- **Action registry (`src/actions.js`):** every command is registered once in `main.js` with `{id, label, group, keys, run, enabled?, keywords?, dispatch?, palette?}`. The document keydown handler runs `actionForEvent(e)` (shortcut strings are canonical, `model/keys.js`), the command palette (`Ctrl+K`, `features/palette.js`) lists the registry, and context-menu items (`setShortcutResolver`) and toolbar tooltips show `shortcutHint(id)`, so a shortcut is defined in one place. `Ctrl+B` is registered with `dispatch: false` because `features/library/sidebar-layout.js` owns that key. Add a new command there instead of another `keydown` listener. **While typing** (`model/keys.js` `textEntryKind` / `shortcutAllowedIn`): in a text input, textarea or contenteditable only `Ctrl+S` and `Ctrl+K` run (their browser defaults are prevented); `Ctrl+Z`/`Ctrl+Y` stay the field's own undo, and `Ctrl+B`, `Ctrl+A`, copy/paste and plain keys stay with the field. In a select, document undo/redo also work (a select has no undo of its own). Sliders, checkboxes and buttons keep every shortcut.
- **Context menu:** items carry `data-kind` (`clip`, `track`, `timeline`, `ruler`, `marker`). Items with `data-group` (or a default group for feature actions in `ACTION_GROUPS`) live in the Loop ▸ / AI ▸ / Tempo & Key ▸ submenus; `addContextMenuItems(kind, items)` accepts an optional `group`. The menu is keyboard-operable (it stops key propagation while focused). In e2e, open a submenu with `openSubmenu(page, group)` and select items with `.ctx-item:not(.ctx-parent)` when matching by text.
- **Meters:** `audio/mixer.js` taps every strip after the panner and the master after its gain with a splitter + two AnalyserNodes (fftSize 2048, buffers preallocated), and the master again through a K-weighting pair (high shelf 1682 Hz +4 dB, high pass 38 Hz) for loudness. `features/meters.js` reads them at most 30 times a second while playing (`model/meter.js` ballistics, `ShortTermLoudness` over 3 s, no gating, so it is approximate) and idles when stopped. The mixer exists only while playing.
- **Save state:** `features/project-status.js` compares a hash of the current undo-history snapshot (`store.currentSnapshotJson()`) with the one recorded at the last Save/Load/New (`model/savestate.js`), plus a flag for non-undoable changes (rename, key, song length). It persists in `localStorage.composer_saved`, so a restored autosave that differs from the last save shows as dirty. New/Load ask (`showDialog`) only when dirty; `beforeunload` prompts only when dirty. Save uses the project name and asks only while Untitled (Save As in the palette). The unsaved-changes dialog offers Cancel / Save first / Discard (`confirmDiscard(..., {onSave})`; it goes on only if the save worked). Load and "Delete a saved project..." list projects newest first with their dates (`GET /api/project?details=true` → `[{name, modified, size}]`; the plain list stays a sorted name array); `DELETE /api/project/{name}` removes only the project file.
- **Dialogs:** `toast.js` dialogs and the feature dialogs (export, MIDI, palette) are `role="dialog"` `aria-modal`, use `trapFocus(container)` (Tab stays inside, focus returns to the opener on close; the listener is on the container, not `document`) and `preventDefault()` the keys they consume, so an Enter that closes a dialog can't re-activate the button that opened it. `dialogPrompt(title, value, {suggestions})` shows clickable presets; `showDialog(..., {onClose})` reports every close, and a button `action` that returns `false` keeps the dialog open (required fields). Save / Save As with a typed name that another saved project already has (case-insensitive) asks "Replace project?" first. Every `api.js` call goes through `request()` with a timeout (30 s; export 15 min, stretch 10 min, analyze/stems 2 min) that rejects with `err.timeout`. Disabled context-menu items toast their reason when activated. The jobs panel updates its rows in place.
- **Toasts:** at most 4 on screen (`model/toasts.js` `MAX_TOASTS`): a new toast drops the oldest non-error first (errors only when nothing else is left, never the newest); errors stay at least 8 s. The bottom-right stack is capped at the lower half of the window (`#toast-container` max-height, oldest clipped), so it never covers the ruler or the transport bar.
- **Library & sidebar** (`features/library/`):
  - The list is one Tab stop (roving tabindex: the focused or first row has `tabindex=0`); ↑/↓/Home/End move between rows; rows carry `aria-keyshortcuts` (Enter, Shift+Enter, F, K, Delete; K = the key badge, which is no Tab stop of its own). A refresh reuses every row whose signature (clip JSON, prefix, display name, relative time, project tempo/key, decorator epoch) is unchanged and moves only what changed, then gives focus back to the row that had it, so a live `clips_changed` never loses the keyboard position.
  - Rows show `displayName()` (`model/clipname.js`: cleaned prompt, else the file name without timestamp/hash/seed/metadata, max 5 words); the full file name, folder, duration and BPM/key are in the row tooltip. Rows carry `data-filename` (e2e selectors use it). Timeline labels may import the same `displayName`.
  - Search (name, file name, folder, prompt; all words must match) and chips (folder, ★ Favorites, Fits tempo ±0.5 BPM or half/double, Fits key = same pitch set) live in `model/libraryfilter.js`; the state persists in `localStorage.composer_library_filter`.
  - **Culling takes** (`features/library/takes.js`, `services/takes.py`): a row's ☆ button or `F` on the focused row stars it (`POST /api/clips/favorite`, stored server-side in `<cache>/library/favorites.json`, listed as `favorite: true`). ✕ or `Delete` on the focused row asks, then `DELETE /api/clips/{path}` moves the WAV and its MIDI/score siblings to `<generations>/.trash/<time>/<path>` (dot folders are never listed; nothing is removed for good) and the toast offers Undo (`POST /api/clips/restore {trash}`). Moves are `os.replace` (same volume, never a copy), siblings first and the WAV last, all under `filestate.LOCK`, rolled back on failure: a file Windows won't move because it is open (preview, analysis) answers 409 with a string `detail` ("in use right now, try again"), which the UI tells apart from the saved-projects 409 (`detail.projects`). **Cleanup** (`services/cleanup.py`, `routes/cleanup.py`, palette "Empty the trash..." / "Clean up unused stretched clips and stems...", `features/cleanup.js`): the trash is emptied only on request (or entries older than `trash_keep_days` at startup; default 0 = never); unused derived files (`Stretched/`, `Stems/` not in any saved project nor in the open one, which the page sends as `keep`) move to the trash, never deleted; at startup (`__main__` only, not in tests) a background sweep removes hashed cache files older than 180 days and the oldest beyond 512 MB (the per-file stores are not hashed names, so they stay). The clip-list memos (`library._meta_cache`, `analysis._meta_memo`) are keyed by clip path, one entry per file. **Per-file state** (`services/filestate.py`): the star, a manual key and generator facts register as stores (`take`/`put`, one RLock); a delete moves the take's entries to `.trash/<time>/.state.json` and a restore puts them back, so a new file that later gets the same name starts clean. A take used by a saved project answers 409 with the project names unless `?force=true`; the dialog also says how many timeline clips use it (they keep playing until a reload, then show as missing). Row `F`/`Delete` only act when the row got its focus from the keyboard (`trackKeyboardFocus`: a row keeps focus after a mouse drag onto the timeline, and then `F` must still zoom to fit and `Delete` delete timeline clips); when they act they stop propagation. `toast(msg, type, ms, {action: {label, run}})` shows one action button.
  - Preview (`preview.js`): one clip at a time on its own GainNode (0.8) on the shared AudioContext straight to the destination (the mixer graph only exists while the transport plays). Starting another preview or an Audition (`exclusive.js` slot), dragging a clip, or timeline Play stops it. Loop toggle: `composer_preview_loop`.
  - Every sidebar drag (library rows, Generate results) goes through `drag.js` (`clipPayload`, `attachClipDrag`), so the timeline gets the same payload.
  - Sidebar width 220-440 px (default 280), collapsed with Ctrl+B / the « button: `localStorage.composer_sidebar`. The timeline follows through its ResizeObserver.
  - Key badges use conventional spelling (`shortKey`/`spellKey`). Clicking one (library, timeline clip, or the clip menu's Set Key...) posts `POST /api/analyze/override {filename, key, scale}` (key null = back to detection). Overrides live in `<cache>/analysis/overrides.json` keyed by clip path; the clip list reports `meta.keySource: "manual"`, `POST /api/analyze` `key_source: "manual"` + `detected_key`. Timeline clips of the file get the key in one commit ("Set clip key", undoable). Undo semantics: the server override is the source of truth for the library and analysis, so after undo/redo every file whose timeline key changed has its override re-posted to match the restored clip meta (`model/musickey.js` `keyOverrideResync`; a non-manual key posts `key: null`, back to detection) and the library badge follows.
  - Generate results (`generate/results.js`): the last 6 finished jobs under the Generate button; history entries keep the `request` body so "Again (same seed)" / "New seed" can re-submit it.
- **No circular imports** — backend config lives in `composer/server/config.py`, not `app.py`. All routes import from config, never from app
- **Gradio `/generate` API (upstream v1.4): 25 inputs, mapped by name, never by hand-kept position.** Upstream wraps `generate_cond` in `*args`, so `view_api()` only shows `param_0..param_24`. `gradio_proxy.parse_schema()` maps each input real name → component label → known layout position (v1.4 has 25 inputs, legacy 17), and refuses to call if anything stays unresolved. Canonical order: `prompt, negative_prompt, bars, bpm, note, scale, sample_type_loop, sample_type_oneshot, oneshot_note_name, oneshot_octave, wetdry_dry, wetdry_wet, cfg_scale, steps, preview_every, seed, sampler_type, sigma_min, sigma_max, cfg_rescale, init_audio_checkbox, init_audio_input, init_noise_level, generate_midi, generate_spectrogram`. Gotchas: bars/BPM dropdowns validate **ints** even though the schema says strings, and BPM must be one of the model's choices (100/110/120/128/130/140/150 for Foundation-1); the octave dropdown really uses strings; `steps` must stay an int (a float crashes k-diffusion). The MIDI output comes back as `None` via the API, so the proxy finds the `<stem>_basic_pitch.mid` sibling on disk. A snapshot of the real schema lives in `composer/tests/fixtures/`.
- **Foundation-1.2 (verified 2026-10-09 on the HF API, repo sha `7b10fbbb`, upstream `43dcbb4`):** `Foundation-1.2-Samples.safetensors` and `Foundation-1.2-Keybeds.safetensors` (2.43 GB each) live in the same `RoyalCities/Foundation-1` repo as `Foundation_1.safetensors` and share its `model_config.json`, so `config.json` `hffs` needs no new entry. Upstream's downloader always fetches the whole repo (all three, ~7.3 GB); to get one file use `hf_hub_download("RoyalCities/Foundation-1", "Foundation-1.2-Samples.safetensors", local_dir="models/RoyalCities-Foundation-1")`. The model dropdown lists every checkpoint under `models/` and auto-loads a name matching `foundation…1.2…samples` first. Keybed behaviour is chosen by file name (`keybed` in the name), so don't rename the files. Same BPM/bars choices as Foundation-1.
- **Own audio (import):** `POST /api/clips/import?name=<file name>` takes the raw file bytes (max 200 MB, 20 min), decodes any libsndfile format and stores `Imported/<sanitised name>.wav` (24-bit, `_2`, `_3`... instead of overwriting; the name is claimed with a dot marker `.<name>.reserve` created `O_EXCL` until the WAV is written, so concurrent imports never take the same name; Windows device names such as `CON` get a trailing `_`), then publishes `clip_added` (source `import`), so analysis and the library pick it up. Files dropped on the timeline from the OS (`engine.setFileDropHandler`) or picked with the palette's "Import audio files..." go through `features/import.js`: the first lands where it was dropped (or at the playhead), the rest on new tracks.
- **Placing without dragging:** library and Generate result rows insert their clip at the snapped playhead on double-click or Shift+Enter (`drag.js` `attachClipInsert` → `engine.insertClipAtPlayhead`): on the track selected last, else a new track. Enter still previews.
- **Batch tools and palette:** Analyze, Match Project Tempo and Transpose act on the whole selection in one undo step (`renderDerivedMany`: renders one after another, applies all in one commit, nothing when the project changed); "Match all clips to the project tempo" is a palette command. `audioToolCommands()` and `regionActionCommands()` put the Tempo & Key tools, stems and the AI actions in the action registry. `Ctrl+Enter` generates and works while typing (it is in `TYPING_SHORTCUTS`; no shortcut runs while a dialog is open).
- **Per-track export:** the export dialog's Files option "One file per track (stems)" exports every heard track (mute/solo as in playback) as its own single-track project, same range and master, no loudness target and **not limited** (`?limit=false`), named `<name> - <track>` (`model/exportopts.js` `trackStemExports`), so the stems add up to the unlimited mix (pytest checks it to 1e-5). The dialog's WAV row picks 16-bit, 24-bit (default) or 32-bit float (`?subtype=PCM_16|PCM_24|FLOAT`, backend default PCM_16); an unlimited render whose peaks exceed 0 dBFS in an integer WAV or MP3 warns that they were clipped and suggests float.
- **Output folders (v1.4):** `generations/Loops/`, `One_Shots/`, `Batch_Generation/{Loops,One_Shots}/<run>/`. `Keybed_Source/`, `Layered_Keybed_Source/` and `Sampler_Exports/` are instrument internals and are not listed in the library.
- **Clip identifier (contract 1):** POSIX path relative to the generations root (`Loops/x.wav`, legacy `x.wav`). Served at `GET /api/clips/{path:path}`. List items: `filename, name, folder, duration, sampleRate, modified, midi, meta` (+ legacy `file_size`, `created_at`). `meta` is the cached analysis `{bpm, bpmSource, key, keyConfidence, lufs}` or `{}`.
- **Security:** every user-supplied path goes through `services/paths.safe_join()` (400 on absolute paths, drive letters, `..`, NUL, `:`, or anything resolving outside the base). Project names: `^[\w\- .]{1,64}$`, no leading dot, no Windows device names. Project bodies: a JSON object, max 5 MB (also enforced while streaming a chunked upload), stored verbatim through an atomic write in a worker thread. **Derived audio** (stretch, stems) is written with `filecache.write_audio_atomic` (dot-named temp file in the same folder, then `os.replace`) and records the source it was made from (`filecache.record_derived`: path + mtime_ns + size in `<cache>/derived/`); `derived_fresh` trusts an output only for that exact source (moves keep mtimes, so "newer than the source" isn't enough; outputs from before the record still use that rule); the library scan prunes excluded and dot folders before descending and skips dot files. The library watcher logs and retries a failed scan. The Gradio client's state lock is never held during network I/O (`_connect_lock` serialises connects), and built-in generators register under a re-entrant lock. `TrustedHostMiddleware` only answers `Host: 127.0.0.1` / `localhost` (DNS rebinding); `security.py` `CrossSiteGuard` refuses state-changing requests (POST/PUT/PATCH/DELETE) from other web sites with 403 (CSRF: CORS only limits reading): browser requests need `Sec-Fetch-Site` same-origin/none or an Origin equal to this host, the Gradio origin may only POST `/api/clips/notify`, and requests without Origin and Sec-Fetch-Site (curl, scripts, tests) pass; tests use `TestClient(app, base_url="http://127.0.0.1")`. Projects and autosaves are untrusted input: generation options go through `model/genopts.js` `sanitizeGenOpts()` and are set as DOM properties, never interpolated into HTML.
- **Events (contract 4):** `GET /api/events` is SSE with unnamed `data: {"type": ...}` messages, so use `EventSource.onmessage` and dispatch on `type`. Keepalive every 15 s. Backend code calls `services.events.publish({...})` (thread-safe). Types: `clip_added`, `clips_changed` (2 s mtime poll, only while subscribed; `{added, removed}` plus `analyzed: [...]` when background analysis finished), `job_progress`, `job_done`, `job_error`. In-process hooks use `events.add_listener(fn)` (called synchronously in the publisher's thread; keep it quick). The frontend opens **one** EventSource in `features/events.js`; never create another.
- **Clip fades (contract 2):** every clip has an envelope `P(xIn(τ)) · P(xOut(τ))` over its whole timeline span, `P(x) = sin(π/2·clamp(x,0,1))`, τ = time since the clip start (across loop passes, not per pass), with the fade progress `xIn(τ) = fadeInFrom + (fadeInTo − fadeInFrom)·τ/fadeIn` and `xOut(τ) = fadeOutTo + (fadeOutFrom − fadeOutTo)·(length−τ)/fadeOut`. With the default progress (0→1, 1→0) that is the plain `sin(π/2·τ/fadeIn) · sin(π/2·(length−τ)/fadeOut)`.
  - **Partial fades:** non-default progress describes part of a longer curve; progress keeps changing linearly past the fade's own span until it reaches 1, so a partial fade-in on a left half carries on if the clip is lengthened. Splitting (`splitFadeFields`) splits each fade as a curve: the left half keeps the first part (e.g. `fadeIn: d, fadeInTo: d/F`), the right half continues it (`fadeInFrom: d/F`). Dragging a fade handle or setting a fade (`setClipFades`) makes it a plain fade again.
  - **De-click (`DECLICK`, 5 ms):** an edge whose fade starts from silence gets at least the de-click length (max, as before); an edge that starts or ends mid-curve (partial progress, or a fade longer than the clip) gets an extra 5 ms ramp multiplied in; plain fades that would overlap are scaled down to meet (only when neither edge is mid-curve).
  - **Seam rule:** no de-click at a seamless seam (`isSeamless` / `seamEdges`): two clips on the same track, both audible (not muted, not missing), same file, right starting where left ends (±1 µs), and contiguous in the source: right's first sample follows left's last one in the file, or left ends at the end of its loop segment and right starts at its start, or left reaches the end of right's loop segment and right continues from the wrap. So a split is transparent (sample-identical in export), and a copy placed right after a loop continues it like a longer loop would. Player, export (`services/audio.py` `is_seamless`, `clip_envelope`) and the split itself (the clip's own seams) use the same rule.
  - **Crossfades:** audible clips (not muted, not missing) joined by seamless seams form a **chain** that sounds like one clip. Where two chains on the same track overlap staggered (the right one starts after the left one starts, before it ends, and ends after it), the left chain fades out and the right one fades in over the overlap (`crossfadeEdges` / `services/audio.py` `crossfade_specs`); with the equal-power law that is an equal-power crossfade (gA² + gB² = 1). Each piece of a chain gets its share of the curve as a fade with progress (`xfadeIn`/`xfadeInFrom`/`xfadeInTo`, same for out), so splitting inside a crossfade is sample-identical. A crossfade replaces a plain edge whose own fade is shorter than the crossfade's whole curve; an edge with its own partial fade keeps it; a chain inside another or chains starting together get none. Nothing is stored in the project: crossfades follow positions (drags, trims, undo). Player (`passEnvelopeOptions(seams, clip, pass, xfades)`), export (spans from the rendered extents) and the waveform overlay (blue curve) apply it; splitting ignores it (the chain recomputes it). Fade handles still show and drag the clip's own fades. `test/fixtures/fade-curve.json` `crossfadeCases` (with optional `progress`) pins the rule for both suites.
  - The browser schedules the envelope per pass on the clip gain node (`model/fades.js` `envelopeEvents` → `envelopeParamOps` → `audio/envelope.js`: curves never overlap in AudioContext time, late windows are trimmed, the fallback follows the curve with linear ramps), export multiplies the same curve per sample (`services/audio.py` `clip_envelope` / `envelope_gain`); `test/fixtures/fade-curve.json` pins the values (plain, partial, seam cases) for both Vitest and pytest. The waveform overlay draws the same curve without de-click. Clips placed by timeline AI actions get 10 ms fades (`AI_SEAM_FADE`).
- **Gain law (contract 2):** export renders `master × trackVolume × automation(t)` (× each clip's fade envelope, above) with the Web Audio StereoPannerNode equal-power pan; normalisation is opt-in (`?normalize=true`, or a real bool `"normalize"` in the body; anything else is 422). A mono clip uses the mono pan law unless a stereo clip on the same track is playing at that moment (then it is up-mixed, as the browser's panner input does). Muted clips (`clip.mute`) are skipped. Upstream clips are about 0 dBFS, so unnormalised multi-track mixes often go over 0 dBFS: without a loudness target they are **limited** to -1 dBTP (`loudness.limit`, gain reduction only, never a hard clip) and the response carries `X-Musica1-Warning`. A `start`/`end` range shorter than one sample is 422. `mix_down(start=, end=)` renders only that window (clips outside it are skipped, a long looped clip costs only its windowed part) and mixes track by track into one buffer; files already at 44.1 kHz are lazy views (`audio._FileSlice`: only the frames a window needs are read from disk; other rates are still decoded and resampled whole, because soxr's output length isn't a reliable formula), and gain/automation/pan run in `GAIN_BLOCK` (2^20-frame) blocks, so a 5 s window of a 10 min file peaks at ~8 MB instead of ~210 MB and a full 10 min render at ~606 MB instead of ~808 MB (`tests/test_render_memory.py` checks lazy vs whole-file renders are sample-identical, `LAZY_SOURCES = False` is the old path); export ranges and region sources (`render_source`) use it. Renders are capped at `MAX_RENDER_SECONDS` (1 h): a longer project, clip extent or `end` is a 422 (`RenderTooLongError`) checked before decoding where possible. Automation frame positions are float64. True peak is oversampled in overlapping blocks (`loudness._BLOCK`), bit-identical to one pass.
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
- **ACE Music V1 Flash** (verified against 0.1.1 and live on an RTX 4090, 2026-12-13; code Apache-2.0, weights under the *ACE Music v1 Flash Community License*):
  - **Install:** its own `acemusic` command and uv-managed Python 3.13 environment, outside this repo (README "ACE Music V1 Flash"). `acemusic service start` (with `ACEMUSIC_LOW_VRAM=1`: ~9 GB VRAM instead of ~15, same speed); `POST /api/shutdown` frees the GPU.
  - **Finding it:** `ace_music_url` (`MUSICA1_ACE_MUSIC_URL`); without one, 23765 and then 23766–23784 (the service moves up when its port is taken), probed in parallel because a closed localhost port costs ~2 s per connect on Windows; a scan that found nothing is repeated at most every 30 s (`SCAN_RETRY`). Tests set `config.ACE_MUSIC_URL_SET = True` (conftest) so nothing scans.
  - **Health:** `/api/identity` must say `service: "acemusic"`; `/api/info` `readiness` must be `ready` (`warming`, `cold`, `failed` give the reason).
  - **Request:** `POST /api/sessions {caption, lyrics, duration, seed, bpm, keyscale, timesignature (numerator), abc}`; empty lyrics = instrumental. Follow `GET /api/sessions/{id}/events?since=N` (pages of at most 256: read on while a page is full); download `/wav` to `generations/ACE-Music/Songs/` (48 kHz, 24-bit, −16 LUFS).
  - **Variations are one take per request** (seed, seed+1, ...), never the service's `batch`: `/stop` on a queued song of a batch doesn't take it off the queue (seen live), so a cancelled batch went on using the GPU. Cancel = `/stop` on the running song, then wait (≤ 60 s) until it ended.
  - **Planned tempo and key:** the plan's `bpm`/`keyscale` (else the score's `K:`) go into the take's meta (`bpmSource`/`keySource: "generator"`) and into `<cache>/analysis/generated.json` (`analysis.set_generated`), which `apply_override` applies over the detected values (a manual key still wins). The loop-length prior misreads whole songs (124 → 128, 84 → 80).
  - **Start / stop** (`controls()`, `start()`, `stop()`; `POST /api/generators/{id}/{start|stop}`: 404 no such control, 409 busy, 502 can't): Start launches `acemusic service start` detached (`ace_music_cmd`, else PATH, else `%USERPROFILE%\.local\bin`; `--models`/`--out`/`--port` from config; `ACEMUSIC_LOW_VRAM=1` unless `ace_music_low_vram` is false; `VIRTUAL_ENV` dropped; output to `<cache>/ace_music_start.log`) or wakes a `cold` service. Stop posts `/api/shutdown` (refused while one of its generations runs). The listing adds `state` (stopped, starting, warming, ready, cold, failed, stopping, foreign) and `controls`; the Generate panel's service row (`model/genform.js` `serviceControl`) shows Start/Stop and polls every 3 s while it loads or stops, and a generator with controls stays selectable while unavailable. Measured live: Stop frees ~9 GB in ~7 s, Start is ready in ~100 s. `start_ace_music.bat` (+ `ace_music_autostart` in `start.bat`) does the same from the command line.
  - **Without Gradio:** `start.bat --ace-music` (`start_ace_music_only.bat`) or `--no-gradio` / `"gradio_autostart": false`; the Composer needs no Gradio (RC Gradio is just listed unavailable). With no saved choice the Generate panel shows the first available generator (`model/genform.js` `pickGenerator`; a saved choice is kept even when unavailable), a song generator opens on Full song (`defaultMode`), and the prompt placeholder is the generator's prompt `description` (`promptPlaceholder`). The shipped `config.json` sets `ace_music_cmd` to `../ACE-Music/bin/acemusic.exe` (relative = from the repo root); a configured program that isn't there falls through to PATH and `%USERPROFILE%\.local\bin`, so the shared file doesn't break other checkouts.
  - **Next to Gradio on a 24 GB GPU** (RTX 4090, 2026-12-13, ~6.7 GB used by desktop apps): Foundation-1.2 +2.7 GB idle (peak +5 GB), Flash low-VRAM +9.4 GB (peak +12 GB); together 19.1 GB idle, 21.9 GB peak: it fits, but an 8-bar loop took 17 s instead of 10–13 s and a 30 s song 29 s instead of 15 s while the other model was loaded. Default (non-low-VRAM) Flash (~15.5 GB) doesn't fit next to Gradio.
  - **Retake ("Rewrite From Playhead", mode `retake`, capability `retake`):** only for clips with `meta.aceMusicSession` (a Flash take) and the playhead inside the clip, ≥ 1 s from both ends of the song (`model/regionai.js` `retakePlan`; the item is greyed out with the reason per clip, `refreshRegionClipMenu`). `keep_seconds` = the file position under the playhead (`sourcePositionAt`). The backend checks the session (404 → 422 "no longer has this song", still running → 422), posts `/api/sessions/{id}/retake {seconds, seed}` and follows the new song like any other; meta gets `retakeOf` and `keptSeconds` (the real cut from the `fork` event, rounded down to 80 ms). The new take (whole song, same length) goes on a new track `<track> (rewrite)` at the clip's start/offset/duration and the clip is muted (one undo step). Live: a 20 s song rewritten from 8 s in 5.7 s, the first 7.9 s within 0.025 of the original.
  - **Score as ABC and MIDI:** with *Score first* (`abc: true`, default) the take keeps the model's score as `<stem>.abc` and `<stem>.mid` next to the WAV (`meta.score`, `meta.midi`, item `midi`), so the MIDI viewer, Download .mid and the library's `midi` field work as for RC Gradio loops; trash/restore move the `.abc` with the take. `services/abc.py` parses the ABC subset models write (voices, keys and modes, accidentals per bar, lengths, `Z` bar rests, ties, `>`/`<`, tuplets, `[CEG]`, inline `[M:]`/`[K:]`, `M:` lines inside a voice; decorations, grace notes, annotations, lyrics skipped) and writes one track per voice with notes plus a "Chords" track from the chord symbols, each held until the next. The score is the whole song's plan and often longer than the audio (a 20 s song had a 90-bar score), so the MIDI is written at the plan's tempo (the score's `Q:` can differ: 112 vs 110) and cut at the take's length. A retake sends only `abc` events (no `abc_final`): the last one is used. Conversion errors are logged and never fail the take. Fixtures: `tests/fixtures/flash_score*.abc`, `test/fixtures/flash-score-waltz.mid` (read by the frontend parser).
  - **Cover ("Cover in Another Style...", mode/capability `cover`):** for clips with `meta.score` or `meta.aceMusicSession` (`model/regionai.js` `coverPlan`, greyed out otherwise); asks for the new style. The backend reads `<stem>.abc` next to `source_clip` (422 without one; ≤ 48 kB), sends `POST /api/sessions {caption, score, duration (the clip file's length, 10..600 s), lyrics}` (the original's lyrics from its session when ACE Music still has it), and drops the project's bpm/key/metre: the score's own tempo, key and form lead. meta `coverOf`. Placed on `<track> (cover)` at the clip's start (offset 0, whole file), the clip muted. Live: same melody, tempo kept, 7.7 s for an 18 s song (no score to write). Covers of other clips would need SheetSage2 (CC BY-NC, not wired in).
  - **Listening while it writes:** Flash streams audio once the score is written (a 30 s song: audio only at ~17 s of 17 s, so little gain; 90 s: first audio at 19.6 s, done at 39.8 s; 150 s: 25.7 s of 62 s). The generator keeps the job's takes (`_live`: `{job_id, running, takes: [{session, take, end, done}], count, sample_rate, channels}`) while it runs and `LIVE_KEEP` (120 s) after; `GET /api/generators/{id}/live` lists them (`describe()` adds `live: true`), `GET .../live/pcm?start&end[&session]` proxies ACE Music's `/pcm` (float32 stereo interleaved 48 kHz, ≤ 32 s, cut to what exists; the browser can't call ACE Music itself: CORS). The Generate panel's **Listen** button (only for the active job of a generator with `live`) runs `features/generate/live-listen.js`: polls every 400 ms, fetches 8 s chunks (at once while behind) take by take (`model/livepcm.js` `nextFetch`/`allFetched`), schedules them back to back on the shared AudioContext through the preview slot (a preview, Audition or timeline Play stops it; Cancel too), and stops by itself after the last take has played.
  - **Attribution (licence rule, keep it):** a generator may declare `attribution = {text, url, prefix}`; `describe()` lists it (https only) and the Generate panel (`#gen-credits`, `model/genform.js` `attributionsFor`) shows "Songs by ACE Music" linked to https://acemusic.ai while ACE Music is available or selected; the Help dialog's Credits and the README carry the same link. The licence wants it visible, legible and clickable on the screen where music is made: don't hide it behind hover, a collapsed section or a tooltip.
- **Timeline AI actions:**
  - **Menus:** the clip menu's AI ▸ submenu has Regenerate Region, Extend Clip, Rewrite From Playhead, Cover in Another Style, Add Part Over Region and Extract Instrument; the empty-timeline menu has Add Part and Full Song Draft.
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
    - Output: `Stems/<clip path slug>-<8-hex sha1 of the clip path>/<preset>/<stem>.wav` (float, source length); the hash keeps sources with colliding slugs apart.
    - The composer adds one track per stem below the source (`<clip> – <stem>`, same start/offset/duration/loopCount, `meta.stemOf`) and mutes the source, as one commit.
    - `vocals-roformer` (BS-RoFormer) runs the **audio-separator CLI** as a subprocess (output to a temp log file, never an undrained pipe; errors quote its last 800 chars; killed after `CLI_TIMEOUT`, 30 min) (`audio_separator_cmd`, or `audio-separator` on PATH). It can't live in our venv: every Roformer-capable release needs scipy>=1.13 (we cap scipy<1.12), and onnx needs protobuf>=3.20 (descript-audiotools pins <3.20). Install it isolated with `uv tool install "audio-separator[gpu]"`.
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
- **Gradio 6.x / Send to Composer** — JavaScript callbacks use `js=` (not `_js=`). Our "Send to Composer" button in `gradio.py` is a JS-only click event (`fn=None`) that POSTs to `/api/clips/notify`; keep it when resolving upstream merges.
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
cd composer && npm run lint               # eslint (src, tests, e2e); Python: uvx ruff@0.17.7 check (config in pyproject.toml)
cd composer && npm run gate               # RELEASE GATE: ruff, pytest (not perf), eslint, Vitest, build, Playwright; stops at the first failure
```

**CI:** `.github/workflows/ci.yml` runs on every push to `main`, on pull requests and nightly (03:17 UTC): frontend job (lint, Vitest, build, Playwright on Ubuntu) and backend job (ruff + pytest on Ubuntu and Windows). The backend job installs with `uv sync --frozen --no-install-package torch --no-install-package torchaudio --no-install-package torchvision` and without the `audio-ml` extra, so backend tests must pass without torch and fall back to librosa (check `stretch.default_engine()` rather than assuming Signalsmith). The full test run for a release is `npm run gate` on the release commit, plus a green CI run for it (`gh run list -R miikkij/Musica1 --branch main`; without `-R`, gh may read the `upstream` remote's repo and list nothing).

First-time e2e setup: `cd composer && npx playwright install chromium`. The "autosave resumes after a failed restore" e2e test injects the failure (a throwing select setter), because no stored document makes the sanitising loader throw. `E2E_PORT=4183 npm run e2e` runs a second checkout's suite alongside (default port 4173). In dev builds the app exposes a read-only `window.__musica = { getState, getHistory, getTransport }` hook for tests and the console. Stop any `npx vite` you started from `composer/` before `npm ci` on Windows, because a running Vite locks the rolldown binary (EPERM).

### Python dependencies (uv)

`pyproject.toml` `[project]` is the source of truth and `uv.lock` pins it (Python 3.10 only; torch/torchaudio/torchvision come from the PyTorch cu121 index on Windows/Linux). Add a package with `uv add <pkg>`; heavy ML extras go in the optional group `audio-ml`, are imported lazily, and features either fall back (analysis, stretch: librosa) or return 501 when they are missing (contract 5). External generators (ACE-Step) are separate services and add no dependencies. `uv sync` removes anything not in the lock; use `uv sync --inexact` to keep manual extras like torchao.

- **Version caps that matter (verified live, Oct 2026):** `transformers>=5.10,<5.19` — 5.19+ calls `torch.accelerator` (torch>=2.6) and breaks the T5 conditioner on our torch 2.5.1, which only shows up when a model loads (pytest doesn't load one). `scipy>=1.10,<1.12` and `sentencepiece>=0.2.1` replaced upstream's 1.8.1 / 0.1.99 pins (seeded generation is bit-identical). Still pinned by upstream and accepted: protobuf 3.19 (descript-audiotools), pytorch-lightning 2.1 (training only), setuptools<81 (librosa 0.9 uses pkg_resources). After any dependency change, load a model in `run_gradio.py` and generate once before merging.
- **`audio-ml` extra:** `beat-this`, `python-stretch` and `demucs` (`uv sync --extra audio-ml`). `pyloudnorm` is a base dependency. Before installing anything into the shared venv, dry-run with a constraints file pinning `torch==2.5.1+cu121`, `torchaudio==2.5.1+cu121`, `numpy==1.24.4`, `scipy==1.11.4`, `librosa==0.9.2` and `protobuf==3.19.6`, e.g. `uv pip install --dry-run -c constraints.txt <pkg>`.
- **Config overrides:** `MUSICA1_GENERATIONS_DIR`, `MUSICA1_PROJECTS_DIR`, `MUSICA1_GRADIO_URL`, `MUSICA1_GRADIO_AUTH` (`user:pass`), `MUSICA1_CACHE_DIR`, `MUSICA1_AUDIO_ML_DEVICE` (`auto|cuda|cpu`), `MUSICA1_AUTO_ANALYZE` (`0` turns background analysis off), `MUSICA1_AUDIO_SEPARATOR_CMD`, `MUSICA1_ACE_STEP_URL`, `MUSICA1_ACE_STEP_API_KEY` and `MUSICA1_TRUST_CKPT` (`1` trusts every `.ckpt`; by default a `.ckpt` loads only from `models/<owner>-<repo>/` of a repo listed in `config.json` `hffs`, anything else is refused, because a `.ckpt` is a pickle and `weights_only=True` is bypassable on torch 2.5.1, CVE-2025-32434; `.safetensors` always load). A broken `config.json` stops the server with a `ConfigError` naming the line and column; an unknown `audio_ml_device` falls back to `auto` with a warning. The same settings exist in `config.json` as `cache_directory`, `audio_ml_device`, `auto_analyze`, `audio_separator_cmd` and `separator_models_directory`.

## Git Remotes

- **origin** → `miikkij/Musica1` (this repo, push here)
- **upstream** → `RoyalCities/RC-stable-audio-tools` (original, pull updates from here)

```bash
git pull upstream main   # sync with upstream
git push origin main     # push to our repo
```

## Plan and progress (AIMEAT)

The improvement plan and its status live on the AIMEAT node (aimeat.io), in the **public** organism **Musica1** (`015fdd7b-8aea-48df-98ae-8f1eeeb21bc0`), workspace **Development** (`ws-mxkn2gjra3v`):
- `docs` → "Project analysis 2026-12-12": the full review (findings with file:line, reasoning, order of work).
- `docs` → "Project analysis 2026-12-12 (round 2)" and "ACE Music V1 Flash review (2026-12-12)": the **current** plan's reasoning (round 1 is done and kept as history).
- `plan` records: the work list, one record per item (`id` like `r2-csrf`; `round` 2 = current, records without `round` are round 1; `phase`, `area`, `status` todo/doing/done/deferred/wontfix, `priority`, `effort` S/M/L, `problem`, `fix`, `evidence`, `commits`).

Before starting improvement work, read the plan there (AIMEAT MCP: `aimeat_workspace_read` / `aimeat_organism_search`). When you finish an item, set its record to `done` with the commit hashes and publish it. The organism is public, so write nothing private there (no secrets, no personal data).

## Current State (October 2026)

### Completed
- **Backend:** clips (recursive library, Send to Composer), SSE events, jobs, generators (RC Gradio, ACE-Step), analysis, stretch/transpose, stems, peaks, project save/load, export with loudness target; path safety and Host checks
- **Timeline:** canvas engine with multi-clip tracks, drag from the library (new track below), move between tracks, loop-extend by the right edge, snap grid, short clip labels (full name in the tooltip), minimap, vertical/horizontal scroll and zoom, waveform bitmaps, missing-clip placeholders, BPM/key badges
- **Editing:** undo/redo for every document edit, left-edge trim (also on loops), split (S / Split Here), clip fades with handles, multi-clip selection (click, Shift/Ctrl-click, rubber band, Ctrl+A), group moves, copy/cut/paste, duplicate/delete, Loop x2/x4/Loop to Fill, per-clip mute, track rename/reorder/delete, volume automation lanes, snap grid (bar to 1/16, Alt to bypass)
- **Mixer and transport:** volume (dB readout), pan knob, mute/solo, master (all live), track colours and heights, per-track and master meters with clip light and ≈ LUFS, position readout, loop region, metronome with count-in, time signature, auto-stop
- **View and chrome:** bars/beats or time ruler, section markers with section actions, zoom to fit, follow playhead, command palette, context-menu submenus with shortcut hints, project name with dirty state, MIDI viewer, empty-project card, keyboard/focus/contrast pass outside the sidebar
- **Generation:** Generate panel (generator/mode selectors, schema form, jobs with progress/cancel, history, variations with Audition, match tempo for unsupported BPMs, sampler Options dialog, prompt guide, random prompt, autocomplete), timeline AI actions (Regenerate Region, Extend Clip, Add Part, Extract Instrument, Full Song Draft)
- **Audio tools:** Analyze, Match Project Tempo, Transpose, Split to Stems
- **Project:** format v2 with migration (markers, track heights), autosave to localStorage, New/Save/Load, export dialog (WAV/MP3, LUFS target, whole song / loop / section, file name)
- **Tests:** pytest (backend), Vitest (src/model), Playwright (mocked API)
- History of each phase: `CHANGELOG.md` ("Musica1" section)

### Keyboard and mouse (the Help dialog, `H`, shows the same)
| Input | Action |
|---|---|
| `Space` | Play / stop |
| `Home` | Seek to the start |
| `1` / `2` / `3` | Cursor / Move / Select mode |
| `Ctrl+Z`, `Ctrl+Shift+Z` / `Ctrl+Y` | Undo, redo |
| Click, `Shift`/`Ctrl`+click | Select a clip, add/remove it from the selection |
| Drag on empty timeline (Move mode) | Rubber-band select |
| `Ctrl+A` | Select all clips |
| `Delete` / `Backspace` | Delete the selected automation point, else the selected clips |
| `D` | Duplicate the selected clips (right after the group) |
| `S` | Split the selected clips at the playhead |
| `Ctrl+C` / `Ctrl+X` / `Ctrl+V` | Copy / cut / paste clips at the playhead |
| `Alt`+drag | No snapping while moving, trimming or looping |
| `L` | Loop on/off |
| `M` | Metronome on/off |
| `+` / `=`, `-` | Zoom in / out |
| `F` | Zoom to fit the arrangement |
| `Escape` | Clear the clip and automation selection, close menus and dialogs (in a submenu: back one level) |
| `Ctrl+S` | Save project (asks for a name only while Untitled) |
| `Ctrl+K` | Command palette |
| `Ctrl+Enter` | Generate (also while typing the prompt) |
| Double-click / `Shift+Enter` on a library or result row | Insert the clip at the playhead (selected track, else a new one) |
| `F` / `K` / `Delete` on a focused library row | Star the take / correct its key / delete it (to the trash, Undo in the toast); the list is one Tab stop, ↑/↓/Home/End move inside |
| Drop audio files from the computer | Import them (Imported/) and place them where dropped |
| `Ctrl+B` | Show / hide the sidebar |
| `H` | Help |
| Right-click ruler / marker | Add Marker / rename, colour, select section clips, duplicate or loop section, delete; drag a marker to move it (snapped), double-click to rename |
| Track header | M / S / Auto buttons, pan knob (drag up/down, double-click centres), volume bar (dB, double-click 0 dB), colour strip (palette), bottom edge (drag: height, double-click: reset) |
| Wheel / `Shift`+wheel / `Ctrl`+wheel | Scroll tracks / scroll the timeline / zoom |
| Right-click | Clip menu (Split Here, ...; acts on the selection), track-header menu, or timeline menu (AI actions) |
| Move mode: left edge / right edge / top corners | Trim the start / loop or shorten / fade in or out (double-click a handle removes the fade) |

### Known Limitations
- Select mode only sets the loop region (multi-clip selection is Move mode's rubber band, or Shift/Ctrl-click)
- The clip clipboard lives in the page: it doesn't survive a reload and can't paste into another browser tab
- A split is transparent (its halves meet at a seamless seam); a left-edge trim still adds the 5 ms de-click ramp at the new edge. Export positions each clip by rounding its own start and length to samples, so a split at a time that isn't on the 44.1 kHz export sample grid can repeat or skip one sample at the seam
- Fade lengths are free (not snapped). Fades are in timeline seconds: stretching a clip (Match tempo) keeps them as they were
- Undo doesn't cover key/scale, song length or generation options (deliberately not document edits)
- Edits to clips while playing reschedule from the current position, which can cause a tiny audible seam at the edit
- Count-in plays only at play start, not on loop wraps. The metronome isn't rendered into exports
- Waveform peaks come from the backend. Only when that fails are they computed on the main thread (about 4 ms per 15 s clip). The browser keeps server peaks per filename for the session, so a file overwritten in place keeps its old waveform until reload
- Key detection is a chroma/profile estimate: it often names the relative major/minor or the dorian neighbour, and has no notion of modulation. BPM for non-loop audio relies on the beat tracker alone
- Stems: the BS-RoFormer preset (audio-separator CLI) is only tested with a fake CLI. The Demucs presets were verified on real clips, but separation quality was not measured
- Background analysis covers every listed clip once (about 1 s CPU each); a very large library takes a while to fill in
- Every export measures loudness and true peak (about 2 s per 3-minute mix)
- The minimap only scrolls horizontally when clicked or dragged; vertical scrolling is via wheel or scrollbar
- Foundation-1 only generates at 100/110/120/128/130/140/150 BPM. For other project tempos the panel's "match tempo" option stretches the takes (no longer bit-exact with the model's output; the MIDI stays at the generated tempo, `meta.sourceMidi`). One-shots ignore the tempo
- RC Gradio Variations default to 4 takes (`count`, 2..8)
- Cancelling a generation can't abort a Gradio take that already started or an ACE-Step task: the job holds the GPU until the backend finished (at most 5 min), then ends as cancelled
- RC Gradio progress during sampling is an estimate (upstream reports no step progress). The queue position is exact
- ACE-Step turbo + base + Gradio don't all fit fully resident on one 24 GB GPU when other apps also use VRAM: `start_ace_step.bat` defaults to `ACESTEP_OFFLOAD_TO_CPU=true`; `ACE_STEP_NO_BASE=1` skips the base model (no Add Part / Extract)
- ACE-Step lego/extract output quality, and how well repaint/extend seams fit musically, have only been checked by ear. Regenerated regions are placed on their own track with 10 ms edges; to crossfade one into the original, move it onto the original's track so the two overlap
- Generation meta (prompt, seed, match-tempo source) is attached to library drags only for clips generated in this browser (`localStorage.composer_gen_history`). The MIDI path comes from the backend, so everyone gets it
- "Again (same seed)" needs a known seed: RC Gradio loops/one-shots generated with seed -1 don't report the seed Gradio picked, so only "New seed" is offered for them (variations pick and report their seeds)
- Projects and autosaves saved before the key became optional usually store `keyNote: "C"`, so they keep C minor (and its tints) until the key is set to "–"
- Export approximates the browser's mixed mono/stereo up-mix by clip spans; the browser decides per 128-frame render quantum, so the first/last milliseconds of an overlap can differ slightly
- Meters read the analysers at 30 fps from a 2048-sample window; very short peaks between reads can be missed. The loudness readout is an ungated BS.1770-style short-term value through BiquadFilter K-weighting (approximate); export reports the real integrated LUFS
- Track volume is a 0..1 gain, so the header's dB readout tops out at 0 dB (no +6 dB headroom on the fader)
- Duplicate Section copies only clips that start inside the section; a clip that starts earlier and runs into it is neither copied nor shifted
- The MIDI viewer shows the basic-pitch MIDI as written (always 120 BPM, 4/4 in the file); the grid uses the clip's tempo. "Show MIDI" is in the timeline clip menu only (library rows have no menu entry)
- The leave-page prompt appears whenever the project is dirty, even though the autosave would restore the work
- ACE Music Flash: songs, variations, retake, score-to-MIDI and listening while it writes are wired in (covers only of Flash songs: other clips would need SheetSage2); listening only helps for longer songs (Flash writes the score first, then the audio comes fast); the MIDI follows the model's score, which it doesn't always play exactly; a song stopped in ACE Music's own page ends the Musica1 job as an error. Next to the Gradio model both fit on a 24 GB GPU (low-VRAM mode), but each generates more slowly while the other is loaded; nothing unloads either one automatically (Stop in the Generate panel does)
- Stable Audio 3 isn't wired in (gated weights; see `docs/superpowers/specs/2026-10-09-sa3-feasibility.md`)

## Coding Conventions

- **Frontend**: Vanilla JS, no framework. ES modules. Vite for bundling.
- **Backend**: FastAPI with Pydantic models. Routes import config from `config.py`.
- **CSS**: CSS custom properties for theming. Dark theme only.
- **Commits**: Conventional commits (feat/fix/refactor). Co-authored with Claude.
- **No alerts**: Use `toast()`, `dialogInfo()`, `dialogPrompt()`, `dialogSelect()`, or `showDialog()` from `toast.js` instead of `alert()`/`prompt()`/`confirm()`.
- **Frontend logic**: put pure logic in `src/model/*` with a Vitest test. Keep DOM and Web Audio out of it. Never put server- or file-provided text into `innerHTML` unescaped.
- **Line endings**: frontend files are LF. Don't let editors or scripts convert them to CRLF, because it turns every diff into a whole-file rewrite.
