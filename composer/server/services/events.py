"""In-process pub/sub for server-sent events (contract 4).

``publish(event)`` is safe to call from sync routes (threadpool) and async
code alike. Each event is a dict with a ``type`` field. Current types:
``clip_added``, ``clips_changed``, ``job_progress``, ``job_done``, ``job_error``.
"""
from __future__ import annotations

import asyncio
import json
import logging
import threading
from contextlib import asynccontextmanager
from typing import AsyncIterator

log = logging.getLogger(__name__)

KEEPALIVE_SECONDS = 15.0
QUEUE_SIZE = 100

_lock = threading.Lock()
_subscribers: list[tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = []
_listeners: list = []


def _put(queue: asyncio.Queue, event: dict) -> None:
    if queue.full():  # slow consumer: drop the oldest event rather than block publishers
        try:
            queue.get_nowait()
        except asyncio.QueueEmpty:
            pass
    queue.put_nowait(event)


def add_listener(fn) -> None:
    """Call ``fn(event)`` synchronously for every published event (in-process hooks,
    e.g. background analysis of new clips). ``fn`` must be quick and must not raise."""
    with _lock:
        _listeners.append(fn)


def remove_listener(fn) -> None:
    with _lock:
        if fn in _listeners:
            _listeners.remove(fn)


def publish(event: dict) -> None:
    """Deliver ``event`` to every current subscriber."""
    if "type" not in event:
        raise ValueError("event needs a 'type'")
    with _lock:
        subscribers = list(_subscribers)
        listeners = list(_listeners)
    for fn in listeners:
        try:
            fn(event)
        except Exception:  # a broken hook must not break publishers, but it is logged
            log.exception("event listener %r failed on %s", fn, event.get("type"))
    for loop, queue in subscribers:
        try:
            loop.call_soon_threadsafe(_put, queue, event)
        except RuntimeError:  # loop already closed
            pass


def subscriber_count() -> int:
    with _lock:
        return len(_subscribers)


@asynccontextmanager
async def subscribe() -> AsyncIterator[asyncio.Queue]:
    entry = (asyncio.get_running_loop(), asyncio.Queue(maxsize=QUEUE_SIZE))
    with _lock:
        _subscribers.append(entry)
    try:
        yield entry[1]
    finally:
        with _lock:
            _subscribers.remove(entry)


def format_sse(event: dict) -> str:
    """Unnamed SSE message, so ``EventSource.onmessage`` gets every type; dispatch on ``data.type``."""
    return f"data: {json.dumps(event, separators=(',', ':'))}\n\n"


async def event_stream(queue: asyncio.Queue, keepalive: float = KEEPALIVE_SECONDS) -> AsyncIterator[str]:
    yield "retry: 3000\n\n"
    while True:
        try:
            event = await asyncio.wait_for(queue.get(), timeout=keepalive)
        except asyncio.TimeoutError:
            yield ": keepalive\n\n"
            continue
        yield format_sse(event)
