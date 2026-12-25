# Changelog

# Musica1

Changes in this fork, on top of the upstream releases listed further down.

## [Unreleased]

### Added
- Edit Part of Song (AI ▸, ACE Music Flash songs, needs ACE Music 0.4.1): write the drawn region again (with new lyrics, another style or another length), cut it out, or insert new music at the playhead. The rest of the song keeps its audio; the result goes on its own track with the original muted.
- Cover in Another Style works on any clip when ACE Music has SheetSage2 set up (ACE Music 0.1.2): the clip is transcribed to a score first (cached per file), then covered. SheetSage2's weights are CC BY-NC 4.0 (non-commercial); README "Covers of any clip" has the setup.
- Song prompt guide for ACE Music: **?** in the Generate panel shows tips and a searchable library of 20 example prompts (Use fills the form; an empty project takes the tempo, key and metre), the dice picks one of them, and `docs/ace-music-prompting.md` has the rules, our measurements and a catalogue of 20 sources.
- `tools/songs.py`: lists, checks and makes songs from prompt files, with MP3s, seeds and measurements per take. Claude Code skills `make-songs` and `explore-song-prompts`.
- `GET /api/generators` lists a generator's `features` (ACE Music: `coverAny`, `editPart`); `GET /api/generators/{id}/song/{session}` gives the words of a song it made.
- A cover through the API can have its own length (`params.duration`, 10..600 s; default: the original's length). Live: an acid house cover of a 2-minute techno song came out 5:30 long.
- `composer/scripts/screenshots.mjs` makes the README screenshots again from the running app (a demo project in a throwaway browser profile).

### Fixed
- Dialogs fit a narrow window, the AI dialogs use the dark theme's fields, and a slow SheetSage2 check on a busy computer no longer takes "Cover in Another Style" off the menu.
- The Lyrics box in the Generate panel is dark like the rest of the form.
- Rewrite From Playhead works with ACE Music 0.3: a retake always sends a seed (a random one is drawn up front), because 0.3 refuses a retake without one (HTTP 400 `'seed'`).

### Changed
- Checked against ACE Music 0.3.2, 0.3.3 and 0.4.1 (song, variations, retake, both covers, live listening, cancel, start/stop, live on an RTX 4090). The requests are the ones 0.1.2 documents too.
- README: new screenshots (recording, take lanes, track effects, MIDI piano roll, ACE Music in the Generate panel), Highlights and requirements brought up to date with 0.3.0 and ACE Music; the feature overview in `docs/known-limitations.md` too.

## [0.3.0] - 2026-12-13 — the Composer grows up: generators, ACE Music, take lanes, MIDI, recording

### Project review and improvement plan (December 2026)
The plan and the status of each item live in the public AIMEAT organism "Musica1", workspace "Development" (see CLAUDE.md).
#### Added
- Recording: ● Rec (Alt+R) records the microphone while playing, latency-compensated, onto the selected track or into a take lane.
- MIDI tracks: a clip's MIDI becomes a playable MIDI clip (six built-in instruments, rendered by the backend, identical in export) with a piano-roll editor and .mid download.
- Sections from markers: a marker can carry a prompt; Generate Section Takes (or every section from the palette) makes takes of that section with it.
- Keyboard-only timeline: Tab to it; arrows select clips, Alt+arrows move them, Shift/Ctrl+Shift+arrows trim, I/O fades, Enter seeks; a live region announces the selection.
- Track effects: 3-band EQ and a reverb send per track (track menu), identical in playback and export (Web Audio biquad coefficients; one impulse response file for both).
- Generate Takes into Loop Region: N variations sized for the region arrive as take lanes, the first one comped in.
- Take lanes and comping: takes stack under a track (never played); a take comps onto the track over the loop region (double-click or the take menu) with 20 ms crossfades.
- Reference tracks (track menu) with A/B listening (`R`), level-matched to the mix's measured loudness; never exported or rendered.
- Bounce Track / Bounce Clips / Bounce Loop Region: render into one new clip (`Bounced/`, 32-bit float, not limited) on a new track, originals muted.
- Clip gain (dB per clip, in playback and export) and Match Loudness for the selected clips (clip menu ▸ Gain, palette).
- Import your own audio: drop WAV/FLAC/OGG/AIFF/MP3 files on the timeline or use "Import audio files..." (stored as `Imported/<name>.wav`).
- Insert a library or Generate result clip at the playhead with a double-click or Shift+Enter (no drag needed).
- Analyze, Match Project Tempo and Transpose work on the whole selection in one undo step; "Match all clips to the project tempo".
- Export: "One file per track (stems)".
- Command palette entries for the Tempo & Key tools, stems and the AI actions; Ctrl+Enter generates.
- Project list with dates (newest first), "Delete a saved project...", and "Save first" in the unsaved-changes dialog.
- Crossfades: overlapping clips on the same track crossfade automatically (equal-power, over the overlap) in playback and export; the waveform shows the crossfade curve in blue.
- Library: star takes (☆ or F) with a ★ Favorites filter; delete takes (✕ or Delete) into a recoverable `.trash` with Undo, with a warning when saved projects or the timeline use the file.
- CI (GitHub Actions: lint, Vitest, build, Playwright, ruff, pytest on Ubuntu and Windows, nightly), `npm run gate`, ruff and eslint, `.gitattributes` / `.editorconfig`.
- ACE Music V1 Flash generator (optional, a separate local service): full songs and song variations at the project tempo, key and time signature; also used by Full Song Draft. Its takes carry the tempo and key the model planned (library badges "from the generator"). The Generate panel shows the "ACE Music" link its weights licence requires, and the Help dialog has a Credits section. Generator health checks run in parallel.
- Start and stop ACE Music from the Generate panel (Start launches it in low-VRAM mode, Stop frees its GPU memory), `start_ace_music.bat` and `ace_music_autostart` for `start.bat`. Measured next to the Gradio model on a 24 GB GPU: both fit, each runs slower while the other is loaded.
- Cover in Another Style (AI ▸, for ACE Music Flash songs): a new song that follows the take's score (melody, chords, form, lyrics) in another style.
- Listen while ACE Music writes: the Generate panel plays the song as it streams in (through the Composer, take by take for Variations).
- ACE Music Flash takes keep the model's score as `.abc` and `.mid` next to the WAV (one track per voice plus chords, at the planned tempo, cut to the song), so Show MIDI and Download .mid work for them; no external tool needed.
- Rewrite From Playhead (AI ▸, for ACE Music Flash songs): keeps the song up to the playhead and writes the rest again as a new take on its own track, the original muted.
- ACE Music without Gradio: `start_ace_music_only.bat` / `start.bat --ace-music` (Composer + ACE Music), `start.bat --no-gradio` and `"gradio_autostart": false`. Without a saved choice the Generate panel opens on the first available generator, a song generator on Full song, and the prompt box shows the generator's own example. `config.json` names `../ACE-Music/bin/acemusic.exe` (a missing path falls through to PATH).
- Version identity: `/api/health` reports the version and build, Help shows them, and a page from another version than the server warns (reload).
- Logging and diagnostics: the Composer logs to `.musica1_cache/logs/composer.log` (rotating) with a startup summary (version, paths, packages, generators); page errors are logged there and shown; Help > Copy diagnostics copies a report for bug reports (`GET /api/diagnostics`).
- Tests and CI: an integration suite runs the built page against the real backend (`npm run e2e:integration`, in the gate and CI); the mocked e2e responses are checked against the real API's keys; a nightly job runs the ML stack (CPU torch, slow and perf tests, a T5 load through the conditioner), a non-blocking dependency audit with the accepted advisories named in `tools/audit-accepted.json`, and Dependabot for Actions and npm; a weekly job opens an issue when upstream moves (`tools/upstream_deps.py` diffs its dependencies).
- `start.sh` for Linux/macOS mirrors `start.bat` (Gradio + Composer, `--no-gradio`, `--ace-music`, logs, Ctrl+C stops both); setup needs only uv (it brings Python 3.10, `.python-version`); `start.bat` needs npm only when the frontend must be rebuilt.
- Docs: CLAUDE.md split into a short root file plus `composer/src/CLAUDE.md`, `composer/server/CLAUDE.md`, `docs/contracts.md`, `docs/dependencies.md` and `docs/known-limitations.md`; README covers the December features.
#### Fixed
- Undo/redo no longer silences clips while their audio decodes again: the timeline's audio stays in the cache (previews can't push it out) and undo reuses it. A clip shown as missing plays again once its file is back (a restored take, a re-import), without a reload.
- Muted clips' waveforms are dimmed with the clip. Waveforms are drawn from tiles per file and zoom, so trimming draws nothing new and split halves and copies share them; seams and crossfades are worked out once per change instead of every scheduler tick and redraw.
- Library: a live refresh keeps the rows that didn't change and the focused row; the list is one Tab stop (arrows, Home, End inside; K corrects the focused row's key). The prompt autocomplete is an ARIA combobox (Tab no longer accepts a suggestion) and the Prompt Guide is built from the same tag list.
- Exports and AI-action sources read only the part of each 44.1 kHz file they need and apply gain in blocks: a 5 s range of a 10 min file uses ~8 MB instead of ~210 MB (sample-identical output).
- Cleanup from the command palette: "Empty the trash..." and "Clean up unused stretched clips and stems..." (moves the ones no saved project and not the open one uses to the trash). The cache is swept at startup (older than 180 days, over 512 MB); `trash_keep_days` can empty old trash entries at startup.
- Per-track export (stems) is no longer limited track by track, so the stems add up to the mix; WAV export offers 16-bit, 24-bit (now the default) or 32-bit float. Concurrent imports of the same name no longer overwrite each other, and Windows device names (CON, NUL...) are not used as file names.
- Deleting a take that is playing or being analysed answers "in use, try again" instead of leaving a copy in the trash; its MIDI moves back. A deleted take's star, manual key and generator tempo/key go to the trash with it and come back with Undo, and a new file with the same name no longer inherits them. Stretched clips and stems remember the source they were made from.
- `start_ace_step.bat` failed on an absolute `ace_step_dir`.
- A project load superseded by New or another load no longer overwrites the newer document; library drops, tempo/transpose and stems refuse to write into a project that changed meanwhile.
- Drags end when the mouse button is no longer held or the window loses focus; commits, undo and async results end a drag first instead of capturing its half-dragged state.
- Delete removed the wrong automation point after another point was deleted.
- Full Song Draft no longer loses typed lyrics when the style prompt is empty; Generate can't be double-submitted; Match tempo/Transpose no longer show job errors twice; Save As asks before replacing another project; every API call has a timeout.
- Backend: the Gradio lock is no longer held during network calls; generator registry first-call race; derived audio is written atomically; stem folders of different clips can no longer collide; the library watcher survives a failed scan; malformed or NaN generator sources are 422s; config.json errors are readable.
- Export: renders only the requested range, mixes track by track into one buffer, refuses renders over 1 hour (422), automation is sample-accurate past 6:20, true peak is measured in blocks.
#### Changed
- Dependencies: PyTorch 2.8 with CUDA 12.8 (RTX 50-series cards work; NVIDIA driver 570+), Python 3.11 (3.10 is end of life), transformers no longer capped. A fixed-seed take is practically unchanged (correlation 0.9998 with the torch 2.5.1 take). basic-pitch runs its ONNX model on Python 3.11 (no TensorFlow). `.ckpt` models load with `weights_only=True` first (safe since torch 2.6); only checkpoints that need more than tensors still require a trusted folder or `MUSICA1_TRUST_CKPT=1`.
- Training-only packages (pytorch_lightning, aeiou, auraloss, ema-pytorch, prefigure, pedalboard, s3fs, webdataset) are the `train` extra; the base install is about 40 packages smaller. macOS support means Apple Silicon (PyTorch has no Intel-Mac builds).
- Playback reschedules at most every 120 ms during a drag (was every mouse move); the mixer only updates changed values; off-screen clips aren't drawn; track layout is O(1) per lookup; autosave and the minimap are idle when nothing changes.
- `.ckpt` models (pickles that can run code) load only from the folders the built-in downloader makes for the repos in `config.json` `hffs`, or with `MUSICA1_TRUST_CKPT=1`. (`torch.load(weights_only=True)` is no safeguard on the locked torch 2.5.1: CVE-2025-32434.)
#### Removed
- The unused `/api/bpm` and `/api/loop` routes; CORS for `localhost:3000`.

