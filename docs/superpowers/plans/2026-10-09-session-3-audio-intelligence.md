# Session 3: Audio intelligence: analysis, stems, high-quality stretch, peaks, loudness

> Wave 2. Start **only after Sessions 1 and 2 are merged into `main`** (check `git log main` for `feat/s1-*` and `feat/s2-*` work: `safe_join`, `/api/events`, project format v2, `src/model/*`). Runs in parallel with Session 4. Self-contained: execute end to end without asking unless genuinely blocked.

## Context — read first
1. `CLAUDE.md` (updated by Sessions 1–2).
2. `docs/superpowers/specs/2026-10-09-next-level-report.md` — §3.2 (tools) and **§5 contracts (binding)**.

You own (new files preferred): `composer/server/services/analysis.py`, `services/stems.py`, `services/stretch.py` (new HQ engine), `services/loudness.py`, `services/peaks.py`, `services/jobs.py` (see below), routes `routes/analyze.py`, `routes/stems.py`, `routes/peaks.py`; existing `routes/bpm.py`, `routes/stretch.py`, `routes/loop.py`, export loudness options in `services/audio.py`; frontend `composer/src/context-menu.js` and a new `composer/src/features/audio-tools.js`.
Session 4 owns generation (`services/generators/**`, `routes/generate.py`, sidebar generate panel). Shared files (`app.py` router list, `main.js`, `engine.js`, `api.js`, `pyproject.toml`): **small, additive hook edits only**.

### Shared job runner — coordinate with Session 4
Do this as **task 1** and fast-forward it into `main` immediately (single commit, tests green) so Session 4 can rebase onto it. Session 4 has the identical spec and will reuse yours if present.

`composer/server/services/jobs.py`:
```python
JobState = Literal["queued", "running", "done", "error", "cancelled"]
@dataclass class Job: id: str; kind: str; state: JobState; progress: float  # 0..1
    message: str; result: dict | None; error: str | None; created: float; cancel_requested: bool
def submit(kind: str, fn: Callable[[JobContext], dict], *, gpu: bool = False) -> Job
class JobContext: def progress(self, p: float, msg: str = "") -> None; def cancelled(self) -> bool
def get(job_id) -> Job | None; def list_jobs() -> list[Job]; def cancel(job_id) -> bool
```
- `ThreadPoolExecutor`; GPU jobs serialized through one lock (GPU is shared with the running Gradio model, ~7 GB). Every state change publishes via `services/events.py` (`job_progress`, `job_done`, `job_error`) with `{id, kind, state, progress, message, result|error}`.
- Routes: `GET /api/jobs`, `GET /api/jobs/{id}`, `POST /api/jobs/{id}/cancel`. Frontend: tiny job toast/progress widget in `src/features/jobs.js` listening to the existing EventSource.
- Tests with fake jobs (progress events, cancel, error).

