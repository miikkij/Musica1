"""Version identity of the running backend (GET /api/health, diagnostics, startup log).

The version is pyproject.toml's (the source of truth in a checkout; the installed package
metadata can lag behind until the next `uv sync`). The build is the git commit the server
started from, when it runs from a checkout. Tags and releases stay the owner's.
"""
from __future__ import annotations

import functools
import importlib.metadata
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


@functools.lru_cache(maxsize=1)
def version() -> str:
    try:
        text = (ROOT / "pyproject.toml").read_text(encoding="utf-8")
        m = re.search(r'^\[project\][^\[]*?^version\s*=\s*"([^"]+)"', text, re.M | re.S)
        if m:
            return m.group(1)
    except OSError:
        pass
    try:
        return importlib.metadata.version("musica1")
    except importlib.metadata.PackageNotFoundError:
        return "unknown"


@functools.lru_cache(maxsize=1)
def build() -> str:
    """Short git commit of the checkout ('' when not a checkout or git is missing)."""
    try:
        out = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True,
            text=True, timeout=5, check=False,
        )
        return out.stdout.strip() if out.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        return ""
