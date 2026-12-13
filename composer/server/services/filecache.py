"""On-disk caches keyed by (resolved path, mtime, size), under ``config.CACHE_DIR``.

A changed or replaced file gets a new key, so stale entries are simply never read.
"""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
from pathlib import Path

import composer.server.config as _config


def file_key(path: Path) -> str:
    st = Path(path).stat()
    raw = f"{Path(path).resolve()}|{st.st_mtime_ns}|{st.st_size}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


def cache_path(kind: str, key: str, suffix: str) -> Path:
    return Path(_config.CACHE_DIR) / kind / f"{key}{suffix}"


def _atomic_write(target: Path, data: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=target.parent, prefix=".tmp-")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp, target)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def atomic_write_bytes(target: Path, data: bytes) -> None:
    """Write ``data`` to ``target`` via a unique temp file in the same folder and os.replace."""
    _atomic_write(Path(target), data)


def write_audio_atomic(target: Path, data, sample_rate: int, subtype: str = "FLOAT") -> None:
    """Write a WAV so readers never see a half-written file: a temp file in the same folder
    (a dot name, which the library scan skips), then os.replace. Used for every derived file
    (stretch, stems) whose existence and mtime count as a cache hit."""
    import soundfile as sf
    target = Path(target)
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=target.parent, prefix=".tmp-", suffix=".wav")
    os.close(fd)
    try:
        sf.write(tmp, data, sample_rate, subtype=subtype, format="WAV")
        os.replace(tmp, target)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def read_json(kind: str, key: str) -> dict | None:
    try:
        with open(cache_path(kind, key, ".json"), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def write_json(kind: str, key: str, value: dict) -> None:
    _atomic_write(cache_path(kind, key, ".json"), json.dumps(value, separators=(",", ":")).encode("utf-8"))


def read_bytes(kind: str, key: str, suffix: str) -> bytes | None:
    try:
        return cache_path(kind, key, suffix).read_bytes()
    except OSError:
        return None


def write_bytes(kind: str, key: str, suffix: str, data: bytes) -> None:
    _atomic_write(cache_path(kind, key, suffix), data)


# ── Derived files (stretched clips, stems) ──────────────────────────────────
# A derived file is fresh when it was made from the source as it is now. Comparing
# mtimes isn't enough: moving a file (trash, restore) keeps its mtime, so another file
# at the same path could look older than an output made from a different source. Each
# output records the source's key (path + mtime_ns + size) in the cache instead.

def _derived_key(out: Path) -> str:
    return hashlib.sha1(str(Path(out).resolve()).encode("utf-8")).hexdigest()


def record_derived(out: Path, src: Path) -> None:
    """Note that ``out`` was just made from ``src`` as it is now."""
    write_json("derived", _derived_key(out), {"source": file_key(src)})


def derived_fresh(out: Path, src: Path) -> bool:
    """``out`` exists and was made from ``src`` as it is now. An output from before this
    record existed counts as fresh when it is newer than its source (the old rule)."""
    out, src = Path(out), Path(src)
    if not out.is_file():
        return False
    try:
        value = json.loads(cache_path("derived", _derived_key(out), ".json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        value = None
    if isinstance(value, dict) and "source" in value:
        return value["source"] == file_key(src)
    return out.stat().st_mtime >= src.stat().st_mtime
