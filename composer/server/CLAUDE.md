# composer/server: the Composer backend

FastAPI (Pydantic models), served on port 8000 together with the built frontend
(`composer/dist`). Root rules (commands, conventions, release) are in the repository's
CLAUDE.md; data formats, events and the gain/fade law shared with the frontend are in
`docs/contracts.md`; dependency pins in `docs/dependencies.md`.

## Files

```
composer/server/
├── app.py                   # App entry, routers, CORS, TrustedHost, static serving (last)
├── config.py                # Shared config (config.json + env overrides)
├── version.py               # Version (pyproject.toml) + build (git commit) for /api/health and logs
├── routes/                  # API endpoints
│   ├── clips.py             # Recursive list/serve, POST /notify, POST /import, POST /favorite, DELETE + POST /restore
│   ├── peaks.py             # GET /api/clips/{path}/peaks (mounted BEFORE clips.py)
│   ├── events.py            # GET /api/events (SSE)
│   ├── jobs.py              # GET /api/jobs, GET /api/jobs/{id}, POST /api/jobs/{id}/cancel
│   ├── generate.py          # GET /api/generators, POST /api/generate (-> job)
│   ├── analyze.py           # POST /api/analyze (inline < 30 s, else a job), POST /api/analyze/override (manual key)
│   ├── stems.py             # GET /api/stems/presets, POST /api/stems (-> GPU job)
│   ├── stretch.py           # POST /api/stretch: time-stretch / transpose (Signalsmith)
│   ├── project.py           # Save/load project JSON
│   ├── export.py            # Mix to WAV/MP3 (+ start/end, target_lufs, normalize)
│   ├── cleanup.py           # POST /api/cleanup/report, /trash/empty, /derived
│   ├── bounce.py            # POST /api/bounce (range -> Bounced/<name>.wav), POST /api/loudness (LUFS of a spec)
│   ├── effects.py           # GET /api/effects/reverb-ir: the shared reverb's impulse response (WAV)
│   ├── midi.py              # POST /api/midi/render (MIDI clip notes -> MIDI/<instrument>-<hash>.wav), GET /instruments
│   └── diagnostics.py       # GET /api/diagnostics, POST /api/diagnostics/client-error
└── services/
    ├── audio.py             # Contract-2 mix-down (gain, pan laws, clip mute, -1 dBTP limiter), windowed render, crop, WAV/MP3 encode
    ├── events.py            # In-process pub/sub: publish(event), add_listener(fn)
    ├── jobs.py              # Job runner: CPU pool + single-thread GPU executor, progress, cancel
    ├── analysis.py          # BPM/beats/downbeats (beat_this, librosa fallback), key, LUFS; cache; bg worker
    ├── stretch.py           # Signalsmith (python-stretch) / librosa stretch + transpose
    ├── stems.py             # Demucs presets + optional audio-separator CLI
    ├── peaks.py             # int8 min/max waveform peaks, disk cache
    ├── loudness.py          # LUFS target + true-peak brick-wall limiter
    ├── filecache.py         # .musica1_cache/<kind>/ keyed by path+mtime+size
    ├── mlutil.py            # Lazy heavy imports -> 501, device choice, free_gpu()
    ├── library.py           # Recursive clip scan, metadata, mtime watcher
    ├── takes.py             # Favourite takes (cache/library/favorites.json), delete to .trash, restore
    ├── filestate.py         # Per-file stores (star, manual key, generator facts) that follow delete/restore
    ├── cleanup.py           # Empty trash, unused Stretched/Stems -> trash, cache sweep (startup)
    ├── bounce.py            # Bounce: contract-2 render of a range, unlimited float WAV, never overwrites
    ├── effects.py           # Track EQ (Web Audio biquads, scipy lfilter) and the shared reverb (deterministic IR, fftconvolve)
    ├── synth.py             # Deterministic additive synth for MIDI clips (piano, epiano, bass, pad, pluck, organ), cached renders
    ├── diagnostics.py       # Rotating log (<cache>/logs/composer.log), startup banner, diagnostics report, page errors
    ├── importer.py          # Own audio -> Imported/<name>.wav (any libsndfile format, 24-bit WAV, never overwrites)
    ├── abc.py               # ABC score (ACE Music Flash) -> type-1 MIDI (voices + chord track), no external tool
    ├── paths.py             # safe_join(), project-name validation
    ├── gradio_proxy.py      # Name-based Gradio /generate client (submit() jobs)
    └── generators/          # Generator protocol + registry
        ├── base.py          # Generator protocol, capabilities, errors, result shape
        ├── __init__.py      # Registry: register/get/describe_all, cached health checks
        ├── defaults.py      # Built-in registration (order = preference per capability)
        ├── common.py        # as_int/as_float, clip/source resolution, output paths, progress
        ├── rc_gradio.py     # Foundation/SAO via gradio_proxy: loop, oneshot, variations
        ├── ace_music.py     # ACE Music V1 Flash client: song, variations (port scan, attribution)
        └── ace_step.py      # ACE-Step 1.5 REST client: song, repaint, extend, lego, extract
```

