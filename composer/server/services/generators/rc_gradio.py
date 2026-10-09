"""RC-stable-audio-tools Gradio app (Foundation-1 / 1.2, SAO) as a generator.

Built on gradio_proxy's name-based /generate client. Modes from upstream v1.4:
``loop``, ``oneshot`` and ``variations`` (N submissions with seed, seed+1...;
upstream's Batch tab has no API name, so it can't be called). ``init_audio``
is a modifier: any mode can take ``init_audio`` (a clip path) for style
transfer.

Upstream's generate_cond has no gr.Progress tracker, so progress during
sampling is an estimate from Gradio's ETA; queue position is exact.
"""
from __future__ import annotations

import math
import random
import time
from typing import Any

import httpx

import composer.server.config as _config
from composer.server.services import gradio_proxy as gp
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
    publish_clip,
    resolve_clip,
)

POLL_SECONDS = 0.5
TAKE_TIMEOUT = 20 * 60.0          # one take (queue + sampling); Gradio never answering = failure
CANCEL_DRAIN_TIMEOUT = 5 * 60.0   # after cancel, hold the GPU slot until Gradio finished the take
# Initial guess for the sampling time estimate (an RTX 4090 does ~0.08 s/step for
# Foundation-1.2); refined from every finished take.
DEFAULT_SECONDS_PER_STEP = 0.15
MAX_VARIATIONS = 8

NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

# Request keys -> canonical gradio_proxy names (most are identical).
PASS_THROUGH = (
    "prompt", "negative_prompt", "bars", "bpm", "key", "note", "scale", "seed", "steps",
    "cfg_scale", "sampler_type", "sigma_min", "sigma_max", "cfg_rescale", "preview_every",
    "oneshot_note_name", "oneshot_octave", "wetdry_dry", "wetdry_wet", "generate_midi",
    "generate_spectrogram", "init_noise_level",
)
EXTRA_KEYS = {"init_audio"}
INT_PARAMS = {"bars", "bpm", "seed", "steps", "preview_every"}
FLOAT_PARAMS = {"cfg_scale", "sigma_min", "sigma_max", "cfg_rescale", "init_noise_level"}


def _choices(name: str, fallback: list) -> list:
    """Live dropdown choices from Gradio when the schema is cached, else the v1.4 defaults."""
    for spec in gp.cached_schema() or []:
        if spec.name == name and spec.choices:
            if all(isinstance(v, int) for v in fallback):
                try:
                    return [int(c) for c in spec.choices]
                except ValueError:
                    return spec.choices
            return spec.choices
    return fallback


def progress_from_status(status: dict, elapsed: float, expected: float) -> tuple[float, str]:
    """Map a gradio_proxy status dict to (fraction 0..1 of one take, message)."""
    code = status.get("code") or ""
    rank = status.get("rank")
    size = status.get("queue_size")
    eta = status.get("eta")
    prog = status.get("progress") or {}
    if code in ("starting", "joining_queue", "in_queue", "queue_full") and rank is not None and rank > 0:
        msg = f"Queued: position {rank + 1}" + (f" of {size}" if size else "")
        if eta:
            msg += f", ~{int(eta)} s"
        return 0.0, msg
    if code in ("starting", "joining_queue"):
        return 0.0, "Starting"
    if prog.get("index") is not None and prog.get("length"):
        frac = prog["index"] / prog["length"]
        return min(frac, 0.99), prog.get("desc") or f"Generating {prog['index']}/{prog['length']}"
    # No progress tracker upstream: approach 95 % along the expected duration.
    frac = 0.95 * (1 - math.exp(-elapsed / max(expected, 1.0) * 2.5))
    left = max(0, int(expected - elapsed))
    return frac, f"Generating (~{left} s left)" if left else "Generating (finishing)"


