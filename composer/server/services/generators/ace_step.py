"""ACE-Step 1.5 REST API (separate service) as a generator.

Verified against ACE-Step-1.5 source at ca1e85fe (2026-08-29): acestep/api/http/
release_task_*.py, query_result_*.py, audio_route.py, model_service_routes.py,
core/generation/handler/padding_utils.py.

Protocol:
- ``POST /release_task`` (JSON, or multipart with the source file as ``src_audio``)
  -> ``{data: {task_id, status: "queued", queue_position}}``. Every response is
  wrapped as ``{data, code, error, timestamp, extra}``.
- ``POST /query_result {"task_id_list": [id]}`` -> ``data[0] = {status: 0 running |
  1 succeeded | 2 failed, result: "<JSON string: list of items>", progress_text}``.
  Items carry ``progress``/``stage`` while running and ``file`` ("/v1/audio?path=...")
  when done. An unknown id stays ``status 0, result "[]"`` forever, hence our timeout.
- ``GET /v1/audio?path=...`` downloads a result; ``GET /health`` identifies the
  service; ``GET /v1/model_inventory`` lists loaded DiT models.
- No HTTP cancel: cancelling stops waiting; ACE finishes the task in the background.

Modes -> ACE task types: song=text2music, repaint=repaint, extend=repaint with
the window past the source end (ACE pads with silence and outpaints),
add_part=lego, extract_stem=extract. lego/extract need the *base* model
(``acestep-v15-base``); ACE silently falls back to its primary model for an
unknown ``model``, so we check the inventory first.
"""
from __future__ import annotations

import json
import shutil
import tempfile
import time
from pathlib import Path
from typing import Any, Callable

import httpx

import composer.server.config as _config
from composer.server.services.generators.base import (
    GenerationCancelled,
    GenerationFailed,
    GenerationRequest,
    GenerationResult,
    GeneratorInputError,
    GeneratorUnavailable,
    check_mode,
    make_result,
)
from composer.server.services.generators.common import (
    ProgressReporter,
    as_float,
    as_int,
    check_source,
    output_dir,
    publish_clip,
    rel,
    render_source,
    slug,
    unique_path,
)

SERVICE_NAME = "ACE-Step API"
TRACK_NAMES = ["vocals", "backing_vocals", "drums", "bass", "guitar", "keyboard", "percussion", "strings",
               "synth", "fx", "brass", "woodwinds"]
SOURCE_MODES = {"repaint", "extend", "add_part", "extract_stem"}
BASE_ONLY = {"add_part", "extract_stem"}
TASK_TYPES = {"song": "text2music", "repaint": "repaint", "extend": "repaint",
              "add_part": "lego", "extract_stem": "extract"}
OUT_FOLDERS = {"song": "Songs", "repaint": "Repaint", "extend": "Extend", "add_part": "Parts",
               "extract_stem": "Stems"}

POLL_SECONDS = 1.0
UNKNOWN_TASK_TIMEOUT = 120.0     # status 0 with no record: ACE restarted or lost the task
CANCEL_DRAIN_TIMEOUT = 5 * 60.0  # after cancel, hold the GPU slot until ACE finished the task
POLL_ERROR_GRACE = 120.0         # a busy ACE (GPU-bound, VRAM spilling) can miss a few polls
TASK_TIMEOUT = 45 * 60.0

PARAMS = {"prompt", "lyrics", "duration", "bpm", "key", "time_signature", "vocal_language", "seed",
          "inference_steps", "guidance_scale", "source", "region_start", "region_end", "extend_seconds",
          "track", "repaint_strength", "count"}


def time_signature_numerator(ts: Any) -> str | None:
    """ACE wants the numerator only ("4", "3", "6" for 6/8)."""
    if ts in (None, ""):
        return None
    if isinstance(ts, (list, tuple)) and ts:
        return str(int(ts[0]))
    text = str(ts).split("/")[0].strip()
    if not text.isdigit():
        raise GeneratorInputError(f"time_signature {ts!r} must look like 4/4")
    return text


