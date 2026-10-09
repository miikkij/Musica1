"""ACE-Step generator against a fake ACE-Step API (httpx.MockTransport).

The fake server reproduces the wire format verified in ACE-Step-1.5 @ ca1e85fe:
the {data, code, error} envelope, /release_task, /query_result with a JSON-string
``result``, /v1/audio?path=..., /health and /v1/model_inventory.
"""
import io
import json
import threading
import urllib.parse
from pathlib import Path

import httpx
import numpy as np
import pytest
import soundfile as sf

import composer.server.config as config
from composer.server.services import events, generators, jobs
from composer.server.services.generators import GenerationRequest, GeneratorInputError
from composer.server.services.generators import ace_step as ace
from composer.tests.conftest import create_test_wav


def envelope(data, code=200, error=None):
    return {"data": data, "code": code, "error": error, "timestamp": 0, "extra": None}


def wav_bytes(seconds=1.0, sr=48000):
    buf = io.BytesIO()
    sf.write(buf, np.zeros((int(seconds * sr), 2), dtype=np.float32), sr, format="WAV", subtype="PCM_16")
    return buf.getvalue()


class FakeAce:
    """Minimal ACE-Step API. `polls` = query_result calls answered 'running' before success."""

    def __init__(self, *, polls=2, fail=None, loaded=("acestep-v15-turbo",), service="ACE-Step API", lost=False):
        self.polls, self.fail, self.loaded, self.service, self.lost = polls, fail, list(loaded), service, lost
        self.submissions = []
        self.queries = 0
        self.downloads = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/health":
            return httpx.Response(200, json=envelope({"status": "ok", "service": self.service, "version": "1.0",
                                                      "models_initialized": True}))
        if path == "/v1/model_inventory":
            models = [{"name": n, "is_default": i == 0, "is_loaded": True, "supported_task_types": []}
                      for i, n in enumerate(self.loaded)]
            models.append({"name": "acestep-v15-xl-base", "is_default": False, "is_loaded": False})
            return httpx.Response(200, json=envelope({"models": models}))
        if path == "/release_task":
            ctype = request.headers.get("content-type", "")
            if ctype.startswith("multipart/form-data"):
                body = request.read()
                fields = {}
                for part in body.split(b"--" + ctype.split("boundary=")[1].encode()):
                    if b'name="' not in part:
                        continue
                    head, _, value = part.partition(b"\r\n\r\n")
                    name = head.split(b'name="')[1].split(b'"')[0].decode()
                    fields[name] = value.rstrip(b"\r\n")
                form = {k: (v if k == "src_audio" else v.decode()) for k, v in fields.items()}
            else:
                form = json.loads(request.content)
            self.submissions.append(form)
            return httpx.Response(200, json=envelope({"task_id": "t1", "status": "queued", "queue_position": 1}))
        if path == "/query_result":
            assert json.loads(request.content) == {"task_id_list": ["t1"]}
            self.queries += 1
            if self.lost:
                return httpx.Response(200, json=envelope([{"task_id": "t1", "result": "[]", "status": 0}]))
            if self.queries <= self.polls:
                item = [{"file": "", "status": 0, "progress": 0.3 * self.queries, "stage": "running"}]
                return httpx.Response(200, json=envelope([{"task_id": "t1", "status": 0, "result": json.dumps(item),
                                                           "progress_text": "step 3/8"}]))
            if self.fail:
                item = [{"file": "", "status": 2, "progress": 0, "stage": "failed", "error": self.fail}]
                return httpx.Response(200, json=envelope([{"task_id": "t1", "status": 2, "result": json.dumps(item)}]))
            raw = r"C:\ACE\.cache\acestep\tmp\api_audio\abc.wav"
            item = [{"file": f"/v1/audio?path={urllib.parse.quote(raw, safe='')}", "status": 1, "progress": 1.0,
                     "stage": "succeeded", "seed_value": "1234", "dit_model": "acestep-v15-turbo",
                     "metas": {"bpm": 120, "duration": 1.0, "keyscale": "A minor", "timesignature": "4"}}]
            return httpx.Response(200, json=envelope([{"task_id": "t1", "status": 1, "result": json.dumps(item)}]))
        if path == "/v1/audio":
            self.downloads.append(request.url.params["path"])
            return httpx.Response(200, content=wav_bytes(), headers={"content-type": "audio/wav"})
        return httpx.Response(404, json={"detail": "not found"})


