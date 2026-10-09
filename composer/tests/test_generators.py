"""Generator registry, RC Gradio generator and the job-based /api/generate route."""
import copy
import json
import threading
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import httpx
import pytest
from gradio_client.exceptions import AppError

from composer.server.services import events, generators, jobs
from composer.server.services import gradio_proxy as gp
from composer.server.services.generators import rc_gradio
from composer.tests.conftest import create_test_wav

V14_API = json.loads((Path(__file__).parent / "fixtures" / "gradio_v14_generate_api.json").read_text(encoding="utf-8"))
OUT = ({"path": "C:/Temp/gradio/x/20261009_rhodes_abc.wav", "orig_name": "20261009_rhodes_abc.wav"}, [], None, None)


class FakeGradioJob:
    """Stands in for gradio_client.Job: processing for `polls` status calls, then done."""

    def __init__(self, result=OUT, polls=2, error=None, hang=False):
        self._result, self._polls, self._error, self._hang = result, polls, error, hang
        self.cancelled = False

    def done(self):
        if self.cancelled:
            return True
        if self._hang:
            return False
        self._polls -= 1
        return self._polls < 0

    def status(self):
        return SimpleNamespace(code=SimpleNamespace(name="PROCESSING"), rank=0, queue_size=None, eta=None,
                               success=None, progress_data=None)

    def cancel(self):
        self.cancelled = True
        return True

    def result(self, timeout=None):
        if self._error:
            raise self._error
        return self._result


def mock_client(**job_kw):
    client = MagicMock()
    client.view_api.return_value = copy.deepcopy(V14_API)
    client.jobs = []

    def submit(*a, **k):
        client.jobs.append(FakeGradioJob(**job_kw))
        return client.jobs[-1]

    client.submit.side_effect = submit
    return client


def named(call):
    schema = gp.parse_schema(V14_API)
    return {s.name: call.args[s.index] for s in schema}


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    gp.reset_client()
    jobs._reset_for_tests()
    generators.invalidate_health()
    monkeypatch.setattr(generators.get("rc_gradio"), "poll_seconds", 0.005)
    yield
    gp.reset_client()
    jobs._reset_for_tests()


@pytest.fixture
def generated(tmp_generations):
    (tmp_generations / "Loops").mkdir()
    wav = tmp_generations / "Loops" / "20261009_rhodes_abc.wav"
    create_test_wav(wav, duration_s=0.5)
    (tmp_generations / "Loops" / "20261009_rhodes_abc_basic_pitch.mid").write_bytes(b"MThd")
    return wav


@pytest.fixture
def seen(monkeypatch):
    got = []
    real = events.publish
    monkeypatch.setattr(events, "publish", lambda e: (got.append(e), real(e)))
    return got


def finish(client, resp):
    assert resp.status_code == 202, resp.text
    job_id = resp.json()["job_id"]
    jobs.wait(job_id, timeout=10)
    return client.get(f"/api/jobs/{job_id}").json()


# ── Registry ────────────────────────────────────────────────────────────────

def test_registry_rejects_unknown_capability():
    bad = SimpleNamespace(id="bad", name="Bad", capabilities=frozenset({"telepathy"}))
    with pytest.raises(ValueError):
        generators.register(bad)


def test_broken_health_check_reports_unavailable():
    class Broken:
        id, name, capabilities = "broken", "Broken", frozenset({"song"})
        def available(self): raise RuntimeError("boom")
        def params_schema(self): return {"type": "object", "properties": {}}
    generators.register(Broken())
    try:
        info = {g["id"]: g for g in generators.describe_all(fresh=True)}["broken"]
        assert info["available"] is False and "boom" in info["reason"]
        assert generators.find_capable("song") is None or generators.find_capable("song").id != "broken"
    finally:
        generators.unregister("broken")


def test_list_generators_when_gradio_down(client):
    with patch.object(rc_gradio.httpx, "get", side_effect=httpx.ConnectError("refused")):
        data = client.get("/api/generators?fresh=1").json()
    rc = {g["id"]: g for g in data}["rc_gradio"]
    assert rc["available"] is False
    assert "run_gradio.py" in rc["reason"]
    assert set(rc["capabilities"]) == {"loop", "oneshot", "variations", "init_audio"}
    props = rc["params_schema"]["properties"]
    assert props["bpm"]["x-project"] == "bpm" and 128 in props["bpm"]["enum"]
    assert props["oneshot_octave"]["x-modes"] == ["oneshot"]


