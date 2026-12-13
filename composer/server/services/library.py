"""Clip library: recursive scan of the generations folder (contract 1).

Clip identifiers are POSIX paths relative to the generations root, such as
``Loops/foo.wav`` or ``bar.wav``.
"""
from __future__ import annotations

import asyncio
import glob
import logging
import os
from pathlib import Path

import soundfile as sf

from composer.server.services import events

AUDIO_EXTENSIONS = {".wav"}
# Keybed instrument internals: hundreds of per-note samples that would flood the
# library. They are still servable by path; they just aren't listed.
# MIDI/: renders of MIDI clips (services/synth.py), played by their clips, not library items.
EXCLUDED_DIRS = {"Keybed_Source", "Layered_Keybed_Source", "Sampler_Exports", "MIDI"}

POLL_SECONDS = 2.0

log = logging.getLogger(__name__)

# One entry per clip path: (mtime_ns, size, info). Keyed by path alone, so a file that
# changes replaces its entry instead of adding one (the dict used to grow forever).
_meta_cache: dict[str, tuple[int, int, dict]] = {}


def iter_audio_files(gen_dir: Path):
    """Audio files under ``gen_dir``. Excluded and dot folders are pruned before descending
    (the scan runs every 2 s while the library is open), and dot files such as the
    ``.tmp-*`` files of an atomic write in progress are skipped."""
    if not gen_dir.is_dir():
        return
    for root, dirs, files in os.walk(gen_dir):
        dirs[:] = [d for d in dirs if d not in EXCLUDED_DIRS and not d.startswith(".")]
        for name in files:
            if name.startswith(".") or os.path.splitext(name)[1].lower() not in AUDIO_EXTENSIONS:
                continue
            yield Path(root) / name


def find_midi(wav: Path) -> Path | None:
    for candidate in (wav.with_suffix(".mid"), wav.with_name(f"{wav.stem}_basic_pitch.mid")):
        if candidate.is_file():
            return candidate
    return None


def clip_info(gen_dir: Path, path: Path) -> dict | None:
    try:
        stat = path.stat()
    except OSError:
        return None
    rel = path.relative_to(gen_dir).as_posix()
    entry = _meta_cache.get(rel)
    if entry is not None and entry[:2] == (stat.st_mtime_ns, stat.st_size):
        cached = entry[2]
    else:
        try:
            info = sf.info(str(path))
        except Exception:
            return None
        cached = {"duration": round(info.frames / info.samplerate, 3), "sampleRate": info.samplerate}
        _meta_cache[rel] = (stat.st_mtime_ns, stat.st_size, cached)
    folder = Path(rel).parent.as_posix()
    midi = find_midi(path)
    return {
        "filename": rel,
        "name": path.stem,
        "folder": "" if folder == "." else folder,
        "duration": cached["duration"],
        "sampleRate": cached["sampleRate"],
        "modified": stat.st_mtime,
        "midi": midi.relative_to(gen_dir).as_posix() if midi else None,
        # Pre-contract fields, kept so existing UI code keeps working.
        "file_size": stat.st_size,
        "created_at": stat.st_mtime,
    }


def list_clips(gen_dir: Path) -> list[dict]:
    gen_dir = Path(gen_dir)
    clips = [info for p in iter_audio_files(gen_dir) if (info := clip_info(gen_dir, p))]
    clips.sort(key=lambda c: c["filename"].lower())
    return clips


def snapshot(gen_dir: Path) -> dict[str, int]:
    """Cheap change detector: relative path -> mtime_ns."""
    gen_dir = Path(gen_dir)
    result = {}
    for p in iter_audio_files(gen_dir):
        try:
            result[p.relative_to(gen_dir).as_posix()] = p.stat().st_mtime_ns
        except OSError:
            pass
    return result


# ── Watcher: emits clips_changed while anyone is listening ──────────────────

_watcher: asyncio.Task | None = None


async def _watch(get_dir, interval: float) -> None:
    previous = await asyncio.to_thread(snapshot, get_dir())
    while events.subscriber_count() > 0:
        await asyncio.sleep(interval)
        try:
            current = await asyncio.to_thread(snapshot, get_dir())
        except Exception:
            # One failed scan (a folder vanishing mid-walk, a permission error) must not
            # end live library updates for the rest of the session.
            log.exception("library scan failed; retrying")
            continue
        if current != previous:
            added = sorted(set(current) - set(previous))
            removed = sorted(set(previous) - set(current))
            events.publish({"type": "clips_changed", "added": added, "removed": removed})
            previous = current


def ensure_watcher(get_dir, interval: float = POLL_SECONDS) -> None:
    """Start the mtime poller on the running loop unless one is already active.

    ``get_dir`` is a callable so config changes (and test monkeypatching) apply.
    """
    global _watcher
    if _watcher is None or _watcher.done():
        _watcher = asyncio.get_running_loop().create_task(_watch(get_dir, interval))


def find_generated(gen_dir: Path, name: str) -> Path | None:
    """Locate a freshly generated file by basename: Loops/, One_Shots/, root, then anywhere (newest)."""
    for sub in ("Loops", "One_Shots", ""):
        candidate = gen_dir / sub / name
        if candidate.is_file():
            return candidate
    matches = [p for p in gen_dir.rglob(glob.escape(name)) if p.is_file()]
    return max(matches, key=lambda p: p.stat().st_mtime) if matches else None
