"""Shared job runner: progress events, cancel, errors, GPU serialisation, routes."""
import threading
import time
from unittest.mock import patch

import pytest

from composer.server.services import events, jobs


@pytest.fixture(autouse=True)
def clean_jobs():
    jobs._reset_for_tests()
    yield
    jobs._reset_for_tests()


@pytest.fixture
def seen():
    captured = []
    lock = threading.Lock()

    def record(evt):
        with lock:
            captured.append(dict(evt))

    with patch.object(events, "publish", side_effect=record):
        yield captured


def wait_until(cond, timeout=5.0):
    """Poll instead of sleeping a fixed time, so a slow CI runner doesn't fail the test."""
    deadline = time.monotonic() + timeout
    while not cond():
        if time.monotonic() > deadline:
            raise AssertionError("condition not met in time")
        time.sleep(0.005)


def of(seen, job_id):
    return [e for e in seen if e["id"] == job_id]


def test_job_runs_and_publishes_progress_then_done(seen):
    def work(ctx):
        for i in range(1, 5):
            ctx.progress(i / 4, f"step {i}")
        return {"answer": 42}

    job = jobs.submit("fake", work)
    assert jobs.wait(job.id, 5).state == "done"
    assert job.result == {"answer": 42} and job.progress == 1.0 and job.error is None

    evts = of(seen, job.id)
    assert evts[0]["type"] == "job_progress" and evts[0]["state"] == "queued"
    assert evts[1]["state"] == "running"
    progress = [e for e in evts if e["type"] == "job_progress" and e["state"] == "running"][1:]
    assert [e["message"] for e in progress] == ["step 1", "step 2", "step 3", "step 4"]
    assert [e["progress"] for e in progress] == [0.25, 0.5, 0.75, 1.0]
    assert evts[-1] == {"type": "job_done", "id": job.id, "kind": "fake", "state": "done",
                        "progress": 1.0, "message": "step 4", "result": {"answer": 42}}


def test_job_error_is_reported(seen):
    def boom(ctx):
        raise RuntimeError("model exploded")

    job = jobs.submit("fake", boom)
    assert jobs.wait(job.id, 5).state == "error"
    assert job.error == "model exploded"
    last = of(seen, job.id)[-1]
    assert last["type"] == "job_error" and last["error"] == "model exploded" and last["state"] == "error"


def test_cancel_running_job(seen):
    started = threading.Event()

    def slow(ctx):
        started.set()
        while not ctx.cancelled():
            time.sleep(0.01)
        return {"never": "used"}

    job = jobs.submit("fake", slow)
    assert started.wait(5)
    assert jobs.cancel(job.id) is True
    assert jobs.wait(job.id, 5).state == "cancelled"
    assert job.result is None and job.cancel_requested
    last = of(seen, job.id)[-1]
    assert last["type"] == "job_error" and last["state"] == "cancelled"
    assert jobs.cancel(job.id) is False  # already finished


def test_raise_if_cancelled():
    started = threading.Event()

    def slow(ctx):
        started.set()
        while True:
            ctx.raise_if_cancelled()
            time.sleep(0.01)

    job = jobs.submit("fake", slow)
    started.wait(5)
    jobs.cancel(job.id)
    assert jobs.wait(job.id, 5).state == "cancelled"


def test_gpu_jobs_are_serialised_and_queued_gpu_job_can_be_cancelled(seen):
    release = threading.Event()
    running = []
    overlap = []

    def gpu_work(ctx):
        running.append(ctx.job_id)
        if len(running) > 1 and running[-2] not in finished_ids:
            overlap.append(True)
        release.wait(5)
        finished_ids.add(ctx.job_id)
        return {}

    finished_ids = set()
    first = jobs.submit("gpu", gpu_work, gpu=True)
    wait_until(lambda: first.state == "running")
    second = jobs.submit("gpu", gpu_work, gpu=True)
    third = jobs.submit("gpu", gpu_work, gpu=True)
    time.sleep(0.2)  # give a broken GPU lock time to start them; queued is the steady state
    assert first.state == "running"
    assert second.state == "queued" and third.state == "queued"  # waiting on the GPU lock
    assert jobs.cancel(third.id)
    assert third.state == "cancelled"
    release.set()
    assert jobs.wait(first.id, 5).state == "done"
    assert jobs.wait(second.id, 5).state == "done"
    assert running == [first.id, second.id] and not overlap
    # the cancelled job published exactly one terminal event
    assert [e["type"] for e in of(seen, third.id)] == ["job_progress", "job_error"]


def test_cpu_jobs_run_in_parallel():
    barrier = threading.Barrier(2, timeout=5)

    def meet(ctx):
        barrier.wait()  # deadlocks (BrokenBarrierError) unless both run at once
        return {}

    a, b = jobs.submit("cpu", meet), jobs.submit("cpu", meet)
    assert jobs.wait(a.id, 5).state == "done" and jobs.wait(b.id, 5).state == "done"


def test_progress_is_throttled(seen):
    def chatty(ctx):
        for i in range(1000):
            ctx.progress(i / 100000)  # tiny steps, no message
        return {}

    job = jobs.submit("fake", chatty)
    jobs.wait(job.id, 5)
    assert len(of(seen, job.id)) < 50


def test_finished_jobs_are_pruned(monkeypatch):
    monkeypatch.setattr(jobs, "KEEP_FINISHED", 3)
    ids = [jobs.submit("fake", lambda ctx: {}).id for _ in range(6)]
    for job_id in ids:
        jobs.wait(job_id, 5)
    assert len(jobs.list_jobs()) == 3


# ── Routes ──────────────────────────────────────────────────────────────────

def test_routes_list_get_cancel(client):
    started = threading.Event()

    def slow(ctx):
        started.set()
        while not ctx.cancelled():
            time.sleep(0.01)
        return {}

    job = jobs.submit("fake", slow)
    started.wait(5)
    listed = client.get("/api/jobs").json()
    assert [j["id"] for j in listed] == [job.id] and listed[0]["state"] == "running"
    got = client.get(f"/api/jobs/{job.id}").json()
    assert got["kind"] == "fake" and set(got) >= {"id", "kind", "state", "progress", "message",
                                                  "result", "error", "created", "cancel_requested"}
    resp = client.post(f"/api/jobs/{job.id}/cancel")
    assert resp.status_code == 200 and resp.json()["cancelled"] is True
    jobs.wait(job.id, 5)
    assert client.get(f"/api/jobs/{job.id}").json()["state"] == "cancelled"
    assert client.post(f"/api/jobs/{job.id}/cancel").json()["cancelled"] is False


def test_routes_unknown_job_is_404(client):
    assert client.get("/api/jobs/nope").status_code == 404
    assert client.post("/api/jobs/nope/cancel").status_code == 404


def test_waiting_gpu_jobs_do_not_starve_cpu_jobs():
    """GPU jobs queued behind a running one must not occupy the CPU worker threads."""
    release = threading.Event()

    def gpu_work(ctx):
        release.wait(10)
        return {}

    gpu = [jobs.submit("gpu", gpu_work, gpu=True) for _ in range(jobs.MAX_WORKERS + 2)]
    try:
        cpu = jobs.submit("cpu", lambda ctx: {"ok": True})
        assert jobs.wait(cpu.id, 3).state == "done"
        assert sum(j.state == "running" for j in gpu) == 1
    finally:
        release.set()
        for j in gpu:
            jobs.wait(j.id, 10)
