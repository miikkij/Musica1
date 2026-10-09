# Session 4: Generation hub: multi-backend generation, jobs, upstream modes, ACE-Step, Foundation-1.2

> Wave 2. Start **only after Sessions 1 and 2 are merged into `main`** (check for the named-parameter `gradio_proxy`, `/api/events`, project format v2, undo `commit()`). Runs in parallel with Session 3. Self-contained: execute end to end without asking unless genuinely blocked.

## Context — read first
1. `CLAUDE.md` (updated by Sessions 1–2).
2. `docs/superpowers/specs/2026-10-09-next-level-report.md` — §3.1 (models), §4 items 18–22, **§5 contracts (binding)**.

You own: `composer/server/services/generators/**` (new), `composer/server/routes/generate.py`, `composer/server/services/gradio_proxy.py`, the **Generate panel** in `composer/src/sidebar.js` (you may split it into `src/features/generate/*.js`), new `src/features/region-ai.js`, `config.json` model list.
Session 3 owns analysis/stems/stretch/peaks/loudness and the clip context menu entries for those. Shared files (`app.py`, `main.js`, `engine.js`, `context-menu.js`, `api.js`, `pyproject.toml`): **small, additive hook edits only**.

### Shared job runner — coordinate with Session 3
Session 3 creates `composer/server/services/jobs.py` as its first task and fast-forwards it to `main`. **Before writing any job code, `git fetch`/check `main` for that file and rebase onto it.** If it is not there yet when you need it, implement exactly this interface (same file name) and expect a trivial reconcile on rebase:
```python
JobState = Literal["queued", "running", "done", "error", "cancelled"]
@dataclass class Job: id: str; kind: str; state: JobState; progress: float  # 0..1
    message: str; result: dict | None; error: str | None; created: float; cancel_requested: bool
def submit(kind: str, fn: Callable[[JobContext], dict], *, gpu: bool = False) -> Job
class JobContext: def progress(self, p: float, msg: str = "") -> None; def cancelled(self) -> bool
def get(job_id) -> Job | None; def list_jobs() -> list[Job]; def cancel(job_id) -> bool
```
Events go through `services/events.py` (`job_progress`, `job_done`, `job_error`); routes `GET /api/jobs`, `GET /api/jobs/{id}`, `POST /api/jobs/{id}/cancel`.

## Setup (Windows, PowerShell)
```powershell
git -C E:\dev\GitHub\Musica1 worktree add E:\dev\GitHub\Musica1-s4 -b feat/s4-generation-hub main
cd E:\dev\GitHub\Musica1-s4
$PY = "E:\dev\GitHub\Musica1\.venv\Scripts\python.exe"
& $PY -m pytest composer/tests -v
cd composer; npm ci; npm test; cd ..
```

## Rules
- Conventional commits ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Tests green per commit. **Never push, never tag.**
- External model servers (ACE-Step, SA3) run as **separate services in their own folders/venvs outside this repo** (e.g. `E:\dev\GitHub\ACE-Step-1.5`); Musica1 only talks HTTP to them. Never install their deps into Musica1's venv.
- **Verify every external API from its current README/source before coding** — don't trust remembered signatures. Record what you verified (URL + commit/date) in `CLAUDE.md`.
- Large downloads (> 5 GB) only if `Get-PSDrive` shows > 40 GB free on the target drive; otherwise implement against mocks and list the live checks left for the user.
- Generated outputs land under generations root per contract 1 (`ACE/…`, `SA3/…`) and emit `clip_added`.

