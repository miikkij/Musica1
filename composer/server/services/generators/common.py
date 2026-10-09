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
