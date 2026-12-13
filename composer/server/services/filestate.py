"""Per-file state that follows a clip through delete, restore and import.

Musica1 keeps a few facts per clip path outside the audio file: the star
(library/favorites.json), a manual key (analysis/overrides.json) and what a generator
reported (analysis/generated.json). Each store registers here with ``take`` (remove
and return the entry of a path) and ``put`` (set it). All of them change under one
lock, so a delete and a star click can't interleave.

- Deleting a take moves its entries into the trash folder (``take_all``), so a new file
  that later gets the same name (an import, a generation) starts clean.
- Restoring it puts them back (``put_all``).
"""
from __future__ import annotations

import threading
from typing import Any, Callable

LOCK = threading.RLock()

_stores: dict[str, tuple[Callable[[str], Any], Callable[[str, Any], None]]] = {}


def register(name: str, take: Callable[[str], Any], put: Callable[[str, Any], None]) -> None:
    """``take(path)`` removes and returns the path's entry (None if it has none);
    ``put(path, value)`` sets it. Both are called with LOCK held."""
    _stores[name] = (take, put)


def take_all(path: str) -> dict[str, Any]:
    """Remove the path's entries from every store; returns {store: value} of those it had."""
    out = {}
    with LOCK:
        for name, (take, _) in _stores.items():
            value = take(path)
            if value is not None:
                out[name] = value
    return out


def put_all(path: str, state: dict[str, Any]) -> None:
    """Give the path back the entries ``take_all`` returned (unknown stores are ignored)."""
    with LOCK:
        for name, value in (state or {}).items():
            if name in _stores and value is not None:
                _stores[name][1](path, value)