def test_list_generators_when_gradio_up_uses_live_choices(client):
    with patch.object(rc_gradio.httpx, "get"), patch.object(gp, "Client", return_value=mock_client()):
        rc = {g["id"]: g for g in client.get("/api/generators?fresh=1").json()}["rc_gradio"]
    assert rc["available"] is True and rc["reason"] == ""
    assert rc["params_schema"]["properties"]["bpm"]["enum"] == [100, 110, 120, 128, 130, 140, 150]


# ── Progress mapping ────────────────────────────────────────────────────────

def test_progress_from_status_queue_and_estimate():
    frac, msg = rc_gradio.progress_from_status({"code": "in_queue", "rank": 2, "queue_size": 4, "eta": 30}, 0, 25)
    assert frac == 0 and msg == "Queued: position 3 of 4, ~30 s"
    frac, msg = rc_gradio.progress_from_status({"code": "processing"}, 12.5, 25)
    assert 0.6 < frac < 0.95 and "left" in msg
    frac, _ = rc_gradio.progress_from_status({"code": "processing"}, 1000, 25)
    assert frac <= 0.95
    frac, msg = rc_gradio.progress_from_status({"code": "progress", "progress": {"index": 30, "length": 100}}, 5, 25)
    assert frac == 0.3 and msg == "Generating 30/100"


# ── POST /api/generate ──────────────────────────────────────────────────────

def test_generate_runs_as_job_and_reports_files(client, generated, seen):
    mc = mock_client()
    with patch.object(gp, "Client", return_value=mc):
        job = finish(client, client.post("/api/generate", json={
            "generator": "rc_gradio", "mode": "loop",
            "params": {"prompt": "rhodes", "bars": 8, "bpm": 128, "key": "D# major", "steps": 10}}))
    assert job["state"] == "done", job
    res = job["result"]
    assert res["files"] == ["Loops/20261009_rhodes_abc.wav"]
    assert res["midi"] == "Loops/20261009_rhodes_abc_basic_pitch.mid"
    assert res["items"][0]["meta"]["midi"] == res["midi"]
    args = named(mc.submit.call_args)
    assert args["note"] == "D#" and args["scale"] == "major" and args["bars"] == 8 and args["bpm"] == 128
    assert args["sample_type_loop"] is True and args["sample_type_oneshot"] is False
    types = [e["type"] for e in seen]
    assert "clip_added" in types and types[-1] == "job_done"
    assert any(e["type"] == "job_progress" and e.get("message", "").startswith("Generating") for e in seen)


def test_legacy_flat_body_still_works(client, generated):
    with patch.object(gp, "Client", return_value=mock_client()):
        job = finish(client, client.post("/api/generate", json={"prompt": "drums", "bars": 4, "bpm": 120,
                                                                "key": "C minor"}))
    assert job["state"] == "done" and job["result"]["files"] == ["Loops/20261009_rhodes_abc.wav"]


def test_oneshot_sets_sample_type_and_note(client, generated):
    mc = mock_client()
    with patch.object(gp, "Client", return_value=mc):
        job = finish(client, client.post("/api/generate", json={
            "mode": "oneshot", "params": {"prompt": "bell", "oneshot_note_name": "A", "oneshot_octave": "3"}}))
    assert job["state"] == "done"
    args = named(mc.submit.call_args)
    assert args["sample_type_oneshot"] is True and args["sample_type_loop"] is False
    assert args["oneshot_note_name"] == "A" and args["oneshot_octave"] == "3"