@pytest.fixture
def fake(monkeypatch):
    server = FakeAce()
    gen = ace.AceStepGenerator(transport=httpx.MockTransport(lambda r: server.handler(r)), poll_seconds=0.001)
    generators.register(gen)
    generators.invalidate_health()
    jobs._reset_for_tests()
    monkeypatch.setattr(config, "ACE_STEP_URL", "http://ace.test:8011")
    server.gen = gen
    yield server
    generators.register(ace.AceStepGenerator())  # restore the real one
    jobs._reset_for_tests()


@pytest.fixture
def seen(monkeypatch):
    got = []
    real = events.publish
    monkeypatch.setattr(events, "publish", lambda e: (got.append(e), real(e)))
    return got


@pytest.fixture
def loop_clip(tmp_generations):
    (tmp_generations / "Loops").mkdir()
    create_test_wav(tmp_generations / "Loops" / "beat.wav", duration_s=4.0)
    return "Loops/beat.wav"


def run_job(client, body):
    resp = client.post("/api/generate", json={"generator": "ace_step", **body})
    assert resp.status_code == 202, resp.text
    job_id = resp.json()["job_id"]
    jobs.wait(job_id, timeout=10)
    return client.get(f"/api/jobs/{job_id}").json()


# ── Discovery ───────────────────────────────────────────────────────────────

def test_available_reports_down_wrong_service_and_up(fake, monkeypatch):
    assert fake.gen.available() == (True, "")
    fake.service = "chess-sound-wav-generator"
    ok, reason = fake.gen.available()
    assert not ok and "not the ACE-Step API" in reason
    down = ace.AceStepGenerator(transport=httpx.MockTransport(lambda r: (_ for _ in ()).throw(httpx.ConnectError("x"))))
    ok, reason = down.available()
    assert not ok and "start_ace_step.bat" in reason


def test_listed_with_capabilities(client, fake):
    info = {g["id"]: g for g in client.get("/api/generators?fresh=1").json()}["ace_step"]
    assert info["available"] is True
    assert set(info["capabilities"]) == {"song", "repaint", "extend", "add_part", "extract_stem"}
    assert info["params_schema"]["properties"]["track"]["enum"][0] == "vocals"


def test_time_signature_numerator():
    assert ace.time_signature_numerator("6/8") == "6"
    assert ace.time_signature_numerator([3, 4]) == "3"
    assert ace.time_signature_numerator(None) is None
    with pytest.raises(GeneratorInputError):
        ace.time_signature_numerator("waltz")


# ── Song ────────────────────────────────────────────────────────────────────

def test_song_job_submits_text2music_and_downloads_result(client, fake, tmp_generations, seen):
    job = run_job(client, {"mode": "song", "params": {
        "prompt": "lofi hip hop, dusty drums", "duration": 30, "bpm": 90.0, "key": "A minor",
        "time_signature": "4/4", "seed": 42}})
    assert job["state"] == "done", job
    sub = fake.submissions[0]
    assert sub == {
        "task_type": "text2music", "prompt": "lofi hip hop, dusty drums", "audio_format": "wav", "batch_size": 1,
        "thinking": False, "use_cot_caption": False, "use_cot_language": False, "bpm": 90, "key_scale": "A minor",
        "time_signature": "4", "use_random_seed": False, "seed": 42, "audio_duration": 30.0, "lyrics": "[Instrumental]",
    }
    res = job["result"]
    (filename,) = res["files"]
    assert filename.startswith("ACE/Songs/") and filename.endswith("_lofi_hip_hop_dusty_drums.wav")
    assert (tmp_generations / filename).is_file()
    assert not list((tmp_generations / "ACE" / "Songs").glob("*.part"))
    assert fake.downloads == [r"C:\ACE\.cache\acestep\tmp\api_audio\abc.wav"]
    assert res["items"][0]["meta"] == {"generator": "ace_step", "mode": "song", "prompt": "lofi hip hop, dusty drums",
                                       "bpm": 90, "key": "A minor", "seed": "1234", "model": "acestep-v15-turbo",
                                       "duration": 1.0}
    assert any(e["type"] == "clip_added" and e["filename"] == filename for e in seen)
    assert any(e["type"] == "job_progress" and e.get("message") == "ACE-Step: running" for e in seen)


