"""Background job runner shared by audio tools (Session 3) and generation (Session 4).

``submit(kind, fn)`` runs ``fn(ctx)`` on a thread pool and returns a :class:`Job`
right away. ``fn`` reports progress with ``ctx.progress(p, msg)``, polls
``ctx.cancelled()`` (or calls ``ctx.raise_if_cancelled()``) and returns a
JSON-serialisable dict that becomes ``job.result``.

Jobs submitted with ``gpu=True`` run one at a time on their own single-thread
executor, because the GPU is shared with the Gradio model (about 7 GB). Waiting GPU
jobs sit in that executor's queue, so they never occupy the CPU workers. A GPU job
that is cancelled should only return once the GPU is really free again (generators
wait for the external backend to finish the running take).

Every state change is published on the SSE channel (contract 4):

* ``job_progress``: queued, running, and progress updates
* ``job_done``: finished, payload carries ``result``
* ``job_error``: failed or cancelled, payload carries ``error`` (``state`` tells which)

Payload: ``{type, id, kind, state, progress, message, result | error}``.
"""
from __future__ import annotations

import logging
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field
from typing import Callable, Literal

from composer.server.services import events

log = logging.getLogger(__name__)

JobState = Literal["queued", "running", "done", "error", "cancelled"]
FINISHED: frozenset[str] = frozenset({"done", "error", "cancelled"})

MAX_WORKERS = 4
KEEP_FINISHED = 200  # finished jobs kept for GET /api/jobs
PROGRESS_MIN_INTERVAL = 0.1  # seconds between published progress events...
PROGRESS_MIN_STEP = 0.01  # ...unless progress moved at least this much or the message changed


class JobCancelled(Exception):
    """Raised by ``JobContext.raise_if_cancelled()``; ends the job as cancelled."""


@dataclass
class Job:
    id: str
    kind: str
    state: JobState = "queued"
    progress: float = 0.0  # 0..1
    message: str = ""
    result: dict | None = None
    error: str | None = None
    created: float = field(default_factory=time.time)
    cancel_requested: bool = False
    finished: float | None = None

    def to_dict(self) -> dict:
        return asdict(self)


class JobContext:
    """Handed to the job function: progress reporting and cancellation checks."""

    def __init__(self, job: Job):
        self._job = job
        self._last_publish = 0.0
        self._last_progress = -1.0

    @property
    def job_id(self) -> str:
        return self._job.id

    def progress(self, p: float, msg: str = "") -> None:
        p = min(1.0, max(0.0, float(p)))
        with _lock:
            job = self._job
            if job.state != "running":
                return
            changed_msg = bool(msg) and msg != job.message
            job.progress = p
            if msg:
                job.message = msg
        now = time.monotonic()
        if (changed_msg or p >= 1.0 or abs(p - self._last_progress) >= PROGRESS_MIN_STEP
                or now - self._last_publish >= PROGRESS_MIN_INTERVAL):
            self._last_publish = now
            self._last_progress = p
            _publish(job, "job_progress")

    def cancelled(self) -> bool:
        return self._job.cancel_requested

    def raise_if_cancelled(self) -> None:
        if self._job.cancel_requested:
            raise JobCancelled()


_lock = threading.Lock()
_jobs: dict[str, Job] = {}
_done_events: dict[str, threading.Event] = {}
_executor: ThreadPoolExecutor | None = None
_gpu_executor: ThreadPoolExecutor | None = None


def _get_executor(gpu: bool = False) -> ThreadPoolExecutor:
    global _executor, _gpu_executor
    with _lock:
        if gpu:
            if _gpu_executor is None:
                _gpu_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="musica1-gpu")
            return _gpu_executor
        if _executor is None:
            _executor = ThreadPoolExecutor(max_workers=MAX_WORKERS, thread_name_prefix="musica1-job")
        return _executor


