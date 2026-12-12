"""Registry of generation backends (see base.py for the interface).

``describe_all()`` backs ``GET /api/generators``. Availability checks are
cached for a few seconds so the Generate panel can poll cheaply, and a
generator whose check raises is reported unavailable instead of failing the
whole listing.
"""
from __future__ import annotations

import threading
import time

from composer.server.services.generators.base import (  # noqa: F401  (re-exported)
    CAPABILITIES,
    GenerationCancelled,
    GenerationFailed,
    GenerationRequest,
    GenerationResult,
    Generator,
    GeneratorError,
    GeneratorInputError,
    GeneratorUnavailable,
    check_mode,
    make_result,
)

HEALTH_TTL = 5.0

_lock = threading.Lock()
_generators: dict[str, Generator] = {}
_health: dict[str, tuple[float, tuple[bool, str]]] = {}
_defaults_loaded = False


def register(gen: Generator) -> Generator:
    """Add or replace a generator (same id). Built-ins load first, so this always wins."""
    _ensure_defaults()
    unknown = set(gen.capabilities) - CAPABILITIES
    if unknown:
        raise ValueError(f"{gen.id}: unknown capabilities {sorted(unknown)}")
    with _lock:
        _generators[gen.id] = gen
        _health.pop(gen.id, None)
    return gen


def unregister(gen_id: str) -> None:
    with _lock:
        _generators.pop(gen_id, None)
        _health.pop(gen_id, None)


# Re-entrant: register() calls _ensure_defaults(), and register_defaults() calls register().
_defaults_lock = threading.RLock()
_defaults_loading = False


def _ensure_defaults() -> None:
    """Register the built-in generators once. Concurrent first requests wait for it (the
    flag used to be set before registering, so a second request saw an empty registry)."""
    global _defaults_loaded, _defaults_loading
    if _defaults_loaded:
        return
    with _defaults_lock:
        if _defaults_loaded or _defaults_loading:  # loading: re-entered from register()
            return
        _defaults_loading = True
        try:
            from composer.server.services.generators.defaults import register_defaults
            register_defaults()
            _defaults_loaded = True
        finally:
            _defaults_loading = False


def all_generators() -> list[Generator]:
    _ensure_defaults()
    with _lock:
        return list(_generators.values())


def get(gen_id: str) -> Generator | None:
    _ensure_defaults()
    with _lock:
        return _generators.get(gen_id)


def availability(gen: Generator, *, fresh: bool = False) -> tuple[bool, str]:
    now = time.monotonic()
    with _lock:
        cached = _health.get(gen.id)
    if cached and not fresh and now - cached[0] < HEALTH_TTL:
        return cached[1]
    try:
        ok, reason = gen.available()
    except Exception as e:  # a broken health check must not break the listing
        ok, reason = False, f"Health check failed: {e}"
    with _lock:
        _health[gen.id] = (now, (bool(ok), reason or ""))
    return bool(ok), reason or ""


def invalidate_health(gen_id: str | None = None) -> None:
    with _lock:
        if gen_id is None:
            _health.clear()
        else:
            _health.pop(gen_id, None)


def describe(gen: Generator, *, fresh: bool = False) -> dict:
    ok, reason = availability(gen, fresh=fresh)
    try:
        schema = gen.params_schema()
    except Exception as e:
        schema, ok, reason = {"type": "object", "properties": {}}, False, f"Schema unavailable: {e}"
    return {
        "id": gen.id,
        "name": gen.name,
        "capabilities": sorted(gen.capabilities),
        "available": ok,
        "reason": reason,
        "params_schema": schema,
    }


def describe_all(*, fresh: bool = False) -> list[dict]:
    return [describe(g, fresh=fresh) for g in all_generators()]