**config.json keys:** `models_directory`, `generations_directory`, `hffs` (upstream model downloader), `projects_directory`, `gradio_url`, `gradio_auth` (`["user", "pass"]`), `cache_directory`, `trash_keep_days`, `separator_models_directory`, `audio_ml_device` (`auto|cuda|cpu`, Demucs only), `auto_analyze`, `audio_separator_cmd`, `gradio_autostart`, `ace_music_url`, `ace_music_cmd`, `ace_music_models`, `ace_music_out`, `ace_music_low_vram`, `ace_music_autostart`, `ace_step_url`, `ace_step_dir`, `ace_step_autostart`, `ace_step_api_key`, `ace_step_base_model`. Only the first few are in the shipped file; the rest have defaults.

## Rules and behaviour

- **No circular imports** — backend config lives in `composer/server/config.py`, not `app.py`. All routes import from config, never from app
- **Static file mount must be last** in `app.py` so API routes take precedence
- **Generation errors** are HTTP errors: 502 (Gradio down or failed) or 422 (bad or unsupported value), never 200 with `status:"error"`.
- **Windows compatibility** — time-stretch uses Signalsmith Stretch (`python-stretch`, wheels for Windows) with `librosa.effects.time_stretch` as fallback, NOT `torchaudio.sox_effects` which requires SoX
- **Gradio 6.x / Send to Composer** — JavaScript callbacks use `js=` (not `_js=`). Our "Send to Composer" button in `gradio.py` is a JS-only click event (`fn=None`) that POSTs to `/api/clips/notify`; keep it when resolving upstream merges.
- **Security:** every user-supplied path goes through `services/paths.safe_join()` (400 on absolute paths, drive letters, `..`, NUL, `:`, or anything resolving outside the base). Project names: `^[\w\- .]{1,64}$`, no leading dot, no Windows device names. Project bodies: a JSON object, max 5 MB (also enforced while streaming a chunked upload), stored verbatim through an atomic write in a worker thread. **Derived audio** (stretch, stems) is written with `filecache.write_audio_atomic` (dot-named temp file in the same folder, then `os.replace`) and records the source it was made from (`filecache.record_derived`: path + mtime_ns + size in `<cache>/derived/`); `derived_fresh` trusts an output only for that exact source (moves keep mtimes, so "newer than the source" isn't enough; outputs from before the record still use that rule); the library scan prunes excluded and dot folders before descending and skips dot files. The library watcher logs and retries a failed scan. The Gradio client's state lock is never held during network I/O (`_connect_lock` serialises connects), and built-in generators register under a re-entrant lock. `TrustedHostMiddleware` only answers `Host: 127.0.0.1` / `localhost` (DNS rebinding); `security.py` `CrossSiteGuard` refuses state-changing requests (POST/PUT/PATCH/DELETE) from other web sites with 403 (CSRF: CORS only limits reading): browser requests need `Sec-Fetch-Site` same-origin/none or an Origin equal to this host, the Gradio origin may only POST `/api/clips/notify`, and requests without Origin and Sec-Fetch-Site (curl, scripts, tests) pass; tests use `TestClient(app, base_url="http://127.0.0.1")`. Projects and autosaves are untrusted input: generation options go through `model/genopts.js` `sanitizeGenOpts()` and are set as DOM properties, never interpolated into HTML.
- **Bounce** (`POST /api/bounce {project, start, end, name}`, `services/bounce.py`): renders the range with `mix_down(..., limit=False)` and writes 32-bit float `Bounced/<safe name>[_n].wav` (`importer.reserved_path` + `filecache.write_audio_atomic`), so a bounce sounds exactly like what it replaces and keeps headroom; 422 for missing audio, an empty or reversed range or more than `MAX_RENDER_SECONDS`; publishes `clip_added` (source `bounce`). Bounced files are the user's: cleanup never touches them. `POST /api/loudness {project, start?, end?}` returns `{lufs, true_peak_db, seconds}` of the unlimited render (reference tracks excluded, as in every render) for the A/B level match.
- **MIDI clips** (`services/synth.py`, `routes/midi.py`): `POST /api/midi/render {notes, instrument, length}` cleans the notes (≤ 20000, pitch 0..127), renders them additively (band-limited partials, simple envelopes; deterministic) and writes `MIDI/<instrument>-<sha1 of notes+instrument+length>.wav` (32-bit float, atomic) or reuses it. `MIDI/` is excluded from the library listing and counts as derived for cleanup (kept while a saved or the open project uses the file, take lanes included).
- **Output folders (v1.4):** `generations/Loops/`, `One_Shots/`, `Batch_Generation/{Loops,One_Shots}/<run>/`. `Keybed_Source/`, `Layered_Keybed_Source/` and `Sampler_Exports/` are instrument internals and are not listed in the library.
- **Own audio (import):** `POST /api/clips/import?name=<file name>` takes the raw file bytes (max 200 MB, 20 min), decodes any libsndfile format and stores `Imported/<sanitised name>.wav` (24-bit, `_2`, `_3`... instead of overwriting; the name is claimed with a dot marker `.<name>.reserve` created `O_EXCL` until the WAV is written, so concurrent imports never take the same name; Windows device names such as `CON` get a trailing `_`), then publishes `clip_added` (source `import`), so analysis and the library pick it up. Files dropped on the timeline from the OS (`engine.setFileDropHandler`) or picked with the palette's "Import audio files..." go through `features/import.js`: the first lands where it was dropped (or at the playhead), the rest on new tracks.
- **Gradio `/generate` API (upstream v1.4): 25 inputs, mapped by name, never by hand-kept position.** Upstream wraps `generate_cond` in `*args`, so `view_api()` only shows `param_0..param_24`. `gradio_proxy.parse_schema()` maps each input real name → component label → known layout position (v1.4 has 25 inputs, legacy 17), and refuses to call if anything stays unresolved. Canonical order: `prompt, negative_prompt, bars, bpm, note, scale, sample_type_loop, sample_type_oneshot, oneshot_note_name, oneshot_octave, wetdry_dry, wetdry_wet, cfg_scale, steps, preview_every, seed, sampler_type, sigma_min, sigma_max, cfg_rescale, init_audio_checkbox, init_audio_input, init_noise_level, generate_midi, generate_spectrogram`. Gotchas: bars/BPM dropdowns validate **ints** even though the schema says strings, and BPM must be one of the model's choices (100/110/120/128/130/140/150 for Foundation-1); the octave dropdown really uses strings; `steps` must stay an int (a float crashes k-diffusion). The MIDI output comes back as `None` via the API, so the proxy finds the `<stem>_basic_pitch.mid` sibling on disk. A snapshot of the real schema lives in `composer/tests/fixtures/`.
- **Foundation-1.2 (verified 2026-10-09 on the HF API, repo sha `7b10fbbb`, upstream `43dcbb4`):** `Foundation-1.2-Samples.safetensors` and `Foundation-1.2-Keybeds.safetensors` (2.43 GB each) live in the same `RoyalCities/Foundation-1` repo as `Foundation_1.safetensors` and share its `model_config.json`, so `config.json` `hffs` needs no new entry. Upstream's downloader always fetches the whole repo (all three, ~7.3 GB); to get one file use `hf_hub_download("RoyalCities/Foundation-1", "Foundation-1.2-Samples.safetensors", local_dir="models/RoyalCities-Foundation-1")`. The model dropdown lists every checkpoint under `models/` and auto-loads a name matching `foundation…1.2…samples` first. Keybed behaviour is chosen by file name (`keybed` in the name), so don't rename the files. Same BPM/bars choices as Foundation-1.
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

## Generators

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

### Installing ACE-Step 1.5 (optional)

Install it **outside** this repo, in its own venv. Never add its dependencies to Musica1's `pyproject.toml`.
```powershell
git clone https://github.com/ACE-Step/ACE-Step-1.5 E:\dev\GitHub\ACE-Step-1.5
cd E:\dev\GitHub\ACE-Step-1.5; uv sync                     # Python 3.11 + torch 2.7.1+cu128
uv run acestep-download --model acestep-v15-base             # turbo (main) + base, ~15 GB
cd E:\dev\GitHub\Musica1; .\start_ace_step.bat            # port from config.json ace_step_url (8011)
```

- **ACE Music V1 Flash** (verified against 0.1.1 and 0.1.2, live on an RTX 4090, 2026-12-13, 0.3.2 on 2026-12-19, 0.3.3 on 2026-12-22 and 0.4.1 on 2026-12-25: song, variations, retake, both covers, live PCM, cancel, start/stop; code Apache-2.0, weights under the *ACE Music v1 Flash Community License*):
  - **Install:** its own `acemusic` command and uv-managed Python 3.13 environment, outside this repo (README "ACE Music V1 Flash"). `acemusic service start` (with `ACEMUSIC_LOW_VRAM=1`: ~9 GB VRAM instead of ~15, same speed); `POST /api/shutdown` frees the GPU.
  - **Finding it:** `ace_music_url` (`MUSICA1_ACE_MUSIC_URL`); without one, 23765 and then 23766–23784 (the service moves up when its port is taken), probed in parallel because a closed localhost port costs ~2 s per connect on Windows; a scan that found nothing is repeated at most every 30 s (`SCAN_RETRY`). Tests set `config.ACE_MUSIC_URL_SET = True` (conftest) so nothing scans.
  - **Health:** `/api/identity` must say `service: "acemusic"`; `/api/info` `readiness` must be `ready` (`warming`, `cold`, `failed` give the reason).
  - **Request:** `POST /api/sessions {caption, lyrics, duration, seed, bpm, keyscale, timesignature (numerator), abc}`; empty lyrics = instrumental. Follow `GET /api/sessions/{id}/events?since=N` (pages of at most 256: read on while a page is full); download `/wav` to `generations/ACE-Music/Songs/` (48 kHz, 24-bit, −16 LUFS).
  - **Variations are one take per request** (seed, seed+1, ...), never the service's `batch`: `/stop` on a queued song of a batch doesn't take it off the queue (seen live), so a cancelled batch went on using the GPU. Cancel = `/stop` on the running song, then wait (≤ 60 s) until it ended.
  - **Planned tempo and key:** the plan's `bpm`/`keyscale` (else the score's `K:`) go into the take's meta (`bpmSource`/`keySource: "generator"`) and into `<cache>/analysis/generated.json` (`analysis.set_generated`), which `apply_override` applies over the detected values (a manual key still wins). The loop-length prior misreads whole songs (124 → 128, 84 → 80).
  - **Start / stop** (`controls()`, `start()`, `stop()`; `POST /api/generators/{id}/{start|stop}`: 404 no such control, 409 busy, 502 can't): Start launches `acemusic service start` detached (`ace_music_cmd`, else PATH, else `%USERPROFILE%\.local\bin`; `--models`/`--out`/`--port` from config; `ACEMUSIC_LOW_VRAM=1` unless `ace_music_low_vram` is false; `VIRTUAL_ENV` dropped; output to `<cache>/ace_music_start.log`) or wakes a `cold` service. Stop posts `/api/shutdown` (refused while one of its generations runs). The listing adds `state` (stopped, starting, warming, ready, cold, failed, stopping, foreign) and `controls`; the Generate panel's service row (`model/genform.js` `serviceControl`) shows Start/Stop and polls every 3 s while it loads or stops, and a generator with controls stays selectable while unavailable. Measured live: Stop frees ~9 GB in ~7 s, Start is ready in ~100 s. `start_ace_music.bat` (+ `ace_music_autostart` in `start.bat`) does the same from the command line.
  - **Without Gradio:** `start.bat --ace-music` (`start_ace_music_only.bat`) or `--no-gradio` / `"gradio_autostart": false`; the Composer needs no Gradio (RC Gradio is just listed unavailable). With no saved choice the Generate panel shows the first available generator (`model/genform.js` `pickGenerator`; a saved choice is kept even when unavailable), a song generator opens on Full song (`defaultMode`), and the prompt placeholder is the generator's prompt `description` (`promptPlaceholder`). The shipped `config.json` sets `ace_music_cmd` to `../ACE-Music/bin/acemusic.exe` (relative = from the repo root); a configured program that isn't there falls through to PATH and `%USERPROFILE%\.local\bin`, so the shared file doesn't break other checkouts.
  - **Next to Gradio on a 24 GB GPU** (RTX 4090, 2026-12-13, ~6.7 GB used by desktop apps): Foundation-1.2 +2.7 GB idle (peak +5 GB), Flash low-VRAM +9.4 GB (peak +12 GB); together 19.1 GB idle, 21.9 GB peak: it fits, but an 8-bar loop took 17 s instead of 10–13 s and a 30 s song 29 s instead of 15 s while the other model was loaded. Default (non-low-VRAM) Flash (~15.5 GB) doesn't fit next to Gradio.
  - **Retake ("Rewrite From Playhead", mode `retake`, capability `retake`):** only for clips with `meta.aceMusicSession` (a Flash take) and the playhead inside the clip, ≥ 1 s from both ends of the song (`model/regionai.js` `retakePlan`; the item is greyed out with the reason per clip, `refreshRegionClipMenu`). `keep_seconds` = the file position under the playhead (`sourcePositionAt`). The backend checks the session (404 → 422 "no longer has this song", still running → 422), posts `/api/sessions/{id}/retake {seconds, seed}` (always with a seed: 0.3 answers a retake without one with 400 `'seed'`, so a random seed is drawn up front) and follows the new song like any other; meta gets `retakeOf` and `keptSeconds` (the real cut from the `fork` event, rounded down to 80 ms). The new take (whole song, same length) goes on a new track `<track> (rewrite)` at the clip's start/offset/duration and the clip is muted (one undo step). Live: a 20 s song rewritten from 8 s in 5.7 s, the first 7.9 s within 0.025 of the original.
  - **Edit a part ("Edit Part of Song...", mode/capability `edit_part`, ACE Music ≥ 0.4.1):** the same `/retake` with `{seconds, until, seed, length?, lyrics?, caption?}`: `part_start`/`part_end` are seconds of the song's file, `part_length` the new music in their place (left out = same length, 0 = cut out, `part_end == part_start` = insert). An older ACE Music ignores `until` and would rewrite the whole rest, so `_no_edit()` checks the version from `/api/identity` and `audio_backend` from `/api/info` (PyTorch or MLX) and answers 422; `features.editPart` tells the menu. New music needs ≥ 0.5 s of song before it (only a cut may start at 0), the song must be `complete`. `lyrics` (the whole song's, with the changed lines) and `prompt` go to ACE Music only when they differ from the session's, because any new text drops the score. meta: `editOf`, `editKind` (rewrite, insert, cut), `editPart` and `editLength` (the real ones from the `fork` event, rounded to 0.08 s). When the length changes ACE Music still sends the original's score, whose later bars no longer match, so no `.abc`/`.mid` is written. `GET /api/generators/ace_music/song/{session}` (`song_info`) gives the dialog the caption and lyrics. Live (39 s song, 2026-12-25): 6 to 22 s per edit, everything outside the part identical to the original to below −90 dB after the loudness gain (≤ 0.5 dB).
  - **Score as ABC and MIDI:** with *Score first* (`abc: true`, default) the take keeps the model's score as `<stem>.abc` and `<stem>.mid` next to the WAV (`meta.score`, `meta.midi`, item `midi`), so the MIDI viewer, Download .mid and the library's `midi` field work as for RC Gradio loops; trash/restore move the `.abc` with the take. `services/abc.py` parses the ABC subset models write (voices, keys and modes, accidentals per bar, lengths, `Z` bar rests, ties, `>`/`<`, tuplets, `[CEG]`, inline `[M:]`/`[K:]`, `M:` lines inside a voice; decorations, grace notes, annotations, lyrics skipped) and writes one track per voice with notes plus a "Chords" track from the chord symbols, each held until the next. The score is the whole song's plan and often longer than the audio (a 20 s song had a 90-bar score), so the MIDI is written at the plan's tempo (the score's `Q:` can differ: 112 vs 110) and cut at the take's length. A retake sends only `abc` events (no `abc_final`): the last one is used. Conversion errors are logged and never fail the take. Fixtures: `tests/fixtures/flash_score*.abc`, `test/fixtures/flash-score-waltz.mid` (read by the frontend parser).
  - **Cover ("Cover in Another Style...", mode/capability `cover`):** for clips with `meta.score` or `meta.aceMusicSession`, and any clip with SheetSage2 (below) (`model/regionai.js` `coverPlan`, greyed out otherwise); asks for the new style. The backend reads `<stem>.abc` next to `source_clip` (≤ 48 kB; without one it transcribes the clip, or answers 422 with the setup hint), sends `POST /api/sessions {caption, score, duration (params `duration` when given, else the clip file's length; 10..600 s), lyrics}` (the original's lyrics from its session when ACE Music still has it), and drops the project's bpm/key/metre: the score's own tempo, key and form lead. meta `coverOf`, `coverScore` (`own` or `sheetsage2`). Placed on `<track> (cover)` at the clip's start (offset 0, whole file), the clip muted. Live: same melody, tempo kept, 7.7 s for an 18 s song (no score to write).
  - **Covers of any clip (SheetSage2, ACE Music ≥ 0.1.2):** a clip without `<stem>.abc` is transcribed through ACE Music: `POST /api/library/upload` (body = file bytes, `X-Filename` URL-encoded) → `{id}`, `POST /api/sessions/{id}/score {}` → `{abc, source, seconds}` (409 `install: true` without SheetSage2, 502 when it fails; up to `TRANSCRIBE_TIMEOUT` 600 s), then `POST /api/library {"action": "delete_song", id}` in a `finally`, so ACE Music's library keeps nothing. The ABC is cached per file version (`filecache` kind `scores`). The transcription runs in the job (progress "Transcribing the score (SheetSage2)"); `prepare` only checks `GET /api/cover` `ready` (fresh) and answers 422 with the setup hint when it isn't. `GET /api/cover` takes ~1.8 s (it checks the SheetSage2 environment), so `sheetsage_ready()` caches it (ready 120 s, not ready 15 s) and waits 5 s in the listing, 25 s for a cover request; no answer in time (10–22 s on a busy computer) counts as ready, and the transcription reports a real problem. `describe()` lists `features` for generators with a `features()` method: ACE Music's `editPart` = this version can edit a part, `coverAny` = available and SheetSage2 ready; the frontend's `coverPlan(clip, {coverAny})` enables the cover for every clip with it. Live (8 s loop): transcription 9.4 s, cover done in 14 s. SheetSage2 weights are CC BY-NC 4.0: README and the 422 say so.
  - **Listening while it writes:** Flash streams audio once the score is written (a 30 s song: audio only at ~17 s of 17 s, so little gain; 90 s: first audio at 19.6 s, done at 39.8 s; 150 s: 25.7 s of 62 s). The generator keeps the job's takes (`_live`: `{job_id, running, takes: [{session, take, end, done}], count, sample_rate, channels}`) while it runs and `LIVE_KEEP` (120 s) after; `GET /api/generators/{id}/live` lists them (`describe()` adds `live: true`), `GET .../live/pcm?start&end[&session]` proxies ACE Music's `/pcm` (float32 stereo interleaved 48 kHz, ≤ 32 s, cut to what exists; the browser can't call ACE Music itself: CORS). The Generate panel's **Listen** button (only for the active job of a generator with `live`) runs `features/generate/live-listen.js`: polls every 400 ms, fetches 8 s chunks (at once while behind) take by take (`model/livepcm.js` `nextFetch`/`allFetched`), schedules them back to back on the shared AudioContext through the preview slot (a preview, Audition or timeline Play stops it; Cancel too), and stops by itself after the last take has played.
  - **Attribution (licence rule, keep it):** a generator may declare `attribution = {text, url, prefix}`; `describe()` lists it (https only) and the Generate panel (`#gen-credits`, `model/genform.js` `attributionsFor`) shows "Songs by ACE Music" linked to https://acemusic.ai while ACE Music is available or selected; the Help dialog's Credits and the README carry the same link. The licence wants it visible, legible and clickable on the screen where music is made: don't hide it behind hover, a collapsed section or a tooltip.