class RCGradioGenerator:
    id = "rc_gradio"
    name = "Stable Audio (RC Gradio)"
    capabilities = frozenset({"loop", "oneshot", "variations", "init_audio"})

    def __init__(self, poll_seconds: float = POLL_SECONDS):
        self.poll_seconds = poll_seconds
        self.seconds_per_step = DEFAULT_SECONDS_PER_STEP

    # ── Discovery ──────────────────────────────────────────────────────────
    def available(self) -> tuple[bool, str]:
        url = _config.GRADIO_URL
        try:
            httpx.get(url.rstrip("/") + "/config", timeout=1.5)
        except httpx.HTTPError:
            return False, f"Gradio app not running at {url}. Start it with: uv run python run_gradio.py"
        try:
            gp.check_params(prompt="health check")
        except gp.GenerationError as e:
            return False, str(e)
        return True, ""

    def params_schema(self) -> dict:
        loopish = ["loop", "variations"]
        return {
            "type": "object",
            "required": ["prompt"],
            "properties": {
                "prompt": {"type": "string", "title": "Prompt", "x-widget": "prompt"},
                "bars": {"type": "integer", "title": "Bars", "enum": _choices("bars", [4, 8]), "default": 4,
                         "x-modes": loopish},
                # One-shots have no tempo, so the project BPM never blocks them.
                "bpm": {"type": "integer", "title": "BPM", "enum": _choices("bpm", [100, 110, 120, 128, 130, 140, 150]),
                        "default": 120, "x-project": "bpm", "x-modes": loopish},
                "key": {"type": "string", "title": "Key", "default": "C minor", "x-project": "key",
                        "x-modes": loopish},
                "oneshot_note_name": {"type": "string", "title": "Note", "enum": _choices("oneshot_note_name", NOTES),
                                      "default": "C", "x-modes": ["oneshot"]},
                "oneshot_octave": {"type": "string", "title": "Octave",
                                   "enum": _choices("oneshot_octave", [str(i) for i in range(8)]),
                                   "default": "4", "x-modes": ["oneshot"]},
                "count": {"type": "integer", "title": "Takes", "minimum": 2, "maximum": MAX_VARIATIONS, "default": 4,
                          "x-modes": ["variations"]},
                "generate_midi": {"type": "boolean", "title": "MIDI", "default": True,
                                  "description": "Also transcribe to MIDI (stored next to the WAV)"},
                "wetdry_wet": {"type": "boolean", "title": "Wet (FX tags)", "default": True, "x-advanced": True},
                "wetdry_dry": {"type": "boolean", "title": "Dry", "default": False, "x-advanced": True},
                "init_audio": {"type": "string", "title": "Style transfer from clip", "x-widget": "clip",
                               "description": "Clip used as init audio"},
                "init_noise_level": {"type": "number", "title": "Init noise", "minimum": 0.1, "maximum": 5.0,
                                     "default": 0.9, "x-advanced": True},
                # Sampler settings: edited in the Options dialog.
                "negative_prompt": {"type": "string", "default": "", "x-widget": "options"},
                "seed": {"type": "integer", "default": -1, "x-widget": "options"},
                "steps": {"type": "integer", "default": 100, "minimum": 1, "maximum": 500, "x-widget": "options"},
                "cfg_scale": {"type": "number", "default": 7.0, "x-widget": "options"},
                "sampler_type": {"type": "string", "default": "dpmpp-3m-sde",
                                 "enum": _choices("sampler_type", ["dpmpp-2m-sde", "dpmpp-3m-sde", "k-heun", "k-lms",
                                                                   "k-dpmpp-2s-ancestral", "k-dpm-2", "k-dpm-fast"]),
                                 "x-widget": "options"},
                "sigma_min": {"type": "number", "default": 0.03, "x-widget": "options"},
                "sigma_max": {"type": "number", "default": 500.0, "x-widget": "options"},
                "cfg_rescale": {"type": "number", "default": 0.0, "x-widget": "options"},
            },
        }

    # ── Request handling ──────────────────────────────────────────────────
    def prepare(self, request: GenerationRequest) -> GenerationRequest:
        mode = request.mode
        check_mode(self, mode)
        if mode == "init_audio":
            raise GeneratorInputError("init_audio is a modifier: pick loop, oneshot or variations and set init_audio")
        params = dict(request.params)
        params.pop("count", None)
        unknown = sorted(set(params) - set(PASS_THROUGH) - EXTRA_KEYS)
        if unknown:
            raise GeneratorInputError(f"Unknown parameter(s) for {self.name}: {', '.join(unknown)}")
        if not str(params.get("prompt") or "").strip():
            raise GeneratorInputError("prompt is required")

        gen = {k: v for k, v in params.items() if k in PASS_THROUGH and v is not None}
        for name in INT_PARAMS & gen.keys():
            gen[name] = as_int(gen[name], name)
        for name in FLOAT_PARAMS & gen.keys():
            gen[name] = as_float(gen[name], name)
        if mode == "oneshot":
            gen.update(sample_type_loop=False, sample_type_oneshot=True)
        else:
            gen.update(sample_type_loop=True, sample_type_oneshot=False)

        init = params.get("init_audio")
        if init:
            gen.update(init_audio_checkbox=True, init_audio_input=str(resolve_clip(init)))

        count = 1
        if mode == "variations":
            count = 4 if request.count is None else as_int(request.count, "count")
            if not 1 <= count <= MAX_VARIATIONS:
                raise GeneratorInputError(f"count must be 1..{MAX_VARIATIONS}")
            seed = gen.get("seed")
            seed = -1 if seed is None else seed          # 0 is a real seed, not "random"
            gen["seed"] = seed if seed >= 0 else random.randrange(0, 2**31 - count)

        try:
            ignored = gp.check_params(**gen)
        except gp.GenerationInputError as e:
            raise GeneratorInputError(str(e)) from e
        except gp.GenerationError as e:
            raise GeneratorUnavailable(
                f"Generation service not available — start the Gradio app ({e})" if e.unavailable else str(e)
            ) from e

        request.count = count
        request.prepared = {"gen": gen, "ignored": ignored}
        return request

    def run(self, request: GenerationRequest, ctx: Any) -> GenerationResult:
        gen = request.prepared["gen"]
        count = request.count
        report = ProgressReporter(ctx)
        group = f"var_{int(time.time())}_{gen.get('seed', 0)}" if request.mode == "variations" else None
        items = []
        steps = max(1, int(gen.get("steps", 100)))
        for i in range(count):
            params = dict(gen)
            if request.mode == "variations":
                params["seed"] = int(gen["seed"]) + i
            take = f"Take {i + 1}/{count}: " if count > 1 else ""
            result, seconds = self._run_one(params, report, i, count, take, self.seconds_per_step * steps)
            if seconds:
                self.seconds_per_step = 0.5 * self.seconds_per_step + 0.5 * seconds / steps
            meta = {"generator": self.id, "mode": request.mode, "prompt": gen.get("prompt"),
                    "bpm": gen.get("bpm"), "key": gen.get("key")}
            if "seed" in params and int(params["seed"]) >= 0:
                meta["seed"] = int(params["seed"])
            if group:
                meta.update(group=group, take=i + 1)
            if result.get("midi"):
                meta["midi"] = result["midi"]
            items.append({"filename": result["filename"], "midi": result.get("midi"), "meta": meta})
            publish_clip(result["filename"], generator=self.id, midi=result.get("midi"), group=group)
        report(1.0, "Done")
        return make_result(items, generator=self.id, mode=request.mode, group=group,
                           ignored=request.prepared.get("ignored", []))

    def _drain(self, job, report: ProgressReporter) -> None:
        """job.cancel() only drops queued work: a take Gradio already started keeps the
        GPU busy. Wait for it (bounded) so the next GPU job doesn't start on a busy GPU."""
        deadline = time.monotonic() + CANCEL_DRAIN_TIMEOUT
        while not job.done() and time.monotonic() < deadline:
            report(report._last[0] if report._last else 0.0, "Cancelling: waiting for Gradio to finish the current take")
            time.sleep(self.poll_seconds)

    def _run_one(self, params: dict, report: ProgressReporter, i: int, count: int, take: str,
                 expected: float) -> tuple[dict, float | None]:
        report.check_cancel()
        try:
            job = gp.submit_generation(**params)
        except gp.GenerationError as e:
            raise GenerationFailed(str(e)) from e
        started = None
        submitted = time.monotonic()
        while not job.done():
            if report.ctx.cancelled():
                job.cancel()
                self._drain(job, report)
                raise GenerationCancelled("Cancelled")
            if time.monotonic() - submitted > TAKE_TIMEOUT:
                job.cancel()
                raise GenerationFailed(f"Gradio didn't finish the take within {TAKE_TIMEOUT / 60:.0f} min (timed out)")
            try:
                status = job.status()
            except Exception:
                status = {}
            if status.get("code") in ("processing", "progress", "iterating") and started is None:
                started = time.monotonic()
                if status.get("eta"):
                    expected = float(status["eta"])
            elapsed = time.monotonic() - started if started else 0.0
            frac, msg = progress_from_status(status, elapsed, expected)
            report((i + frac) / count, take + msg)
            time.sleep(self.poll_seconds)
        try:
            result = job.result()
        except gp.GenerationError as e:
            raise GenerationFailed(str(e)) from e
        return result, (time.monotonic() - started if started else None)