### Dependencies and docs
#### Changed
- Security upgrades: pip-audit on the lock went from 24 vulnerable packages to 4 (fastapi 0.143 / starlette 1.7, gradio 6.30, transformers 5.18, scipy 1.11, sentencepiece 0.2, aiohttp, pillow, tornado, urllib3, …). Verified with a live Foundation-1.2 generation through the Composer.
- `transformers` is capped below 5.19, which needs torch 2.6.
- README rewritten around the Composer, with screenshots, requirements, a configuration reference, troubleshooting and a development section.
- `composer/package.json`: private package metadata (name, version, license).

### Composer core (Session 2)
#### Added
- Project format v2: Save/Load and autosave store the whole timeline (tracks, clips, automation, mixer, loop region, time signature); v1 files and autosaves migrate; unknown keys are preserved.
- Clips whose audio is missing stay as red placeholders, are skipped by playback and saved unchanged (listed once in a toast).
- Undo/redo for every document edit (Ctrl+Z, Ctrl+Shift+Z / Ctrl+Y, toolbar buttons with the action name), up to 200 steps.
- Live mixer: track volume, pan, mute/solo and master apply during playback; track delete, rename and reorder.
- Transport: loop region (Select mode, ruler edges, `L`), auto-stop at the end, metronome (`M`) with count-in, time signature selector, latency-compensated playhead.
- Vertical track scrolling, Loop to Fill dialog, LRU audio cache, cached waveform bitmaps, playhead on its own canvas layer.
- Vitest unit tests for `src/model/*` and a Playwright e2e suite with a mocked API.
#### Changed
- Playback and export use the same gain law (master × volume × automation, equal-power pan).
- Removed dead `timeline.js`/`transport.js` and the `tone`/`waveform-playlist` dependencies; Vite 8.3.