## Tasks
1. **Generator abstraction** — `services/generators/base.py`: `Generator` protocol with `id`, `name`, `available() -> (bool, reason)`, `capabilities: set[str]` from {`loop`, `oneshot`, `variations`, `song`, `repaint`, `extend`, `add_part`, `extract_stem`, `init_audio`}, `params_schema()` (JSON schema for the UI), `run(request, ctx: JobContext) -> {files: [relpath], midi?: relpath, meta}`. Registry with health checks. `GET /api/generators` lists generators + capabilities + availability reason.
2. **RC Gradio generator (Foundation / SAO)** — wrap Session 1's named-parameter proxy; use `client.submit()` + `job.status()` polling to report queue rank/eta/progress into `JobContext`; cancellation calls `job.cancel()`. Modes from upstream v1.4: **Loop**, **One-shot** (`sample_type_oneshot`, note/octave), **Variations ×N** (N submissions with seed+i, or upstream batch endpoint if it has a usable `api_name` — check `view_api`), optional **MIDI** output (`generate_midi`) stored next to the WAV and recorded in clip `meta.midi`. Init-audio from a timeline clip (style transfer) via `handle_file`.
3. **Jobs + UI** — `POST /api/generate` now returns `{job_id}`; progress via the event stream. Generate panel: generator selector (disabled options show the availability reason), mode selector filtered by capabilities, form rendered from `params_schema()` (keep existing advanced options modal, prompt guide, random prompt, autocomplete working), progress bar with queue position/eta, Cancel, and a small job history. Variations land as a group in the library; "Audition" plays them in sequence.
4. **Foundation-1.2** — verify on https://huggingface.co/RoyalCities/Foundation-1 the exact repo/file names of *Foundation-1.2 Samples* and *Keybeds*; make them selectable via `config.json` `hffs` options / model dropdown the way upstream expects. Download Samples only per the disk rule; generate one loop and one one-shot as a live check.
5. **ACE-Step 1.5 generator** — read https://github.com/ACE-Step/ACE-Step-1.5 docs: install method on Windows (portable package or uv), API server start command, port (expected 8001), endpoints and parameters for text2music, `repaint`, `lego`, `extract`, `complete`, and which require the base vs turbo model. Install it **outside** the repo per rules (if feasible) and add `config.json` → `ace_step_url`. Implement `services/generators/ace_step.py` (HTTP client, polling, file retrieval) with capabilities `song`, `repaint`, `extend`, `add_part`, `extract_stem`; explicit `bpm`, `keyscale`, `timesignature`, `duration`, lyrics (optional). Unit tests with a recorded/mocked HTTP layer. Add a `start_ace_step.bat` helper that only starts it if installed, and optionally hook into `start.bat` behind a config flag.
6. **Region AI actions (timeline)** — `src/features/region-ai.js`, hooked via small edits in `context-menu.js`/`main.js`, using Session 2's selection/loop region and `commit()` for undo:
   - **Regenerate region** (repaint) on a clip's selected time range → new clip on a new track aligned at region start; original muted, not deleted.
   - **Extend clip** by N bars (ACE `repaint`/continuation, or SA3 if available) → appended clip.
   - **Add part over selection** (ACE `lego`: e.g. "bassline", "drums", free text) → mixdown of the selected range is rendered (reuse backend export for a time range — add `start`/`end` params to export if missing) and sent as context; result on a new track aligned to the range start, BPM = project BPM.
   - **Full song draft** (ACE `song`): prompt + optional lyrics + project BPM/key + duration → new track.
   Each action greyed out with a tooltip when no generator advertises the capability.
7. **Stable Audio 3 feasibility spike (time-boxed ~1 h)** — check https://github.com/Stability-AI/stable-audio-3: torch/CUDA requirements, whether Flash Attention 2 has Windows wheels matching that torch, gated HF access. If runnable in a separate venv here, add `services/generators/sa3.py` (HTTP to a tiny FastAPI wrapper you put next to the SA3 install, outside repo) with `inpaint`/`extend`/`song` (Medium) and `sfx` (Small-SFX on CPU) behind `config.json` `enable_sa3=false` by default. If not feasible, write `docs/superpowers/specs/2026-10-xx-sa3-feasibility.md` with findings and exact blockers. Either outcome is fine — be honest.
8. **Wrap-up** — update `CLAUDE.md` (generator architecture, job flow, external services + how to start them, verified API notes, new Known Limitations), `README.md` section "Optional generators". Rebase onto latest `main` (Session 3 may have merged — reconcile `jobs.py`, `context-menu.js`, `app.py`), full suites (`pytest`, `npm test`, `npm run e2e`, `npm run build`), extend the Playwright smoke with a mocked generate job (progress events → clip appears). `git -C E:\dev\GitHub\Musica1 merge --ff-only feat/s4-generation-hub`, remove worktree. Final message: what changed, what was verified live vs mocked, remaining manual checks. **Do not push.**
