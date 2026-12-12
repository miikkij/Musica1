"""Helpers shared by generators: clip paths, output folders, events, progress."""
from __future__ import annotations

import re
import time
from pathlib import Path
from typing import Any

import composer.server.config as _config
from composer.server.services import events
from composer.server.services.generators.base import GenerationCancelled, GeneratorInputError
from composer.server.services.paths import rel_posix, safe_join


def as_float(value: Any, name: str) -> float:
    """A finite number from JSON (number or numeric string); anything else is a 422."""
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise GeneratorInputError(f"{name} must be a number")
    try:
        number = float(value)
    except ValueError:
        raise GeneratorInputError(f"{name} must be a number, not {value!r}") from None
    if number != number or number in (float("inf"), float("-inf")):
        raise GeneratorInputError(f"{name} must be a finite number")
    return number


def as_int(value: Any, name: str) -> int:
    """A whole number (1, 1.0, "1"); 1.5 or "abc" is a 422."""
    number = as_float(value, name)
    if not number.is_integer():
        raise GeneratorInputError(f"{name} must be a whole number")
    return int(number)


def resolve_clip(rel_path: str) -> Path:
    """Absolute path of an existing clip (contract 1 id). 400 on unsafe paths, 422 if missing."""
    path = safe_join(_config.GENERATIONS_DIR, rel_path)
    if not path.is_file():
        raise GeneratorInputError(f"Clip not found: {rel_path}")
    return path


def output_dir(*parts: str) -> Path:
    """Create and return a folder under the generations root, e.g. output_dir("ACE", "song")."""
    path = Path(_config.GENERATIONS_DIR, *parts)
    path.mkdir(parents=True, exist_ok=True)
    return path


def rel(path: Path) -> str:
    return rel_posix(_config.GENERATIONS_DIR, path)


_SLUG_RE = re.compile(r"[^A-Za-z0-9]+")


def slug(text: str, limit: int = 40) -> str:
    """Filesystem-safe fragment of a prompt for output names."""
    s = _SLUG_RE.sub("_", text or "").strip("_").lower()
    return (s[:limit].rstrip("_")) or "clip"


def unique_path(folder: Path, stem: str, ext: str = ".wav") -> Path:
    stamp = time.strftime("%Y%m%d_%H%M%S")
    candidate = folder / f"{stamp}_{stem}{ext}"
    n = 2
    while candidate.exists():
        candidate = folder / f"{stamp}_{stem}_{n}{ext}"
        n += 1
    return candidate


def publish_clip(filename: str, *, generator: str, midi: str | None = None, **extra: Any) -> None:
    events.publish({"type": "clip_added", "filename": filename, "source": "composer",
                    "generator": generator, "midi": midi, **extra})


MAX_SOURCE_SECONDS = 600.0


def check_source(source: Any) -> float:
    """Validate a generator ``source`` and return its length in seconds.

    ``{"clip": "Loops/x.wav"}`` uses a clip file as is; ``{"project": {...}, "start": s,
    "end": e}`` renders that range of an arrangement (contract 2 gain law), e.g. one
    clip as placed on the timeline, or a region of the whole mix.
    """
    import soundfile as sf

    if not isinstance(source, dict):
        raise GeneratorInputError("source must be {clip} or {project, start, end}")
    if source.get("clip"):
        path = resolve_clip(str(source["clip"]))
        try:
            info = sf.info(str(path))
        except Exception as e:
            raise GeneratorInputError(f"Can't read {source['clip']}: {e}") from e
        length = info.frames / info.samplerate
    elif isinstance(source.get("project"), dict):
        if "end" not in source:
            raise GeneratorInputError("source needs numeric start and end (seconds)")
        # as_float rejects NaN/inf, which would pass every comparison below
        start, end = as_float(source.get("start", 0), "source start"), as_float(source["end"], "source end")
        if start < 0 or end <= start:
            raise GeneratorInputError("source end must be after start")
        tracks = source["project"].get("tracks") or []
        if not isinstance(tracks, list):
            raise GeneratorInputError("source project tracks must be a list")
        for track in tracks:
            if track is None:
                continue
            clips = track.get("clips") if isinstance(track, dict) else None
            if not isinstance(track, dict) or not isinstance(clips or [], list):
                raise GeneratorInputError("source project tracks must be objects with a clips list")
            for clip in clips or []:
                if not isinstance(clip, dict):
                    raise GeneratorInputError("source project clips must be objects")
                if clip.get("filename"):
                    resolve_clip(str(clip["filename"]))
        length = end - start
    else:
        raise GeneratorInputError("source must be {clip} or {project, start, end}")
    if length > MAX_SOURCE_SECONDS:
        raise GeneratorInputError(f"source is {length:.0f} s; the limit is {MAX_SOURCE_SECONDS:.0f} s")
    if length < 1.0:
        raise GeneratorInputError("source is shorter than 1 s")
    return length


def render_source(source: dict, folder: Path) -> Path:
    """Write the source audio to a WAV in ``folder`` (a temp dir) and return its path."""
    import soundfile as sf

    from composer.server.services.audio import mix_down

    if source.get("clip"):
        return resolve_clip(str(source["clip"]))
    # Only the region is rendered, however long the arrangement is.
    mix = mix_down(source["project"], _config.GENERATIONS_DIR,
                   start=float(source.get("start", 0)), end=float(source["end"]))
    path = folder / "source.wav"
    sf.write(str(path), mix.audio, mix.sample_rate, subtype="PCM_16")
    return path


class ProgressReporter:
    """Forward progress to a JobContext only when it changes (avoids flooding the SSE channel)."""

    def __init__(self, ctx: Any, *, min_step: float = 0.01):
        self.ctx = ctx
        self.min_step = min_step
        self._last: tuple[float, str] | None = None

    def __call__(self, p: float, msg: str = "") -> None:
        p = max(0.0, min(1.0, float(p)))
        if self._last is not None:
            last_p, last_msg = self._last
            if msg == last_msg and abs(p - last_p) < self.min_step:
                return
        self._last = (p, msg)
        self.ctx.progress(p, msg)

    def check_cancel(self) -> None:
        if self.ctx.cancelled():
            raise GenerationCancelled("Cancelled")