### Audio intelligence (Session 3)
#### Added
- Shared background job runner (`/api/jobs`): progress over SSE, cancel, GPU jobs serialised. The composer has a jobs panel.
- Clip analysis: BPM (beat_this + loop-length prior), beats/downbeats, key, LUFS; cached; new clips are analysed in the background. `POST /api/analyze`; clip lists carry `meta`.
- BPM and key badges in the library and on the timeline, amber when they clash with the project.
- Signalsmith Stretch for time-stretch and transpose (`/api/stretch` gains `semitones` and `engine`). Composer: Match Project Tempo, Transpose....
- Stem separation with Demucs (vocals / 4 / 6 stems) as jobs (`/api/stems`). Composer: Split to Stems... adds aligned stem tracks.
- Server-side waveform peaks (`GET /api/clips/{path}/peaks`).
- Export loudness target (−14 / −16 / −9 LUFS) with a −1 dBTP true-peak limiter; measured LUFS is shown after export.
- `audio-ml` optional dependency group: beat-this, python-stretch, demucs.

#### Changed
- `/api/bpm` uses the analysis (cached). `/api/loop` keeps the source sample format.


### Generation hub (Session 4)
#### Added
- Generator registry (`GET /api/generators`: capabilities, availability with the reason, parameter schema). `POST /api/generate` starts a background job (202 `{job_id}`); progress, ETA/queue position and cancel go through the jobs panel and SSE.
- RC Gradio generator: Loop, One-shot (note/octave), Variations ×N (consecutive seeds, default 4), MIDI, style transfer from a timeline clip.
- Generate panel: generator and mode selectors, a form built from the generator's schema, progress bar, Cancel, recent generations (re-attached after a reload); variations as a group in the library with Audition.
- ACE-Step 1.5 generator (separate service, `start_ace_step.bat`, `ace_step_url` default port 8011): full songs with lyrics, repaint, extend, lego (add part) and extract.
- Timeline AI actions: Regenerate Region, Extend Clip, Add Part Over Region, Extract Instrument, Full Song Draft; one undo step each, greyed out with the reason when no generator can do them.
- `POST /api/export` `start`/`end` range.
- Foundation-1.2 Samples/Keybeds documented (same repo as Foundation-1); Stable Audio 3 feasibility study.