def unwrap(resp: httpx.Response) -> Any:
    """Return ``data`` from ACE's envelope; raise GenerationFailed on errors."""
    try:
        body = resp.json()
    except ValueError:
        body = None
    if resp.status_code >= 400:
        detail = body.get("detail") if isinstance(body, dict) else resp.text[:300]
        error = GenerationFailed(f"ACE-Step HTTP {resp.status_code}: {detail}")
        error.status = resp.status_code
        raise error
    if not isinstance(body, dict) or "data" not in body:
        raise GenerationFailed(f"Unexpected ACE-Step response: {resp.text[:300]}")
    if body.get("code") not in (None, 200) or body.get("error"):
        raise GenerationFailed(f"ACE-Step error: {body.get('error') or body.get('code')}")
    return body["data"]


class AceStepGenerator:
    id = "ace_step"
    name = "ACE-Step 1.5"
    capabilities = frozenset({"song", "repaint", "extend", "add_part", "extract_stem"})

    def __init__(self, *, transport: httpx.BaseTransport | None = None, poll_seconds: float = POLL_SECONDS,
                 clock: Callable[[], float] = time.monotonic):
        self.transport = transport
        self.poll_seconds = poll_seconds
        self.clock = clock

    # ── HTTP ───────────────────────────────────────────────────────────────
    @property
    def url(self) -> str:
        return _config.ACE_STEP_URL.rstrip("/")

    def _client(self, timeout: float = 30.0) -> httpx.Client:
        headers = {"Authorization": f"Bearer {_config.ACE_STEP_API_KEY}"} if _config.ACE_STEP_API_KEY else {}
        return httpx.Client(base_url=self.url, headers=headers, timeout=timeout, transport=self.transport)

    def _health(self, timeout: float = 1.5) -> dict:
        with self._client(timeout) as c:
            data = unwrap(c.get("/health"))
        if not isinstance(data, dict) or data.get("service") != SERVICE_NAME:
            raise GeneratorUnavailable(f"{self.url} answers but is not the ACE-Step API "
                                       "(set ace_step_url in config.json)")
        return data

    # ── Discovery ──────────────────────────────────────────────────────────
    def available(self) -> tuple[bool, str]:
        try:
            self._health()
        except (httpx.HTTPError, GenerationFailed):
            return False, (f"ACE-Step API not running at {self.url}. Install it outside Musica1 and run "
                           "start_ace_step.bat (README: Optional generators)")
        except GeneratorUnavailable as e:
            return False, str(e)
        return True, ""

    def params_schema(self) -> dict:
        source_modes = sorted(SOURCE_MODES)
        return {
            "type": "object",
            "required": ["prompt"],
            "properties": {
                "prompt": {"type": "string", "title": "Prompt", "x-widget": "prompt",
                           "description": "Style caption, e.g. 'lofi hip hop, dusty drums, rhodes'"},
                "lyrics": {"type": "string", "title": "Lyrics", "x-widget": "textarea", "x-modes": ["song"],
                           "description": "Leave empty for an instrumental. Sections like [verse], [chorus]."},
                "duration": {"type": "number", "title": "Length (s)", "minimum": 10, "maximum": 600, "default": 60,
                             "x-modes": ["song"]},
                "bpm": {"type": "integer", "title": "BPM", "minimum": 30, "maximum": 300, "x-project": "bpm"},
                "key": {"type": "string", "title": "Key", "x-project": "key"},
                "time_signature": {"type": "string", "title": "Time signature", "x-project": "timeSignature"},
                "vocal_language": {"type": "string", "title": "Vocal language", "default": "en",
                                   "x-modes": ["song"], "x-advanced": True},
                "seed": {"type": "integer", "title": "Seed (-1 random)", "default": -1, "x-advanced": True},
                "inference_steps": {"type": "integer", "title": "Steps", "minimum": 1, "maximum": 64, "default": 8,
                                    "x-advanced": True,
                                    "description": "Turbo: up to 8. Base model (Add part / Extract): 32-64."},
                "guidance_scale": {"type": "number", "title": "Guidance", "default": 7.0, "x-advanced": True,
                                   "description": "Ignored by the turbo model"},
                "source": {"type": "object", "x-widget": "hidden", "x-modes": source_modes,
                           "description": "{clip} or {project, start, end}"},
                "region_start": {"type": "number", "minimum": 0, "x-modes": ["repaint"], "x-widget": "hidden"},
                "region_end": {"type": "number", "minimum": 0, "x-modes": ["repaint"], "x-widget": "hidden"},
                "extend_seconds": {"type": "number", "title": "Extend by (s)", "minimum": 1, "maximum": 240,
                                   "x-modes": ["extend"], "x-widget": "hidden"},
                "track": {"type": "string", "title": "Instrument", "enum": TRACK_NAMES, "default": "bass",
                          "x-modes": ["add_part", "extract_stem"]},
                "repaint_strength": {"type": "number", "title": "Repaint strength", "minimum": 0, "maximum": 1,
                                     "default": 0.5, "x-modes": ["repaint", "extend"], "x-advanced": True},
            },
        }

    # ── Request handling ──────────────────────────────────────────────────
    def prepare(self, request: GenerationRequest) -> GenerationRequest:
        mode = request.mode
        check_mode(self, mode)
        p = dict(request.params)
        unknown = sorted(set(p) - PARAMS)
        if unknown:
            raise GeneratorInputError(f"Unknown parameter(s) for {self.name}: {', '.join(unknown)}")
        prompt = str(p.get("prompt") or "").strip()
        if not prompt and mode != "extract_stem":
            raise GeneratorInputError("prompt is required")

        form: dict[str, Any] = {
            "task_type": TASK_TYPES[mode],
            "prompt": prompt,
            "audio_format": "wav",
            "batch_size": 1,
            # Keep the 5Hz LM out of it: exact prompts, no caption rewriting, no LM download.
            "thinking": False,
            "use_cot_caption": False,
            "use_cot_language": False,
        }
        if p.get("bpm") is not None:
            bpm = int(round(as_float(p["bpm"], "bpm")))  # ACE drops "120.0"; it must be an int
            if not 30 <= bpm <= 300:
                raise GeneratorInputError("bpm must be 30..300")
            form["bpm"] = bpm
        if p.get("key"):
            form["key_scale"] = str(p["key"])
        ts = time_signature_numerator(p.get("time_signature"))
        if ts:
            form["time_signature"] = ts
        seed = -1 if p.get("seed") is None else as_int(p["seed"], "seed")   # 0 is a real seed
        form.update(use_random_seed=seed < 0, seed=seed)
        if p.get("inference_steps") is not None:
            form["inference_steps"] = as_int(p["inference_steps"], "inference_steps")
        if p.get("guidance_scale") is not None:
            form["guidance_scale"] = as_float(p["guidance_scale"], "guidance_scale")

        source_len = None
        if mode == "song":
            duration = 60.0 if p.get("duration") in (None, "") else as_float(p["duration"], "duration")
            if not 10 <= duration <= 600:
                raise GeneratorInputError("duration must be 10..600 s")
            form["audio_duration"] = duration
            form["lyrics"] = str(p.get("lyrics") or "").strip() or "[Instrumental]"
            if p.get("vocal_language"):
                form["vocal_language"] = str(p["vocal_language"])
        else:
            if "source" not in p:
                raise GeneratorInputError(f"{mode} needs a source (a clip or a range of the arrangement)")
            source_len = check_source(p["source"])

        if mode == "repaint":
            try:
                start, end = as_float(p["region_start"], "region_start"), as_float(p["region_end"], "region_end")
            except KeyError as e:
                raise GeneratorInputError("repaint needs region_start and region_end (seconds into the source)") from e
            if not (0 <= start < end <= source_len + 1e-3):
                raise GeneratorInputError(f"region must lie inside the source (0..{source_len:.2f} s)")
            form.update(repainting_start=start, repainting_end=end)
        elif mode == "extend":
            seconds = 0.0 if p.get("extend_seconds") is None else as_float(p["extend_seconds"], "extend_seconds")
            if not 1 <= seconds <= 240:
                raise GeneratorInputError("extend_seconds must be 1..240")
            form.update(repainting_start=round(source_len, 3), repainting_end=round(source_len + seconds, 3))
        elif mode in ("add_part", "extract_stem"):
            track = str(p.get("track") or "")
            if track not in TRACK_NAMES:
                raise GeneratorInputError(f"track must be one of: {', '.join(TRACK_NAMES)}")
            form["track_name"] = track
            if mode == "add_part":
                form.update(repainting_start=0, repainting_end=-1)
        if mode in ("repaint", "extend") and p.get("repaint_strength") is not None:
            form["repaint_strength"] = as_float(p["repaint_strength"], "repaint_strength")

        # Reachability (and the base model for lego/extract) before queuing a job.
        try:
            self._health(timeout=3.0)
            if mode in BASE_ONLY:
                form["model"] = self._base_model()
                form.setdefault("inference_steps", 32)
        except httpx.HTTPError as e:
            raise GeneratorUnavailable(f"ACE-Step API not reachable at {self.url}: {e}") from e
        except GenerationFailed as e:
            raise GeneratorUnavailable(str(e)) from e

        request.count = 1
        request.prepared = {"form": form, "source": p.get("source"), "source_len": source_len,
                            "meta": {"prompt": prompt, "bpm": form.get("bpm"), "key": form.get("key_scale"),
                                     "track": form.get("track_name")}}
        return request

    def _base_model(self) -> str:
        with self._client(5.0) as c:
            inv = unwrap(c.get("/v1/model_inventory"))
        loaded = [m.get("name") for m in (inv or {}).get("models", []) if m.get("is_loaded")]
        wanted = _config.ACE_STEP_BASE_MODEL
        if wanted in loaded:
            return wanted
        base = [n for n in loaded if n and "base" in n]
        if base:
            return base[0]
        raise GeneratorUnavailable(
            f"Add part / Extract need the ACE-Step base model loaded (loaded: {', '.join(loaded) or 'none'}). "
            f"Start ACE-Step with ACESTEP_CONFIG_PATH2={wanted} (start_ace_step.bat does this)."
        )

    def run(self, request: GenerationRequest, ctx: Any) -> GenerationResult:
        prep = request.prepared
        report = ProgressReporter(ctx)
        tmp = Path(tempfile.mkdtemp(prefix="musica1_ace_"))
        try:
            report(0.0, "Preparing source audio" if prep["source"] else "Submitting")
            src = render_source(prep["source"], tmp) if prep["source"] else None
            report.check_cancel()
            task_id, position = self._submit(prep["form"], src)
            report(0.0, f"Queued in ACE-Step (position {position})" if position and position > 1 else "Starting")
            item = self._wait(task_id, report)
            path = self._download(item["file"], request.mode, prep["meta"]["prompt"] or prep["meta"]["track"])
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

        filename = rel(path)
        metas = item.get("metas") or {}
        meta = {"generator": self.id, "mode": request.mode, **{k: v for k, v in prep["meta"].items() if v},
                "seed": item.get("seed_value") or None, "model": item.get("dit_model") or None}
        if metas.get("duration"):
            meta["duration"] = metas["duration"]
        if request.mode == "extend":
            meta["extend_from"] = prep["source_len"]
        if request.mode == "repaint":
            meta["region"] = [prep["form"]["repainting_start"], prep["form"]["repainting_end"]]
        meta = {k: v for k, v in meta.items() if v is not None}
        publish_clip(filename, generator=self.id)
        report(1.0, "Done")
        return make_result([{"filename": filename, "midi": None, "meta": meta}], generator=self.id, mode=request.mode)

    def _submit(self, form: dict, src: Path | None) -> tuple[str, int | None]:
        try:
            with self._client(120.0) as c:
                if src is None:
                    resp = c.post("/release_task", json=form)
                else:
                    data = {k: (json.dumps(v) if isinstance(v, bool) else str(v)) for k, v in form.items()}
                    with open(src, "rb") as f:
                        resp = c.post("/release_task", data=data, files={"src_audio": (src.name, f, "audio/wav")})
        except httpx.HTTPError as e:
            raise GenerationFailed(f"ACE-Step not reachable: {e}") from e
        data = unwrap(resp)
        if not isinstance(data, dict) or not data.get("task_id"):
            raise GenerationFailed(f"ACE-Step returned no task id: {data!r}")
        return str(data["task_id"]), data.get("queue_position")

    def _query(self, c: httpx.Client, task_id: str) -> dict:
        data = unwrap(c.post("/query_result", json={"task_id_list": [task_id]}))
        if not isinstance(data, list) or not data:
            raise GenerationFailed(f"Unexpected /query_result payload: {data!r}")
        entry = data[0]
        try:
            items = json.loads(entry.get("result") or "[]")
        except (TypeError, ValueError):
            items = []
        return {"status": entry.get("status"), "items": items if isinstance(items, list) else [],
                "text": entry.get("progress_text") or ""}

    def _wait(self, task_id: str, report: ProgressReporter) -> dict:
        started = self.clock()
        failing_since = None
        draining_since = None
        with self._client(30.0) as c:
            while True:
                if report.ctx.cancelled() and draining_since is None:
                    # ACE has no cancel endpoint: keep the GPU slot until its task is over.
                    draining_since = self.clock()
                if draining_since is not None and self.clock() - draining_since > CANCEL_DRAIN_TIMEOUT:
                    raise GenerationCancelled("Cancelled")
                try:
                    q = self._query(c, task_id)
                    failing_since = None
                except (httpx.HTTPError, GenerationFailed) as e:
                    hard = isinstance(e, GenerationFailed) and getattr(e, "status", 0) < 500
                    now = self.clock()
                    failing_since = failing_since or now
                    if hard or now - failing_since > POLL_ERROR_GRACE:
                        if draining_since is not None:
                            # The user cancelled; a lost ACE doesn't make that an error.
                            raise GenerationCancelled("Cancelled") from e
                        if hard:
                            raise
                        raise GenerationFailed(f"Lost connection to ACE-Step: {e}") from e
                    report(report._last[0] if report._last else 0.0, "ACE-Step is busy, still waiting...")
                    time.sleep(self.poll_seconds)
                    continue
                items = q["items"]
                first = items[0] if items and isinstance(items[0], dict) else {}
                if draining_since is not None:
                    if q["status"] in (1, 2) or not items:   # finished, failed or unknown: GPU is free
                        raise GenerationCancelled("Cancelled")
                    report(report._last[0] if report._last else 0.0,
                           "Cancelling: waiting for ACE-Step to finish the current task")
                    time.sleep(self.poll_seconds)
                    continue
                if q["status"] == 1:
                    done = [i for i in items if isinstance(i, dict) and i.get("file")]
                    if not done:
                        raise GenerationFailed("ACE-Step finished without an audio file")
                    return done[0]
                if q["status"] == 2:
                    raise GenerationFailed(f"ACE-Step failed: {first.get('error') or q['text'] or 'unknown error'}")
                elapsed = self.clock() - started
                if not items and elapsed > UNKNOWN_TASK_TIMEOUT:
                    raise GenerationFailed("ACE-Step lost the task (was the server restarted?)")
                if elapsed > TASK_TIMEOUT:
                    raise GenerationFailed(f"ACE-Step task timed out after {TASK_TIMEOUT / 60:.0f} min")
                stage = first.get("stage") or "queued"
                progress = float(first.get("progress") or 0.0)
                msg = "Queued in ACE-Step" if stage == "queued" else f"ACE-Step: {stage}"
                report(min(progress, 0.99) * 0.95, msg)
                time.sleep(self.poll_seconds)

    def _download(self, file_url: str, mode: str, label: str | None) -> Path:
        folder = output_dir("ACE", OUT_FOLDERS[mode])
        ext = Path(httpx.URL(file_url).params.get("path", "") or file_url).suffix.lower() or ".wav"
        if ext not in (".wav", ".flac", ".mp3"):
            ext = ".wav"
        path = unique_path(folder, slug(label or mode), ext)
        part = path.with_suffix(path.suffix + ".part")
        try:
            with self._client(300.0) as c, c.stream("GET", file_url) as resp:
                if resp.status_code != 200:
                    raise GenerationFailed(f"Downloading the ACE-Step result failed: HTTP {resp.status_code}")
                with open(part, "wb") as f:
                    for chunk in resp.iter_bytes():
                        f.write(chunk)
            part.replace(path)
        except httpx.HTTPError as e:
            raise GenerationFailed(f"Downloading the ACE-Step result failed: {e}") from e
        finally:
            part.unlink(missing_ok=True)
        return path
