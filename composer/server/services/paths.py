"""Path safety helpers: every user-supplied name that touches disk goes through here."""
import re
from pathlib import Path, PurePosixPath

from fastapi import HTTPException

_DRIVE_RE = re.compile(r"^[A-Za-z]:")
_PROJECT_NAME_RE = re.compile(r"^[\w\- .]{1,64}$")
# Windows device names are reserved regardless of extension ("CON.json" opens the console).
_WINDOWS_RESERVED = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


def _reject(detail: str):
    raise HTTPException(status_code=400, detail=detail)


def normalize_rel_path(user_path: str) -> str:
    """Validate a user-supplied relative path and return it in POSIX form.

    Rejects empty paths, NUL bytes, absolute paths, drive letters, UNC paths and
    any ``..`` segment. Backslashes are treated as separators.
    """
    if not isinstance(user_path, str) or not user_path:
        _reject("Empty path")
    if "\x00" in user_path:
        _reject("Invalid path")
    p = user_path.replace("\\", "/")
    if p.startswith("/") or _DRIVE_RE.match(p):
        _reject("Absolute paths are not allowed")
    parts = [part for part in p.split("/") if part not in ("", ".")]
    if not parts:
        _reject("Empty path")
    if any(part == ".." for part in parts):
        _reject("Parent directory references are not allowed")
    if any(":" in part for part in parts):
        # Blocks NTFS alternate data streams (file.wav:stream) and stray drive specs.
        _reject("Invalid path")
    return str(PurePosixPath(*parts))


def safe_join(base: Path, user_path: str) -> Path:
    """Join ``user_path`` onto ``base``, guaranteeing the result stays inside ``base``.

    Raises HTTPException(400) for anything that could escape the base directory,
    including symlinks that resolve outside it.
    """
    rel = normalize_rel_path(user_path)
    base_resolved = Path(base).resolve()
    candidate = (base_resolved / rel).resolve()
    if not candidate.is_relative_to(base_resolved) or candidate == base_resolved:
        _reject("Path escapes the allowed directory")
    return candidate


def rel_posix(base: Path, path: Path) -> str:
    """Return ``path`` relative to ``base`` as a POSIX string (clip identifier, contract 1)."""
    return Path(path).resolve().relative_to(Path(base).resolve()).as_posix()


def is_windows_reserved(name: str) -> bool:
    """CON, NUL, COM1... (with any extension): names Windows maps to devices."""
    return name.split(".")[0].strip().upper() in _WINDOWS_RESERVED


def validate_project_name(name: str) -> str:
    """Whitelist project names: word chars, dash, space, dot; 1-64 chars; no leading dot."""
    if (
        not isinstance(name, str)
        or not _PROJECT_NAME_RE.fullmatch(name)
        or name.startswith(".")
        or name.endswith((".", " "))
        or is_windows_reserved(name)
    ):
        _reject("Invalid project name (allowed: letters, digits, _ - . and space; max 64; no leading dot)")
    return name