### Review hardening (Session 5)
#### Security
- Generation options from projects/autosaves are validated and never reach `innerHTML` (stored XSS via `sampler_type` etc.).
- `TrustedHostMiddleware`: only `127.0.0.1` / `localhost` (DNS rebinding).
#### Fixed
- Stem separation: the audio-separator CLI no longer deadlocks on a full output pipe (log file, tail in errors, 30 min timeout).
- Stretch cache names include the source tempo and padding mode, so a different source tempo re-renders; tempo ratio limited to 0.25–4.
- AI results that finish after New/Load (or whose track was deleted) are not placed into the wrong project; a generator that stopped during a dialog gives a message instead of a crash.
- Export: mixes over 0 dBFS are limited to −1 dBTP instead of hard-clipped; `normalize` is a real bool; an empty range is 422; mono clips keep the mono pan law unless a stereo clip plays at the same time; muted clips are skipped.
- Jobs: a job lost in a backend restart ends as "Interrupted"; the event stream reconnects after an HTTP error; GPU jobs have their own executor (no more starved CPU jobs); a cancelled generation holds the GPU until the backend finished; RC takes time out after 20 min.
- Generation: the panel no longer loses focus every 20 s; One-shots ignore the project tempo; unsupported project BPMs offer "generate at the nearest tempo and match tempo"; bad numbers are 422; seed 0 stays 0; ACE 5xx polls are retried.
- Timeline: only the left button seeks/drags; deleting the last automation point while playing resets the gain; Regenerate Region mutes only the original clip (new per-clip mute with a Mute Clip menu item).
- Project: autosave resumes after New/Load following a failed restore; New resets generation options; the project key is optional (no key = no clash tints).
- Smaller: readable 422 messages, dialog keydown listeners removed on every close, help text, Send to Composer with `:` in the name is 404, setup summary key, dead helpers removed.

