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
