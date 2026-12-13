"""Library culling: favourite (star) takes, and delete takes into a recoverable trash.

Favourites are kept server-side in <cache>/library/favorites.json (every browser and tab sees
the same stars); the clip list reports them as ``favorite: true``.

Deleting moves the WAV and its MIDI siblings (<stem>.mid, <stem>_basic_pitch.mid) to
``<generations>/.trash/<timestamp>/<same path>``: dot folders are never listed, and
``restore`` moves them back. Nothing is removed for good here.
"""
from __future__ import annotations

import json
import os
import time
from pathlib import Path

import composer.server.config as _config
from composer.server.services import analysis, filecache, filestate  # noqa: F401 (analysis registers its stores)
from composer.server.services.library import EXCLUDED_DIRS
from composer.server.services.paths import rel_posix, safe_join

TRASH_DIR = ".trash"
STATE_FILE = ".state.json"      # per trash folder: {clip path: {store: entry}} (filestate.py)
_lock = filestate.LOCK


class TakeError(ValueError):
    """Can't do that with this file; the message is for the user (HTTP 4xx)."""

    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


# ── Favourites ──────────────────────────────────────────────────────────────

def _favorites_path() -> Path:
    return Path(_config.CACHE_DIR) / "library" / "favorites.json"


def load_favorites() -> set[str]:
    try:
        data = json.loads(_favorites_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return set()
    return {f for f in data if isinstance(f, str)} if isinstance(data, list) else set()


def _save_favorites(favs: set[str]) -> None:
    filecache.atomic_write_bytes(_favorites_path(), json.dumps(sorted(favs), indent=1).encode("utf-8"))


def set_favorite(filename: str, favorite: bool) -> bool:
    with _lock:
        favs = load_favorites()
        (favs.add if favorite else favs.discard)(filename)
        _save_favorites(favs)
    return favorite


def _take_favorite(filename: str):
    favs = load_favorites()
    if filename not in favs:
        return None
    favs.discard(filename)
    _save_favorites(favs)
    return True


def _put_favorite(filename: str, value) -> None:
    if value:
        favs = load_favorites()
        favs.add(filename)
        _save_favorites(favs)


filestate.register("favorite", _take_favorite, _put_favorite)


def mark_favorites(clips: list[dict]) -> list[dict]:
    """Add ``favorite: true`` to starred clip-list items."""
    favs = load_favorites()
    for clip in clips:
        if clip["filename"] in favs:
            clip["favorite"] = True
    return clips


# ── Delete (to the trash) and restore ───────────────────────────────────────

def resolve_take(gen_dir: Path, filename: str) -> Path:
    path = safe_join(gen_dir, filename)  # 400 on traversal, absolute paths, drive letters...
    try:
        parts = Path(path.relative_to(Path(gen_dir).resolve())).parts
    except ValueError:
        parts = Path(filename.replace("\\", "/")).parts
    if parts and parts[0].lower() == TRASH_DIR:   # case-insensitive: Windows paths
        raise TakeError("That file is already in the trash")
    if any(p in EXCLUDED_DIRS for p in parts[:-1]):
        raise TakeError("Instrument sample folders (Keybed_Source, Sampler_Exports...) can't be deleted here")
    if path.suffix.lower() != ".wav":
        raise TakeError("Only audio clips (.wav) can be deleted here")
    if not path.is_file():
        raise TakeError("Clip not found", status=404)
    return path


def _siblings(wav: Path) -> list[Path]:
    """The WAV plus the MIDI files (and an ACE Music score) that belong to it."""
    out = [wav]
    for mid in (wav.with_suffix(".mid"), wav.with_name(f"{wav.stem}_basic_pitch.mid"), wav.with_suffix(".abc")):
        if mid.is_file():
            out.append(mid)
    return out


def projects_using(projects_dir: Path, filename: str) -> list[str]:
    """Saved projects with a clip that plays ``filename`` (they would show it as missing)."""
    used = []
    for f in sorted(Path(projects_dir).glob("*.json")):
        try:
            project = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        tracks = project.get("tracks") if isinstance(project, dict) else None
        for track in tracks if isinstance(tracks, list) else []:
            clips = track.get("clips") if isinstance(track, dict) else None
            if any(isinstance(c, dict) and (c.get("filename") or c.get("file")) == filename for c in clips or []):
                used.append(f.stem)
                break
    return used


def _move_all(pairs: list[tuple[Path, Path]]) -> None:
    """Move every (src, dest) or none: os.replace (same volume, never a copy); the WAV is
    the last pair, so a failure leaves the take where it was. Raises TakeError(409) when
    a file is in use (Windows refuses to move an open file: a preview, an analysis)."""
    done: list[tuple[Path, Path]] = []
    try:
        for src, dest in pairs:
            dest.parent.mkdir(parents=True, exist_ok=True)
            os.replace(src, dest)
            done.append((src, dest))
    except OSError as e:
        for src, dest in reversed(done):
            try:
                os.replace(dest, src)
            except OSError:
                pass
        raise TakeError(f"{Path(pairs[-1][0]).name} is in use right now (playing or being analysed): "
                        "try again in a moment", status=409) from e


def _read_state(folder: Path) -> dict:
    try:
        data = json.loads((folder / STATE_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def trash_clip(gen_dir: Path, filename: str) -> dict:
    """Move a clip (and its MIDI and score) into the trash, with its per-file state (star,
    manual key, generator facts). Returns {filename, trash, moved}."""
    gen_dir = Path(gen_dir)
    with _lock:   # resolve + move + state as one step: a second delete of the same take gets 404
        wav = resolve_take(gen_dir, filename)
        rel = rel_posix(gen_dir, wav)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        base = gen_dir / TRASH_DIR / stamp
        n = 2
        while (base / rel).exists():  # the same file twice in one second
            base = gen_dir / TRASH_DIR / f"{stamp}-{n}"
            n += 1
        files = _siblings(wav)
        pairs = [(src, base / rel_posix(gen_dir, src)) for src in files[1:] + files[:1]]   # WAV last
        _move_all(pairs)
        state = filestate.take_all(rel)
        if state:
            saved = _read_state(base)
            saved[rel] = state
            filecache.atomic_write_bytes(base / STATE_FILE, json.dumps(saved, indent=1).encode("utf-8"))
    return {"filename": rel, "trash": f"{base.name}/{rel}", "moved": [rel_posix(gen_dir, f) for f in files]}


def restore_clip(gen_dir: Path, trash: str) -> dict:
    """Move a trashed clip (and its MIDI and score) back where it was, with its per-file
    state. ``trash`` is what trash_clip returned."""
    gen_dir = Path(gen_dir)
    stamp, _, rel = str(trash).replace("\\", "/").partition("/")
    if not stamp or not rel or stamp.startswith("."):
        raise TakeError("Not a trash entry")
    trash_root = safe_join(gen_dir / TRASH_DIR, stamp)
    src = safe_join(trash_root, rel)
    if src.suffix.lower() != ".wav":
        raise TakeError("Only trashed audio clips (.wav) can be restored; their MIDI comes along")
    with _lock:
        if not src.is_file():
            raise TakeError("Not in the trash (any more)", status=404)
        target = safe_join(gen_dir, rel)
        if target.exists():
            raise TakeError(f"{rel} exists again; restore it by hand from {TRASH_DIR}/{stamp}", status=409)
        files = _siblings(src)
        pairs = [(s, gen_dir / rel_posix(trash_root, s)) for s in files[1:] + files[:1]]
        _move_all(pairs)
        saved = _read_state(trash_root)
        state = saved.pop(rel_posix(gen_dir, target), None)
        if state:
            filestate.put_all(rel_posix(gen_dir, target), state)
            if saved:
                filecache.atomic_write_bytes(trash_root / STATE_FILE, json.dumps(saved, indent=1).encode("utf-8"))
            else:
                (trash_root / STATE_FILE).unlink(missing_ok=True)
    return {"filename": rel, "restored": [rel_posix(gen_dir, gen_dir / rel_posix(trash_root, f)) for f in files]}
