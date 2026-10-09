# Session 1: Backend hardening and upstream v1.4 sync

> Wave 1. Runs in parallel with Session 2 (Composer core). Self-contained: execute end to end without asking unless genuinely blocked.

## Context — read first
1. `CLAUDE.md` (project conventions).
2. `docs/superpowers/specs/2026-10-09-next-level-report.md` — especially section 2 (audit) and **section 5 (cross-session contracts — binding)**.

You own: `composer/server/**`, `composer/tests/**`, `stable_audio_tools/**`, `setup.py`, `setup_musica1.py`, `setup.bat`, `setup.sh`, `pyproject.toml`, `uv.lock`, `start.bat`, `config.json`, `README.md`, `CHANGELOG.md`.
Session 2 owns `composer/src/**`, `composer/index.html`, `composer/package.json`. You may make **minimal** edits in `composer/src/api.js` and `composer/src/sidebar.js` only where listed below (tasks 4, 6) — keep them small and isolated to ease rebase.

## Setup (Windows, PowerShell)
```powershell
git -C E:\dev\GitHub\Musica1 worktree add E:\dev\GitHub\Musica1-s1 -b feat/s1-backend-upstream main
cd E:\dev\GitHub\Musica1-s1
$PY = "E:\dev\GitHub\Musica1\.venv\Scripts\python.exe"   # shared venv (5.5 GB, don't recreate)
& $PY -m pytest composer/tests -v                          # baseline: expect 23 pass / 3 fail (stale export tests)
```
`pytest` has `pythonpath = ["."]`, so the worktree's code shadows the editable install. Do not run `uv sync` against the shared venv until task 7 tells you how.

## Rules
- Conventional commits, one per task (or smaller), each ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Tests green before each commit. TDD where practical.
- **Never push, never tag, never create releases.**
- No `alert/prompt/confirm` in frontend code (use `toast.js`).
- Keep routes importing from `composer/server/config.py`, never from `app.py`. Static mount stays last.

## Tasks (in order)

### 1. Fix stale export tests + config overrides
- Update `composer/tests/test_export.py` to the current clip format (`filename`, `startTime`, `loopCount`, automation). All 26 tests green.
- In `config.py`, allow env overrides `MUSICA1_GENERATIONS_DIR`, `MUSICA1_PROJECTS_DIR`, `MUSICA1_GRADIO_URL` (falls back to `config.json`, then defaults). Read optional `gradio_url`, `gradio_auth` from `config.json`.