def _payload(job: Job, event_type: str) -> dict:
    data = {"type": event_type, "id": job.id, "kind": job.kind, "state": job.state,
            "progress": job.progress, "message": job.message}
    if event_type == "job_done":
        data["result"] = job.result
    elif event_type == "job_error":
        data["error"] = job.error
    return data


def _publish(job: Job, event_type: str) -> None:
    try:
        events.publish(_payload(job, event_type))
    except Exception:  # never let a subscriber problem kill a job
        log.exception("publishing %s for job %s failed", event_type, job.id)


def _finish(job: Job, state: JobState, *, result: dict | None = None, error: str | None = None) -> None:
    with _lock:
        if job.state in FINISHED:
            return
        job.state = state
        job.finished = time.time()
        if state == "done":
            job.result = result
            job.progress = 1.0
        else:
            job.error = error
        done = _done_events.get(job.id)
        _prune_locked()
    _publish(job, "job_done" if state == "done" else "job_error")
    if done:
        done.set()


def _prune_locked() -> None:
    finished = [j for j in _jobs.values() if j.state in FINISHED]
    if len(finished) <= KEEP_FINISHED:
        return
    finished.sort(key=lambda j: j.finished or j.created)
    for job in finished[: len(finished) - KEEP_FINISHED]:
        _jobs.pop(job.id, None)
        _done_events.pop(job.id, None)


def _run(job: Job, fn: Callable[[JobContext], dict]) -> None:
    ctx = JobContext(job)
    try:
        with _lock:
            if job.state != "queued":  # cancelled while queued
                return
            job.state = "running"
        if job.cancel_requested:
            _finish(job, "cancelled", error="Cancelled")
            return
        _publish(job, "job_progress")
        result = fn(ctx)
        if job.cancel_requested:
            _finish(job, "cancelled", error="Cancelled")
        else:
            _finish(job, "done", result=result if result is not None else {})
    except JobCancelled:
        _finish(job, "cancelled", error="Cancelled")
    except Exception as exc:  # the job's own failure: report it, keep the worker alive
        log.exception("job %s (%s) failed", job.id, job.kind)
        _finish(job, "error", error=str(exc) or type(exc).__name__)


def submit(kind: str, fn: Callable[[JobContext], dict], *, gpu: bool = False) -> Job:
    """Queue ``fn`` and return its job immediately."""
    job = Job(id=uuid.uuid4().hex, kind=kind)
    with _lock:
        _jobs[job.id] = job
        _done_events[job.id] = threading.Event()
    _publish(job, "job_progress")
    _get_executor(gpu).submit(_run, job, fn)
    return job


def get(job_id: str) -> Job | None:
    with _lock:
        return _jobs.get(job_id)


def list_jobs() -> list[Job]:
    """All known jobs, newest first."""
    with _lock:
        return sorted(_jobs.values(), key=lambda j: j.created, reverse=True)


def cancel(job_id: str) -> bool:
    """Request cancellation. Queued jobs end at once; running jobs end when ``fn`` notices.

    Returns False when the job is unknown or already finished.
    """
    with _lock:
        job = _jobs.get(job_id)
        if job is None or job.state in FINISHED:
            return False
        job.cancel_requested = True
        queued = job.state == "queued"
    if queued:
        _finish(job, "cancelled", error="Cancelled")
    else:
        _publish(job, "job_progress")
    return True


def wait(job_id: str, timeout: float | None = None) -> Job | None:
    """Block until the job finishes (or ``timeout``); returns the job."""
    with _lock:
        done = _done_events.get(job_id)
        job = _jobs.get(job_id)
    if done is not None:
        done.wait(timeout)
    return job


def _reset_for_tests() -> None:
    """Forget all jobs and start fresh executors (a job a test left hanging can't block the next test)."""
    global _executor, _gpu_executor
    with _lock:
        _jobs.clear()
        _done_events.clear()
        old = [e for e in (_executor, _gpu_executor) if e is not None]
        _executor = _gpu_executor = None
    for e in old:
        e.shutdown(wait=False, cancel_futures=True)