def test_variations_submit_n_takes_with_consecutive_seeds(client, generated):
    mc = mock_client()
    with patch.object(gp, "Client", return_value=mc):
        job = finish(client, client.post("/api/generate", json={
            "mode": "variations", "count": 3, "params": {"prompt": "pad", "seed": 41}}))
    assert job["state"] == "done", job
    seeds = [named(c)["seed"] for c in mc.submit.call_args_list]
    assert seeds == ["41", "42", "43"]
    res = job["result"]
    assert len(res["items"]) == 3 and res["meta"]["group"]
    assert [i["meta"]["take"] for i in res["items"]] == [1, 2, 3]


def test_variations_random_seed_is_fixed_per_group(client, generated):
    mc = mock_client()
    with patch.object(gp, "Client", return_value=mc):
        finish(client, client.post("/api/generate", json={"mode": "variations", "params": {"prompt": "pad", "count": 2}}))
    s0, s1 = (int(named(c)["seed"]) for c in mc.submit.call_args_list)
    assert s0 >= 0 and s1 == s0 + 1


def test_init_audio_from_clip_uses_handle_file(client, generated):
    mc = mock_client()
    with patch.object(gp, "Client", return_value=mc), patch.object(gp, "handle_file", side_effect=lambda p: {"file": p}):
        job = finish(client, client.post("/api/generate", json={
            "params": {"prompt": "x", "init_audio": "Loops/20261009_rhodes_abc.wav", "init_noise_level": 1.5}}))
    assert job["state"] == "done"
    args = named(mc.submit.call_args)
    assert args["init_audio_checkbox"] is True and args["init_noise_level"] == 1.5
    assert Path(args["init_audio_input"]["file"]) == generated.resolve()


def test_init_audio_missing_is_422_and_traversal_is_400(client, generated):
    with patch.object(gp, "Client", return_value=mock_client()):
        assert client.post("/api/generate", json={"params": {"prompt": "x", "init_audio": "nope.wav"}}).status_code == 422
        assert client.post("/api/generate", json={"params": {"prompt": "x", "init_audio": "../config.json"}}).status_code == 400


def test_gradio_down_is_502_before_any_job(client):
    with patch.object(gp, "Client", side_effect=ConnectionError("Connection refused")):
        resp = client.post("/api/generate", json={"prompt": "test"})
    assert resp.status_code == 502
    assert "Gradio" in resp.json()["detail"]
    assert jobs.list_jobs() == []


def test_bad_values_are_422(client, generated):
    with patch.object(gp, "Client", return_value=mock_client()):
        assert "allowed" in client.post("/api/generate", json={"params": {"prompt": "x", "bpm": 125}}).json()["detail"]
        assert client.post("/api/generate", json={"params": {"prompt": "x", "bogus": 1}}).status_code == 422
        assert client.post("/api/generate", json={"params": {"prompt": ""}}).status_code == 422
        assert client.post("/api/generate", json={"mode": "song", "params": {"prompt": "x"}}).status_code == 422
        assert client.post("/api/generate", json={"generator": "nope", "params": {"prompt": "x"}}).status_code == 422
        assert client.post("/api/generate", json={"mode": "variations", "count": 50, "params": {"prompt": "x"}}).status_code == 422


def test_generation_failure_ends_job_with_error(client, generated, seen):
    with patch.object(gp, "Client", return_value=mock_client(error=AppError("CUDA out of memory"))):
        job = finish(client, client.post("/api/generate", json={"prompt": "x"}))
    assert job["state"] == "error"
    assert "CUDA out of memory" in job["error"]
    assert seen[-1]["type"] == "job_error"


def test_output_outside_generations_is_job_error(client, tmp_generations):
    with patch.object(gp, "Client", return_value=mock_client()):
        job = finish(client, client.post("/api/generate", json={"prompt": "x"}))
    assert job["state"] == "error" and "not found" in job["error"]


def test_cancel_running_generation_cancels_gradio_job(client, generated):
    mc = mock_client(hang=True)
    with patch.object(gp, "Client", return_value=mc):
        job_id = client.post("/api/generate", json={"prompt": "x"}).json()["job_id"]
        for _ in range(200):
            if jobs.get(job_id).state == "running" and mc.submit.called:
                break
            threading.Event().wait(0.01)
        assert client.post(f"/api/jobs/{job_id}/cancel").json()["cancelled"] is True
        jobs.wait(job_id, timeout=5)
    assert jobs.get(job_id).state == "cancelled"
    assert mc.jobs[0].cancelled is True