### 2. Security: path traversal (P0)
- Add `safe_join(base: Path, user_path: str) -> Path` in a new `composer/server/services/paths.py`: rejects absolute paths, drive letters, `..`, NUL; normalises `\` → `/`; resolves and asserts `is_relative_to(base.resolve())`; raises `HTTPException(400)`.
- Apply everywhere a user-supplied name touches disk: `routes/clips.py`, `routes/project.py`, `routes/bpm.py`, `routes/stretch.py`, `routes/loop.py`, `services/audio.py` (export inputs).
- Project names: whitelist `^[\w\- .]{1,64}$` (no leading dot), body size limit (e.g. 5 MB), keep the body schema-agnostic (contract 3) but require it to be a JSON object.
- Tests: `..%5Cconfig.json`, `C:%5CWindows%5Cwin.ini`, `../x`, absolute paths, encoded variants → 400/404, never 200. Also PUT traversal.

### 3. Generation errors must be errors (P0)
- `routes/generate.py`: on proxy failure raise `HTTPException(502, detail=...)`, never 200 with `status:"error"`. Catch `gradio_client` `AppError` explicitly (it subclasses `Exception`, not `ValueError`, in client 2.x).
- Minimal frontend fix is Session 2's domain except: if `api.js` `generate()` doesn't surface `detail` on non-OK, fix just that function.

### 4. Upstream v1.4 merge (P0)
- `git merge upstream/main` (already fetched; commits `b8c3d92`, `43dcbb4`). Conflicts expected only in `README.md` and `stable_audio_tools/interface/gradio.py` (one hunk: our "Send to Composer" click handler vs upstream `_load_main_model` — **keep both**). README: keep our Musica1 intro, add a short "Upstream v1.4 features" section.
- Add missing `stable_audio_tools/interface/keybed_exporter/__init__.py` containing `from .exporter import export_keybed_run` (upstream bug; app won't import without it). Verify with `& $PY -c "import stable_audio_tools.interface.gradio"`.
- Reconcile `setup.py` with upstream pins (`gradio==6.5.1`, `transformers==5.0.0`, `basic_pitch==0.4.0`, `setuptools<81`). We currently run gradio 6.9.0 / transformers 5.3.0: prefer ranges that include what works (`gradio>=6.5,<7`) and verify upstream's new tabs load under our installed version. Re-check our model-dropdown fix (`f2a5ad2`) and the Send-to-Composer `js=` handler still behave (Gradio ≥6.18 runs `js` even when `fn` is set).
- Smoke-test: launch `run_gradio.py` from the worktree with a model (point `models_directory` to `E:\dev\GitHub\Musica1\models` via an **uncommitted** local change or env/arg — never commit absolute paths), generate one loop through the UI's API, confirm WAV lands under `generations/Loops/`. Revert any temporary config edits.

### 5. Robust Gradio proxy
- Rewrite `services/gradio_proxy.py`: one cached `Client` (lazy, re-created on connection error), URL/auth from config; `api_name="/generate"` explicit.
- Introspect parameters via `client.view_api(return_format="dict")` once and build the positional list **by parameter name** from a dict of named args with defaults, so future upstream reorderings don't silently misalign. Support all 25 v1.4 inputs (see report §2.4); expose new ones (`sample_type_loop`/`oneshot`, `oneshot_note_name`, `oneshot_octave`, `generate_midi`, …) as optional fields in the generate request Pydantic model.
- Return the generated file as a contract-1 relative path (under generations root), plus MIDI path if produced. Add a `submit()`-based variant returning a job handle (Session 4 builds the job system on it — just keep the function available and documented).
- Tests with a mocked client: name→position mapping, missing params defaulted, unknown params rejected, AppError → 502.

### 6. Clip library: recursive + Send to Composer + events
- `routes/clips.py`: list recursively under generations root (`Loops/`, `One_Shots/`, `Batch_Generation/**`, root). Response items per contract 1. Serve `GET /api/clips/{path:path}` via `safe_join`. Skip non-audio files; include `.mid` siblings as `midi` field if present.
- Events: `services/events.py` with in-process async pub/sub (`publish(event: dict)`, subscribers via `asyncio.Queue`), `GET /api/events` SSE endpoint (FastAPI `StreamingResponse` with `text/event-stream`, keepalive comments every 15 s). Emit `clip_added` when generation finishes and `clips_changed` from a lightweight mtime poll of the generations dir (every 2 s, only while subscribers exist) so clips generated directly in the Gradio UI appear too.
- Fix Send to Composer: route reads JSON body; CORS allows `http://localhost:7860` **and** `http://127.0.0.1:7860`; in `gradio.py` JS handler use the audio value's `.path`/`.url` when it's an object; endpoint publishes `clip_added`.
- Minimal frontend: in `sidebar.js` subscribe to `/api/events` with `EventSource` and refresh the library on `clip_added`/`clips_changed` (one small function, clearly delimited). Handle library items whose `filename` contains a folder (show folder as a small label/group).

### 7. Real dependency management
- Add `[project]` to `pyproject.toml`: `requires-python = "==3.10.*"`, dependencies = those in `setup.py` + `fastapi`, `uvicorn[standard]`, `soundfile`, `numpy<2` (check what's installed), `setuptools<81`. Dev group: `pytest`, `httpx`. Optional groups (empty placeholders for Session 3/4): `audio-ml`, `gen-extra`.
- Configure torch from the PyTorch cu121 index via `[tool.uv.sources]` / `[[tool.uv.index]]` so a fresh sync gets CUDA wheels matching the installed `torch 2.5.1+cu121`.
- `uv lock`. Then `uv sync --dry-run` (with `UV_PROJECT_ENVIRONMENT=E:\dev\GitHub\Musica1\.venv`) and inspect: **only proceed with a real sync if it doesn't downgrade/replace torch or break pinned packages.** If risky, commit the lock and document; don't sync.
- Update `setup_musica1.py`: `uv venv --python 3.10`, use `uv sync`, install CUDA torch by default on Windows/Linux with NVIDIA, check ffmpeg (already) and Node ≥22.12.

### 8. Export correctness and speed
- `services/audio.py`: build per-clip gain curve with numpy (`np.interp` over automation points) instead of chunk concatenation — target 120 s clip < 0.2 s. Apply contract 2: `master × trackVolume × automation(t)`, mute/solo, equal-power pan (`track.pan`, default 0). Peak-normalize **optional** (`normalize: bool = False` query/body), with a soft clip guard warning if peak > 0 dBFS.
- Decode each file once. Missing clip file → 422 listing missing filenames. MP3: check `shutil.which("ffmpeg")` → clear 501 message.
- Tests: automation multiplication, pan, normalize flag, missing file, perf test (marked) for 120 s.

### 9. Launch script
- `start.bat`: `npm ci` if `node_modules` missing or `package-lock.json` newer; rebuild `dist` if any `composer/src/*` or `index.html` is newer than `dist/index.html`; wait for ports 7860/8000 with a timeout loop instead of fixed 5 s; clear error messages. Move the static mount in `app.py` out of the `__main__` block so it's registered at import time (still last).

### 10. Wrap-up
- Update `CLAUDE.md`: new gradio API facts (25 params, named mapping), clip path contract, events endpoint, security helper, deps/uv workflow, corrected Known Limitations (loop-extend and cross-track drag are fixed). Add a v1.4-sync entry to `CHANGELOG.md` under a new "Musica1" heading.
- Rebase onto latest `main` (Session 2 may have merged), resolve conflicts in `api.js`/`sidebar.js` carefully, run full tests + `cd composer && npm ci && npm run build`.
- `git -C E:\dev\GitHub\Musica1 merge --ff-only feat/s1-backend-upstream` (stop and report if main checkout has conflicting uncommitted changes). Remove the worktree.
- Final message: what changed, test results, anything skipped/unverified, follow-ups. **Do not push.**
