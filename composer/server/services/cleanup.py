"""Disk cleanup: the trash, derived files no project uses, and the cache.

- The trash (``<generations>/.trash``) is emptied only on request (the command palette)
  or, when ``trash_keep_days`` is set, for entries older than that at startup. Deleting
  takes never removes anything for good by itself.
- Derived files (``Stretched/``, ``Stems/``) that no saved project and not the open
  project use are moved to the trash, never deleted, so a mistake can be undone.
- The cache (``.musica1_cache``) only holds files Musica1 can make again (analysis,
  peaks, derived-file records); its hashed files are swept by age and a size cap at
  startup. The per-file stores next to them (favorites, overrides, generated) stay.
"""
from __future__ import annotations

import json
import logging
import re
import shutil
import threading
import time
from pathlib import Path

import composer.server.config as _config
from composer.server.services import takes
from composer.server.services.paths import rel_posix

log = logging.getLogger(__name__)

DERIVED_DIRS = ("Stretched", "Stems", "MIDI")
CACHE_MAX_BYTES = 512 * 1024 * 1024
CACHE_MAX_AGE_DAYS = 180
_HASHED = re.compile(r"^[0-9a-f]{40}\.[A-Za-z0-9]+$")


def _size(path: Path) -> int:
    if path.is_file():
        return path.stat().st_size
    return sum(f.stat().st_size for f in path.rglob("*") if f.is_file())


# ── Trash ───────────────────────────────────────────────────────────────────

def _trash_entries(gen_dir: Path) -> list[Path]:
    root = Path(gen_dir) / takes.TRASH_DIR
    return sorted(p for p in root.iterdir() if p.is_dir()) if root.is_dir() else []


def trash_summary(gen_dir: Path) -> dict:
    """{entries, files, bytes, oldest (folder name) | None}."""
    entries = _trash_entries(gen_dir)
    files = [f for e in entries for f in e.rglob("*") if f.is_file() and f.name != takes.STATE_FILE]
    return {"entries": len(entries), "files": len(files), "bytes": sum(f.stat().st_size for f in files),
            "oldest": entries[0].name if entries else None}


def empty_trash(gen_dir: Path, older_than_days: float | None = None) -> dict:
    """Remove trash entries for good (all, or those older than ``older_than_days``).
    Returns {removed, bytes, failed}: an entry with a file in use stays for next time."""
    removed = freed = failed = 0
    cutoff = time.time() - older_than_days * 86400 if older_than_days else None
    with takes._lock:   # not while a delete or restore moves files in or out
        for entry in _trash_entries(gen_dir):
            if cutoff is not None and entry.stat().st_mtime > cutoff:
                continue
            size = _size(entry)
            shutil.rmtree(entry, ignore_errors=True)
            if entry.exists():
                failed += 1
                continue
            removed += 1
            freed += size
    return {"removed": removed, "bytes": freed, "failed": failed}


# ── Derived files no project uses ───────────────────────────────────────────

def files_in_projects(projects_dir: Path) -> set[str]:
    """Every clip file a saved project plays, plus what derived clips were made from."""
    used: set[str] = set()
    for f in Path(projects_dir).glob("*.json"):
        try:
            project = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        for track in (project.get("tracks") if isinstance(project, dict) else None) or []:
            if not isinstance(track, dict):
                continue
            # The main lane and the take lanes (track.takes) both keep their files.
            lanes = [track.get("clips") or []] + [t.get("clips") or [] for t in (track.get("takes") or []) if isinstance(t, dict)]
            for clip in (c for lane in lanes if isinstance(lane, list) for c in lane):
                if not isinstance(clip, dict):
                    continue
                for name in (clip.get("filename"), clip.get("file")):
                    if isinstance(name, str):
                        used.add(name.replace("\\", "/"))
    return used


def unused_derived(gen_dir: Path, projects_dir: Path, keep: set[str] | None = None) -> list[dict]:
    """Derived WAVs that no saved project and none of ``keep`` (the open project's files)
    use: [{filename, bytes}], biggest first."""
    gen_dir = Path(gen_dir)
    used = files_in_projects(projects_dir) | {k.replace("\\", "/") for k in keep or ()}
    out = []
    for top in DERIVED_DIRS:
        folder = gen_dir / top
        if not folder.is_dir():
            continue
        for wav in folder.rglob("*.wav"):
            rel = rel_posix(gen_dir, wav)
            if wav.name.startswith(".") or any(p.startswith(".") for p in Path(rel).parts) or rel in used:
                continue
            out.append({"filename": rel, "bytes": wav.stat().st_size})
    return sorted(out, key=lambda f: -f["bytes"])


def trash_unused_derived(gen_dir: Path, projects_dir: Path, keep: set[str] | None = None) -> dict:
    """Move the unused derived files to the trash (Undo-able like any delete).
    Returns {moved: [filename], bytes, skipped: [filename] (in use right now)}."""
    moved, skipped, freed = [], [], 0
    for item in unused_derived(gen_dir, projects_dir, keep):
        try:
            takes.trash_clip(gen_dir, item["filename"])
        except takes.TakeError:
            skipped.append(item["filename"])
            continue
        moved.append(item["filename"])
        freed += item["bytes"]
    return {"moved": moved, "bytes": freed, "skipped": skipped}


# ── Cache ───────────────────────────────────────────────────────────────────

def sweep_cache(cache_dir: Path | None = None, *, max_bytes: int = CACHE_MAX_BYTES,
                max_age_days: float = CACHE_MAX_AGE_DAYS) -> dict:
    """Delete cached files Musica1 can make again: those untouched for ``max_age_days``,
    then the oldest until the cache is under ``max_bytes``. Only hashed names
    (<sha1>.<ext>) one folder down; favorites/overrides/generated are never touched."""
    root = Path(cache_dir or _config.CACHE_DIR)
    files = [f for kind in root.iterdir() if kind.is_dir() for f in kind.iterdir()
             if f.is_file() and _HASHED.match(f.name)] if root.is_dir() else []
    stats = sorted(((f.stat().st_mtime, f.stat().st_size, f) for f in files), key=lambda t: t[0])
    cutoff = time.time() - max_age_days * 86400
    total = sum(size for _, size, _ in stats)
    removed = freed = 0
    for mtime, size, f in stats:
        if mtime >= cutoff and total <= max_bytes:
            break
        try:
            f.unlink()
        except OSError:
            continue
        removed += 1
        freed += size
        total -= size
    return {"removed": removed, "bytes": freed, "remaining": total}


def startup(gen_dir: Path | None = None) -> threading.Thread:
    """Run the startup cleanup in the background: the cache sweep, and the trash entries
    older than ``trash_keep_days`` when that is set (0 = keep the trash until emptied)."""
    def work():
        try:
            result = sweep_cache()
            if result["removed"]:
                log.info("cache sweep removed %d files (%.1f MB)", result["removed"], result["bytes"] / 1e6)
            days = _config.TRASH_KEEP_DAYS
            if days > 0:
                result = empty_trash(gen_dir or _config.GENERATIONS_DIR, older_than_days=days)
                if result["removed"]:
                    log.info("emptied %d trash entries older than %g days", result["removed"], days)
        except Exception:   # noqa: BLE001 - cleanup must never stop the server
            log.warning("startup cleanup failed", exc_info=True)

    thread = threading.Thread(target=work, name="musica1-cleanup", daemon=True)
    thread.start()
    return thread