def test_song_lyrics_and_validation(client, fake):
    job = run_job(client, {"mode": "song", "params": {"prompt": "pop", "lyrics": "[verse]\nhello", "duration": 20}})
    assert fake.submissions[0]["lyrics"] == "[verse]\nhello" and job["state"] == "done"
    assert client.post("/api/generate", json={"generator": "ace_step", "mode": "song",
                                              "params": {"prompt": "x", "duration": 5}}).status_code == 422
    assert client.post("/api/generate", json={"generator": "ace_step", "mode": "loop",
                                              "params": {"prompt": "x"}}).status_code == 422
    assert client.post("/api/generate", json={"generator": "ace_step", "mode": "song",
                                              "params": {"prompt": "x", "steps": 3}}).status_code == 422


def test_failure_and_lost_task_end_job_with_error(client, fake, monkeypatch):
    fake.fail = "CUDA out of memory"
    job = run_job(client, {"mode": "song", "params": {"prompt": "x"}})
    assert job["state"] == "error" and "CUDA out of memory" in job["error"]

    fake.fail, fake.lost = None, True
    t = iter(range(0, 10_000, 100))
    fake.gen.clock = lambda: float(next(t))
    job = run_job(client, {"mode": "song", "params": {"prompt": "x"}})
    assert job["state"] == "error" and "lost the task" in job["error"]


def test_transient_poll_timeouts_are_tolerated(client, fake):
    real = fake.handler
    calls = {"n": 0}

    def flaky(request):
        if request.url.path == "/query_result":
            calls["n"] += 1
            if calls["n"] in (1, 2):
                raise httpx.ReadTimeout("busy")
        return real(request)

    fake.gen.transport = httpx.MockTransport(flaky)
    job = run_job(client, {"mode": "song", "params": {"prompt": "x"}})
    assert job["state"] == "done", job


def test_poll_errors_fail_after_the_grace_period(client, fake):
    real = fake.handler
    fake.gen.transport = httpx.MockTransport(
        lambda r: (_ for _ in ()).throw(httpx.ReadTimeout("busy")) if r.url.path == "/query_result" else real(r))
    t = iter(range(0, 10_000, 50))
    fake.gen.clock = lambda: float(next(t))
    job = run_job(client, {"mode": "song", "params": {"prompt": "x"}})
    assert job["state"] == "error" and "Lost connection" in job["error"]


def test_ace_down_is_502(client, fake):
    fake.gen.transport = httpx.MockTransport(lambda r: (_ for _ in ()).throw(httpx.ConnectError("refused")))
    resp = client.post("/api/generate", json={"generator": "ace_step", "mode": "song", "params": {"prompt": "x"}})
    assert resp.status_code == 502 and "not reachable" in resp.json()["detail"]


def test_cancel_stops_waiting_after_the_drain_timeout(client, fake, monkeypatch):
    monkeypatch.setattr(ace, "CANCEL_DRAIN_TIMEOUT", 0.2)   # ACE never finishes: give the GPU slot back anyway
    fake.polls = 10_000
    fake.gen.poll_seconds = 0.01
    job_id = client.post("/api/generate", json={"generator": "ace_step", "mode": "song",
                                                "params": {"prompt": "x"}}).json()["job_id"]
    for _ in range(300):
        if fake.queries:
            break
        threading.Event().wait(0.01)
    client.post(f"/api/jobs/{job_id}/cancel")
    jobs.wait(job_id, timeout=5)
    assert jobs.get(job_id).state == "cancelled"


# ── Source-audio modes ──────────────────────────────────────────────────────