def test_bpm_applies_to_loop_modes_only(client):
    with patch.object(rc_gradio.httpx, "get", side_effect=httpx.ConnectError("refused")):
        rc = {g["id"]: g for g in client.get("/api/generators?fresh=1").json()}["rc_gradio"]
    assert rc["params_schema"]["properties"]["bpm"]["x-modes"] == ["loop", "variations"]


class StubbornGradioJob(FakeGradioJob):
    """A take Gradio already started: cancel() returns, but sampling goes on for `after_cancel` polls."""

    def __init__(self, after_cancel=6, **kw):
        super().__init__(hang=True, **kw)
        self.after_cancel = after_cancel

    def done(self):
        if self.cancelled:
            self.after_cancel -= 1
            return self.after_cancel < 0
        return False


def test_cancel_keeps_the_gpu_until_gradio_finished_the_take(client, generated):
    mc = mock_client()
    stubborn = StubbornGradioJob(after_cancel=40)
    mc.submit.side_effect = lambda *a, **k: (mc.jobs.append(stubborn), stubborn)[1]
    with patch.object(gp, "Client", return_value=mc):
        job_id = client.post("/api/generate", json={"prompt": "x"}).json()["job_id"]
        for _ in range(200):
            if mc.submit.called and jobs.get(job_id).state == "running":
                break
            threading.Event().wait(0.01)
        client.post(f"/api/jobs/{job_id}/cancel")
        threading.Event().wait(0.05)
        # Still holding the GPU while Gradio finishes the started take.
        assert jobs.get(job_id).state == "running"
        assert "finish" in jobs.get(job_id).message.lower()
        jobs.wait(job_id, 10)
    assert jobs.get(job_id).state == "cancelled"
    assert stubborn.after_cancel < 0


def test_cancel_drain_gives_up_after_a_timeout(client, generated, monkeypatch):
    monkeypatch.setattr(rc_gradio, "CANCEL_DRAIN_TIMEOUT", 0.2)
    mc = mock_client()
    stubborn = StubbornGradioJob(after_cancel=10**9)
    mc.submit.side_effect = lambda *a, **k: (mc.jobs.append(stubborn), stubborn)[1]
    with patch.object(gp, "Client", return_value=mc):
        job_id = client.post("/api/generate", json={"prompt": "x"}).json()["job_id"]
        for _ in range(200):
            if mc.submit.called and jobs.get(job_id).state == "running":
                break
            threading.Event().wait(0.01)
        client.post(f"/api/jobs/{job_id}/cancel")
        jobs.wait(job_id, 5)
    assert jobs.get(job_id).state == "cancelled"


def test_a_take_that_never_finishes_times_out(client, generated, monkeypatch):
    monkeypatch.setattr(rc_gradio, "TAKE_TIMEOUT", 0.3)
    with patch.object(gp, "Client", return_value=mock_client(hang=True)):
        job_id = client.post("/api/generate", json={"prompt": "x"}).json()["job_id"]
        jobs.wait(job_id, 10)
    job = jobs.get(job_id)
    assert job.state == "error" and "timed out" in job.error


def test_variations_seed_zero_is_kept(client, generated):
    mc = mock_client()
    with patch.object(gp, "Client", return_value=mc):
        finish(client, client.post("/api/generate", json={"mode": "variations", "count": 2,
                                                          "params": {"prompt": "pad", "seed": 0}}))
    assert [named(c)["seed"] for c in mc.submit.call_args_list] == ["0", "1"]


@pytest.mark.parametrize("body", [
    {"mode": "variations", "count": "lots", "params": {"prompt": "x"}},
    {"mode": "variations", "params": {"prompt": "x", "seed": "abc"}},
    {"mode": "variations", "params": {"prompt": "x", "count": [2]}},
    {"params": {"prompt": "x", "steps": "many"}},
])
def test_bad_numbers_are_422_not_500(client, generated, body):
    with patch.object(gp, "Client", return_value=mock_client()):
        resp = client.post("/api/generate", json=body)
    assert resp.status_code == 422, resp.text
