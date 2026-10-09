# Changelog

# Musica1

Changes in this fork, on top of the upstream releases listed further down.

## [Unreleased] — audio intelligence (Session 3)
### Added
- Shared background job runner (`/api/jobs`): progress over SSE, cancel, GPU jobs serialised. The composer has a jobs panel.
- Clip analysis: BPM (beat_this + loop-length prior), beats/downbeats, key, LUFS; cached; new clips are analysed in the background. `POST /api/analyze`; clip lists carry `meta`.
- BPM and key badges in the library and on the timeline, amber when they clash with the project.
- Signalsmith Stretch for time-stretch and transpose (`/api/stretch` gains `semitones` and `engine`). Composer: Match Project Tempo, Transpose....
- Stem separation with Demucs (vocals / 4 / 6 stems) as jobs (`/api/stems`). Composer: Split to Stems... adds aligned stem tracks.
- Server-side waveform peaks (`GET /api/clips/{path}/peaks`).
- Export loudness target (−14 / −16 / −9 LUFS) with a −1 dBTP true-peak limiter; measured LUFS is shown after export.
- `audio-ml` optional dependency group: beat-this, python-stretch, demucs.

### Changed
- `/api/bpm` uses the analysis (cached). `/api/loop` keeps the source sample format.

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