def test_repaint_uploads_clip_and_region(client, fake, loop_clip):
    job = run_job(client, {"mode": "repaint", "params": {
        "prompt": "brighter", "source": {"clip": loop_clip}, "region_start": 1.0, "region_end": 2.5}})
    assert job["state"] == "done", job
    sub = fake.submissions[0]
    assert sub["task_type"] == "repaint" and sub["repainting_start"] == "1.0" and sub["repainting_end"] == "2.5"
    assert sub["thinking"] == "false"
    assert sub["src_audio"].startswith(b"RIFF")
    assert job["result"]["files"][0].startswith("ACE/Repaint/")
    assert job["result"]["items"][0]["meta"]["region"] == [1.0, 2.5]


def test_repaint_region_must_fit_the_source(client, fake, loop_clip):
    for region in ((3.0, 2.0), (1.0, 9.0), (-1, 1)):
        resp = client.post("/api/generate", json={"generator": "ace_step", "mode": "repaint", "params": {
            "prompt": "x", "source": {"clip": loop_clip}, "region_start": region[0], "region_end": region[1]}})
        assert resp.status_code == 422, region
    resp = client.post("/api/generate", json={"generator": "ace_step", "mode": "repaint",
                                              "params": {"prompt": "x", "region_start": 0, "region_end": 1}})
    assert resp.status_code == 422 and "source" in resp.json()["detail"]
    resp = client.post("/api/generate", json={"generator": "ace_step", "mode": "repaint", "params": {
        "prompt": "x", "source": {"clip": "../config.json"}, "region_start": 0, "region_end": 1}})
    assert resp.status_code == 400


def test_extend_renders_project_range_and_outpaints_past_the_end(client, fake, loop_clip):
    project = {"tracks": [{"volume": 1, "clips": [
        {"filename": loop_clip, "startTime": 8.0, "offset": 0, "duration": 4.0, "loopCount": 2}]}]}
    job = run_job(client, {"mode": "extend", "params": {
        "prompt": "keep going", "source": {"project": project, "start": 8.0, "end": 16.0}, "extend_seconds": 4}})
    assert job["state"] == "done", job
    sub = fake.submissions[0]
    assert sub["repainting_start"] == "8.0" and sub["repainting_end"] == "12.0"
    data, sr = sf.read(io.BytesIO(sub["src_audio"]))
    assert abs(len(data) / sr - 8.0) < 0.01
    assert job["result"]["items"][0]["meta"]["extend_from"] == 8.0


def test_add_part_needs_the_base_model(client, fake, loop_clip):
    body = {"generator": "ace_step", "mode": "add_part",
            "params": {"prompt": "funk bass", "track": "bass", "source": {"clip": loop_clip}}}
    resp = client.post("/api/generate", json=body)
    assert resp.status_code == 502 and "ACESTEP_CONFIG_PATH2" in resp.json()["detail"]

    fake.loaded.append("acestep-v15-base")
    job = run_job(client, {k: v for k, v in body.items() if k != "generator"})
    assert job["state"] == "done", job
    sub = fake.submissions[0]
    assert sub["task_type"] == "lego" and sub["track_name"] == "bass" and sub["model"] == "acestep-v15-base"
    assert sub["repainting_end"] == "-1" and sub["inference_steps"] == "32"
    assert job["result"]["files"][0].startswith("ACE/Parts/")


def test_extract_stem_and_bad_track(client, fake, loop_clip):
    fake.loaded.append("acestep-v15-base")
    resp = client.post("/api/generate", json={"generator": "ace_step", "mode": "extract_stem",
                                              "params": {"track": "kazoo", "source": {"clip": loop_clip}}})
    assert resp.status_code == 422
    job = run_job(client, {"mode": "extract_stem", "params": {"track": "drums", "source": {"clip": loop_clip}}})
    assert job["state"] == "done"
    assert fake.submissions[0]["task_type"] == "extract" and job["result"]["files"][0].startswith("ACE/Stems/")


def test_missing_project_clip_is_422(client, fake, tmp_generations):
    project = {"tracks": [{"clips": [{"filename": "Loops/gone.wav", "startTime": 0}]}]}
    resp = client.post("/api/generate", json={"generator": "ace_step", "mode": "extend", "params": {
        "prompt": "x", "source": {"project": project, "start": 0, "end": 4}, "extend_seconds": 4}})
    assert resp.status_code == 422 and "gone.wav" in resp.json()["detail"]