### Polish (Session 6)
#### Fixed
- Toggling clip mute while playing takes effect at once.
- Match-tempo takes dragged from the library keep `derivedFrom`/`sourceBpm`/`sourceMidi`.
- A job started while the job list loads is no longer marked interrupted.
- Cancelling the audio-separator CLI kills its whole process tree and stays "cancelled".
- ACE-Step poll failures during a cancel end the job as cancelled, not as an error.
- Loading a project no longer inherits generation options from the previous one.
- Setup and `start.bat` stop with a clear message on Node.js older than 22.12.
#### Changed
- Removed the empty `gen-extra` extra; README, CLAUDE.md and CHANGELOG brought up to date.

### Composer UI
#### Added
- Musical ruler: bars, and beats when zoomed in (1, 1.2, 1.3 ...), following tempo and time signature; toggle to minutes and seconds (toolbar or ruler corner).
- Section markers on a lane at the top of the ruler: add from the ruler's right-click menu with preset names, drag (snapped), double-click to rename, recolour, delete; Select Section Clips, Duplicate Section (clips and markers after it shift right, one undo step) and Loop Section. Saved in project v2 as `markers`.
- Track headers: larger M (amber) / S (green) and Auto buttons, a pan knob (drag up/down, double-click centres, L30/C/R30), a volume bar with a dB readout, a colour palette on the colour strip, and track height resizing on the bottom edge (saved as an optional track `height`). Hit targets are at least 20 px.
- Level meters: post-fader peak meter per track, master peak with hold and a latching clip light, and an approximate short-term loudness readout (K-weighted, 3 s). Analysers are read at most 30 times a second and idle when stopped.
- Position readout (bar.beat.tick and mm:ss.mmm, click swaps), zoom to fit (`F`, toolbar Fit) and Follow playhead.
- Project name in the header (click to rename), an unsaved-changes dot derived from the undo history, "Saved 12:04", and a leave-page prompt only while dirty.
- One export dialog: format, loudness target, range (whole song, loop region or a marker section) and file name, then progress and the measured LUFS / true peak.
- Command palette (`Ctrl+K`) on a single action registry (`src/actions.js`) that also drives the keyboard shortcuts, menu hints and toolbar tooltips.
- MIDI viewer: Show MIDI... draws a clip's basic-pitch MIDI as a piano roll on its bar grid, with Download .mid (dependency-free parser in `model/midi.js`).
- Empty-project card with the first three steps, a button to the Generate prompt and the shortcuts link.
#### Changed
- Clip menu items are grouped into Loop ▸, AI ▸ and Tempo & Key ▸ submenus with right-aligned shortcut hints; the menu is keyboard-operable and submenus flip near the window edges.
- Save no longer asks for a name once the project has one (Save As... is in the palette). New and Load ask only when there are unsaved changes, with a dialog instead of a list.
- Accessibility outside the sidebar: text at least 11 px in the toolbar, transport, headers, menus and dialogs; muted text at 4.5:1; focus rings everywhere; labelled icon buttons; dialogs trap focus and restore it; reduced motion respected.
- `GET /api/clips/{path}` sends `audio/midi` for `.mid` files on every OS.
#### Fixed
- Playback dropped the fade-out (full gain, then a hard cut) when a clip's fade-in and fade-out met: gain curves no longer overlap in AudioContext time, late windows are trimmed, and the fallback follows the curve instead of stepping to its end.
- Duplicate Section now also shifts volume automation (and copies the section's points) and a loop region that starts after the section, in the same undo step.
- Command palette: Enter on an action that opens a dialog (e.g. Help) no longer closes it immediately.
- Splits are transparent: no de-click ramp where the halves meet (seamless seams, same rule in playback and export), and splitting inside a fade keeps the curve (partial fades, new optional clip fields `fadeInFrom`/`fadeInTo`/`fadeOutFrom`/`fadeOutTo`).
- The loop-region wrap gets short de-click ramps on both sides (playback).
- Separate pan/volume gestures, and a double-click reset, are separate undo steps; master slider drags too.
- Undo/redo of Set Key re-syncs the server key override and the library badge.
- At most 4 toasts are shown (errors kept longest), and the stack stays in the lower half of the window.
- `Ctrl+S` and `Ctrl+K` work while typing in a text field; `Ctrl+Z`/`Ctrl+Y` stay the field's own undo (document undo from a select); `Ctrl+B` no longer fires inside text fields.
- Unknown marker fields are preserved in projects; meters of deleted tracks are dropped.

## [0.2.0] - 2026-10-09 — upstream v1.4 sync and backend hardening
### Added
- Upstream RC-stable-audio-tools v1.4 merged: One Shot mode, Keybeds with DecentSampler/SFZ export, Layered Keybeds, Batch Generation, MIDI/spectrogram output, and per-model prompt builders.
- Composer clip library lists `generations/` recursively (`Loops/`, `One_Shots/`, `Batch_Generation/…`). Clips are identified by POSIX relative path and include `.mid` siblings.
- `GET /api/events` server-sent events (`clip_added`, `clips_changed`, ready for job events). The library refreshes live, including for clips generated directly in Gradio.
- `/api/generate` accepts the new v1.4 options (one-shot, wet/dry, MIDI, spectrogram) and returns the clip path plus its MIDI.
- Export: equal-power track pan, master volume, optional peak normalisation (`?normalize=true`), and peak/clipping info in response headers.
- Real `uv` project: `[project]` dependencies, `uv.lock`, CUDA 12.1 PyTorch index, and setup via `uv sync`.
- Config overrides: `MUSICA1_GENERATIONS_DIR`, `MUSICA1_PROJECTS_DIR`, `MUSICA1_GRADIO_URL`, `MUSICA1_GRADIO_AUTH`, plus `gradio_url`/`gradio_auth` in `config.json`.

### Fixed
- **Security:** path traversal in clips, project, BPM, stretch, loop and export (e.g. `GET /api/clips/..%5Cconfig.json`). Project names are validated, and project bodies are limited to JSON objects of 5 MB.
- Generation failures now return HTTP 502/422 with a message instead of 200 with `status:"error"`, which the UI showed as success.
- Gradio proxy maps the 25 v1.4 parameters by name/label instead of a hard-coded 17-item position list, which would have misaligned against v1.4.
- Missing `keybed_exporter/__init__.py` from upstream, which stopped the UI from importing.
- "Send to Composer" works: JSON body, works from `127.0.0.1` as well as `localhost`, and real file paths.
- Export is about 30× faster (numpy gain curves instead of 50 ms chunk concatenation). Missing clip files give a 422 listing them; MP3 without FFmpeg gives a clear 501.
- `start.bat` reinstalls/rebuilds the frontend when stale and waits for ports instead of sleeping a fixed 5 s.

# Upstream (RC Stable Audio Tools)

## [1.4] - 2026-09-08
### Added
- Improved prompt management and model-specific prompt builders.
- One Shot generation support.
- Instrument generation via DecentSampler / SFZ export.
- Layered Keybed and Batch Generation workflows.
- Multiple Gradio UI and workflow improvements.

## [1.3] - 2026-01-28
### Added
- TorchAO Quantization support (Windows / Linux)
- Improved Gradio workflow
- Synced with upstream Stable Audio Tools

## [1.2] - 2024-12-04
### Added
- Better random prompt managment.
- Key Signatures are now tied to UI rather than prompt and can be locked or unlocked similiar to BPM.

## [1.1.2] - 2024-11-16
### Added

- updated autoencoder so 16 bit models should now be able to do init audio / AI style transfers.

## [1.1.1] - 2024-11-16
### Added 

- Support for non-16bit audio input in gradio interface

## [1.1.0] - 2024-09-10
### Added
- Implemented support for loading 16-bit (FP16) models directly - FP16 checkpoints can be loaded or unloaded along with 32-bit (FP32) models with correct inferencing.
- Changed text in Init Audio header to highlight the need for 16-bit WAV files and model compatibility.

### Fixed
- Optimized code to save VRAM after each audio generation + some resource management.