## Setup (Windows, PowerShell)
```powershell
git -C E:\dev\GitHub\Musica1 worktree add E:\dev\GitHub\Musica1-s3 -b feat/s3-audio-intel main
cd E:\dev\GitHub\Musica1-s3
$PY = "E:\dev\GitHub\Musica1\.venv\Scripts\python.exe"
& $PY -m pytest composer/tests -v
cd composer; npm ci; npm test; cd ..
```
Installing packages into the shared venv: **always dry-run first** with a torch constraint so nothing replaces `torch 2.5.1+cu121`:
```powershell
"torch==2.5.1+cu121`ntorchaudio==2.5.1+cu121" | Set-Content $env:TEMP\torch-constraint.txt
uv pip install --python $PY --dry-run -c $env:TEMP\torch-constraint.txt "audio-separator[gpu]" beat-this python-stretch pyloudnorm
```
If the dry run wants to change torch/numpy/scipy in incompatible ways, find compatible versions or fall back (e.g. CPU onnxruntime, Demucs via audio-separator only). Declare everything in the `audio-ml` optional group of `pyproject.toml` and re-lock.

## Rules
- Conventional commits ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Tests green per commit. **Never push, never tag.**
- Heavy deps imported lazily inside functions; if missing → HTTP 501 with install hint (`uv sync --extra audio-ml`). Base install must keep working without them.
- All file access through `safe_join`. Outputs go under generations root per contract 1 (e.g. `Stems/<clip-stem>/<stem>.wav`, `Stretched/…`). Emit `clip_added`/`clips_changed`.
- Verify each library's **actual current API** from its README/docs before coding (versions moved in 2026). Note licences in `CLAUDE.md`.
- Unload models after each job (`del`, `torch.cuda.empty_cache()`); `device` configurable (`config.json` → `audio_ml_device`: `auto|cuda|cpu`).

## Tasks
1. **Job runner** (above). Merge to `main` immediately.
2. **Analysis** — `services/analysis.py`: `analyze(path) -> {bpm, beats[], downbeats[], key, scale, key_confidence, lufs, peak_db, duration}` using `beat_this` (`File2Beats`) for beats/downbeats/BPM (median IBI), key via S-KEY if installable else Essentia `KeyExtractor(profileType="edma")` else librosa chroma + Krumhansl fallback; loudness via pyloudnorm. Cache result as JSON sidecar in a cache dir (`.musica1_cache/analysis/<hash>.json`, keyed by path+mtime+size; gitignored). `POST /api/analyze` (job for long files, sync for < 30 s). `/api/bpm` becomes a thin wrapper (keep response shape backward compatible). Auto-analyze new clips in the background on `clip_added`; store into clip list response (`meta.bpm`, `meta.key`).
3. **Frontend badges** — clip library rows and timeline clips show BPM and key (`Am`, `F#`), with a warning tint when clip BPM ≠ project BPM (beyond ±0.5) or key clashes with the project key (add optional project key to v2 `meta` via Session 2's model if not present — additive). Context menu: "Analyze".
4. **High-quality stretch/pitch** — `services/stretch.py` using Signalsmith (`python-stretch`) with librosa fallback. `POST /api/stretch` gains `semitones` and `engine` (`signalsmith|librosa`). Context menu: "Match project tempo" (uses analyzed BPM; result placed as new clip replacing the original in the same position — one undoable action via Session 2's `commit()`), "Transpose…" (dialogSelect −12..+12). A/B quick listen test: render the same 8-bar loop with both engines into the scratch dir and note subjective/objective (spectral flux artefacts) differences in the PR-style final message.
5. **Stem separation** — `services/stems.py` with `audio-separator`: presets `vocals` (BS-RoFormer / MelBand-RoFormer best vocal model), `4stem` (htdemucs_ft), `6stem` (htdemucs_6s). Model cache dir configurable (`models/separator/`, gitignored, already under `models/*`). Runs as GPU job with progress. Context menu "Split to stems ▸ preset": on done, create one new track per stem named `<clip> – <stem>`, clips placed at the **same startTime/offset/loopCount** as the source, source track muted (not deleted) — all one undoable action. `meta.stemOf` set.
6. **Peaks** — `services/peaks.py`: multi-resolution min/max peaks (e.g. 256/1024/4096 samples per peak), int8 or float16 binary or compact JSON, cached; `GET /api/clips/{path}/peaks?spp=…`. Plug into Session 2's pluggable peak source; fall back to client-side peaks if endpoint fails. Measure first-render time for a 20-clip project before/after.
7. **Loudness on export** — export options `target_lufs` (None / −14 / −16 / −9 club) and `true_peak_limit_db` (−1.0) using pyloudnorm + pedalboard `Limiter`; UI in the export dialog (`project.js`, small additive change). Report measured integrated LUFS in the export toast.
8. **Wrap-up** — update `CLAUDE.md` (features, deps group, licences, cache dir, VRAM notes), tests for every service with tiny generated fixtures (sine/click tracks — no large binaries in git), mark GPU/model-download tests with `@pytest.mark.slow` and skip by default. Rebase onto latest `main` (Session 4 may have merged), full test suites (`pytest`, `npm test`, `npm run e2e`, `npm run build`), `git -C E:\dev\GitHub\Musica1 merge --ff-only feat/s3-audio-intel`, remove worktree. Final message: what changed, measurements, skipped/unverified items. **Do not push.**
