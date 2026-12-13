"""Bounce: render part of an arrangement into a new clip under Bounced/.

The page sends a project spec (one track as heard, the selected clips at unity, or the
audible mix of a region; model/regionai.js builds them) and a time range. The render is the
contract-2 mix of that range, **not limited** and written as 32-bit float, so a bounce
sounds exactly like what it replaces and keeps any headroom over 0 dBFS. Names never
overwrite (importer.reserved_path), the write is atomic, and the new clip is announced
with clip_added (source "bounce").
"""
from __future__ import annotations

from pathlib import Path

from composer.server.services import importer
from composer.server.services.audio import MAX_RENDER_SECONDS, MissingClipsError, RenderTooLongError, mix_down
from composer.server.services.filecache import write_audio_atomic

FOLDER = "Bounced"


class BounceRejected(ValueError):
    pass


def bounce(gen_dir: Path, project: dict, start: float, end: float, name: str) -> dict:
    """Render [start, end) of ``project`` to Bounced/<name>.wav. Returns {filename, duration, sampleRate}."""
    if not isinstance(project, dict) or not isinstance(project.get("tracks"), list):
        raise BounceRejected("project must be an object with tracks")
    if not (end > start >= 0):
        raise BounceRejected("end must be after start")
    if end - start > MAX_RENDER_SECONDS:
        raise BounceRejected(f"A bounce is limited to {MAX_RENDER_SECONDS / 60:.0f} min")
    try:
        mix = mix_down(project, gen_dir, start=start, end=end, limit=False)
    except (MissingClipsError, RenderTooLongError) as e:
        raise BounceRejected(str(e)) from e
    if len(mix.audio) == 0:
        raise BounceRejected("The range is empty")
    folder = Path(gen_dir) / FOLDER
    folder.mkdir(parents=True, exist_ok=True)
    with importer.reserved_path(folder, importer.safe_stem(name or "bounce")) as target:
        write_audio_atomic(target, mix.audio, mix.sample_rate, subtype="FLOAT")
    return {
        "filename": f"{FOLDER}/{target.name}",
        "duration": round(len(mix.audio) / mix.sample_rate, 6),
        "sampleRate": mix.sample_rate,
    }