# ── Export range (used by the timeline AI actions) ─────────────────────────

def test_export_start_end_range(client, loop_clip):
    project = {"tracks": [{"clips": [{"filename": loop_clip, "startTime": 2.0, "duration": 4.0}]}]}
    resp = client.post("/api/export?start=1&end=3.5", json=project)
    assert resp.status_code == 200
    data, sr = sf.read(io.BytesIO(resp.content))
    assert abs(len(data) / sr - 2.5) < 0.001
    resp = client.post("/api/export?start=10&end=12", json=project)
    data, sr = sf.read(io.BytesIO(resp.content))
    assert abs(len(data) / sr - 2.0) < 0.001        # past the end: padded silence
    assert client.post("/api/export?start=3&end=2", json=project).status_code == 422


def test_cancel_waits_for_ace_to_finish_the_task(client, fake):
    fake.polls = 10_000
    fake.gen.poll_seconds = 0.01
    job_id = client.post("/api/generate", json={"generator": "ace_step", "mode": "song",
                                                "params": {"prompt": "x"}}).json()["job_id"]
    for _ in range(300):
        if fake.queries:
            break
        threading.Event().wait(0.01)
    client.post(f"/api/jobs/{job_id}/cancel")
    threading.Event().wait(0.1)
    assert jobs.get(job_id).state == "running"      # ACE is still busy on the GPU
    fake.polls = 0                                    # the task finishes
    jobs.wait(job_id, 5)
    assert jobs.get(job_id).state == "cancelled"


@pytest.mark.parametrize("params", [
    {"prompt": "x", "bpm": "fast"},
    {"prompt": "x", "seed": "lucky"},
    {"prompt": "x", "inference_steps": "many"},
    {"prompt": "x", "guidance_scale": [1]},
    {"prompt": "x", "duration": "long"},
])
def test_bad_numbers_are_422(client, fake, params):
    resp = client.post("/api/generate", json={"generator": "ace_step", "mode": "song", "params": params})
    assert resp.status_code == 422, resp.text


def test_seed_zero_is_a_fixed_seed(client, fake):
    run_job(client, {"mode": "song", "params": {"prompt": "x", "seed": 0}})
    assert fake.submissions[0]["seed"] == 0 and fake.submissions[0]["use_random_seed"] is False


def test_transient_5xx_from_query_result_is_tolerated(client, fake):
    real = fake.handler
    calls = {"n": 0}

    def flaky(request):
        if request.url.path == "/query_result":
            calls["n"] += 1
            if calls["n"] in (1, 2):
                return httpx.Response(503, json={"detail": "busy"})
        return real(request)

    fake.gen.transport = httpx.MockTransport(flaky)
    job = run_job(client, {"mode": "song", "params": {"prompt": "x"}})
    assert job["state"] == "done", job


@pytest.mark.parametrize("failure", ["connect", "404"])
def test_poll_failures_during_the_cancel_drain_end_as_cancelled(client, fake, failure):
    fake.polls = 10_000
    fake.gen.poll_seconds = 0.01
    real = fake.handler
    broken = {"on": False}

    def handler(request):
        if broken["on"] and request.url.path == "/query_result":
            if failure == "connect":
                raise httpx.ConnectError("ACE went away")
            return httpx.Response(404, json={"detail": "gone"})
        return real(request)

    fake.gen.transport = httpx.MockTransport(handler)
    t = iter(range(0, 10**6, 10))        # each clock() call advances 10 s: grace runs out quickly
    job_id = client.post("/api/generate", json={"generator": "ace_step", "mode": "song",
                                                "params": {"prompt": "x"}}).json()["job_id"]
    for _ in range(300):
        if fake.queries:
            break
        threading.Event().wait(0.01)
    fake.gen.clock = lambda: float(next(t))
    client.post(f"/api/jobs/{job_id}/cancel")
    broken["on"] = True
    jobs.wait(job_id, 10)
    job = jobs.get(job_id)
    assert job.state == "cancelled", (job.state, job.error)
