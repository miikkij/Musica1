"""ACE Music Flash generator against a fake ACE Music service (httpx.MockTransport).

The fake reproduces the API of ACE Music V1 Flash 0.1.1 (docs/API.md, checked live on
2026-12-12): /api/identity, /api/info readiness, POST /api/sessions with a batch,
paged /events?since=N, /wav, /stop and GET /api/sessions/{id}.
"""
import io
import json
import threading

import httpx
import numpy as np
import pytest
import soundfile as sf

import composer.server.config as config
from composer.server.services import analysis, events, generators, jobs
from composer.server.services.generators import ace_music as am

SR = 48000


def wav_bytes(seconds=1.0):
    buf = io.BytesIO()
    sf.write(buf, np.zeros((int(seconds * SR), 2), dtype=np.float32), SR, format="WAV", subtype="PCM_24")
    return buf.getvalue()


class FakeAceMusic:
    """Each poll of a song's events reveals `step` more of its scripted events."""

    def __init__(self, *, ports=(23765,), service="acemusic", readiness="ready", step=2,
                 metadata=None, score="X:1\nM:4/4\nK:Am\nABcd|", fail=None, stall=False):
        self.ports, self.service, self.readiness, self.step = set(ports), service, readiness, step
        self.metadata = {"bpm": 124, "keyscale": "A minor", "timesignature": "4", "duration": 1.0,
                         "language": "en", "caption": "x"} if metadata is None else metadata
        self.score, self.fail, self.stall = score, fail, stall
        self.bodies, self.stops, self.requests = [], [], []
        self.sessions = {}   # id -> {"seed", "shown", "status"}
        self.page_size = 256

    def script(self, sid):
        s = self.sessions[sid]
        evs = [{"event": "status", "status": "running", "seed": s["seed"], "elapsed": 0.0}]
        if self.metadata:
            evs.append({"event": "metadata", "metadata": self.metadata})
        evs += [{"event": "lm_progress", "stage": "plan", "tokens": 10, "seconds": 0.2},
                {"event": "lm_progress", "stage": "abc", "tokens": 50, "seconds": 0.5}]
        if self.score:
            evs.append({"event": "abc_final", "text": self.score})
        evs += [{"event": "audio", "start": 0, "end": SR // 2, "sample_rate": SR},
                {"event": "audio", "start": SR // 2, "end": SR, "sample_rate": SR}]
        if self.fail:
            evs.append({"event": "error", "message": self.fail})
            evs.append({"event": "status", "status": "failed"})
        else:
            evs.append({"event": "status", "status": "complete", "samples": SR})
        for i, e in enumerate(evs, 1):
            e["seq"], e["id"] = i, sid
        return evs

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(str(request.url))
        if request.url.port not in self.ports:
            raise httpx.ConnectError("refused")
        path = request.url.path
        if path == "/api/identity":
            return httpx.Response(200, json={"service": self.service, "version": "0.1.1"})
        if path == "/api/info":
            return httpx.Response(200, json={"readiness": self.readiness, "busy": False, "running": []})
        if path == "/api/sessions" and request.method == "POST":
            body = json.loads(request.content)
            self.bodies.append(body)
            seed = body.get("seed", 777)
            ids = [f"{len(self.sessions) + i + 1:032x}" for i in range(body.get("batch", 1))]
            for i, sid in enumerate(ids):
                self.sessions[sid] = {"seed": seed + i, "shown": 0, "status": "running" if i == 0 else "queued"}
            return httpx.Response(200, json={"id": ids[0], "status": "running", "options": body, "batch": ids})
        parts = path.split("/")
        if len(parts) >= 4 and parts[1:3] == ["api", "sessions"]:
            sid = parts[3]
            if sid not in self.sessions:
                return httpx.Response(404 if request.method == "GET" else 400, json={"error": "unknown session"})
            s = self.sessions[sid]
            tail = parts[4] if len(parts) > 4 else ""
            if tail == "events":
                since = int(request.url.params.get("since", 0))
                script = self.script(sid)
                if s["status"] == "stopped":
                    return httpx.Response(200, json={"events": [], "status": "stopped"})
                if s["status"] == "queued":
                    s["status"] = "running"
                    return httpx.Response(200, json={"events": [], "status": "queued"})
                if not self.stall:
                    s["shown"] = min(len(script), s["shown"] + self.step)
                visible = [e for e in script[:s["shown"]] if e["seq"] > since][:self.page_size]
                last = script[s["shown"] - 1] if s["shown"] else None
                done = s["shown"] == len(script) and (not visible or visible[-1] is script[-1])
                status = last["status"] if done and last and last["event"] == "status" else "running"
                return httpx.Response(200, json={"events": visible, "status": status})
            if tail == "stop":
                self.stops.append(sid)
                s["status"] = "stopped"
                return httpx.Response(200, json={"id": sid, "status": "stopped"})
            if tail == "wav":
                return httpx.Response(200, content=wav_bytes(), headers={"content-type": "audio/wav"})
            if tail == "":
                return httpx.Response(200, json={"id": sid, "status": s["status"]})
        return httpx.Response(404, json={"error": "not found"})


@pytest.fixture
def fake(monkeypatch):
    server = FakeAceMusic()
    gen = am.AceMusicGenerator(transport=httpx.MockTransport(lambda r: server.handler(r)), poll_seconds=0.001)
    generators.register(gen)
    generators.invalidate_health()
    jobs._reset_for_tests()
    monkeypatch.setattr(config, "ACE_MUSIC_URL", "http://127.0.0.1:23765")
    server.gen = gen
    yield server
    generators.register(am.AceMusicGenerator())   # restore the real one
    jobs._reset_for_tests()


@pytest.fixture
def seen(monkeypatch):
    got = []
    real = events.publish
    monkeypatch.setattr(events, "publish", lambda e: (got.append(e), real(e)))
    return got


def run_job(client, body):
    resp = client.post("/api/generate", json={"generator": "ace_music", **body})
    assert resp.status_code == 202, resp.text
    job_id = resp.json()["job_id"]
    jobs.wait(job_id, timeout=10)
    return client.get(f"/api/jobs/{job_id}").json()


# ── Discovery ───────────────────────────────────────────────────────────────

def test_available_reports_readiness_and_the_wrong_service(fake):
    assert fake.gen.available() == (True, "")
    for state, words in [("warming", "loading its models"), ("cold", "not loaded"), ("failed", "failed to load")]:
        fake.readiness = state
        ok, reason = fake.gen.available()
        assert not ok and words in reason, reason
    fake.readiness, fake.service = "ready", "something-else"
    ok, reason = fake.gen.available()
    assert not ok and "not ACE Music" in reason


def test_down_says_how_to_start_it(fake):
    fake.ports = set()
    ok, reason = fake.gen.available()
    assert not ok and "acemusic service start" in reason


def test_finds_the_service_on_a_later_port_without_a_configured_url(fake, monkeypatch):
    monkeypatch.setattr(config, "ACE_MUSIC_URL_SET", False)
    fake.ports = {23770, 23775}
    assert fake.gen.available() == (True, "")
    assert fake.gen.url == "http://127.0.0.1:23770"        # the lowest port that answers
    fake.requests.clear()
    assert fake.gen.available() == (True, "")
    assert all(":23770/" in u for u in fake.requests)      # remembered: no second scan


def test_a_configured_url_is_never_scanned(fake, monkeypatch):
    monkeypatch.setattr(config, "ACE_MUSIC_URL", "http://127.0.0.1:23765")
    monkeypatch.setattr(config, "ACE_MUSIC_URL_SET", True)
    fake.ports = {23770}
    assert not fake.gen.available()[0]
    assert all(":23765/" in u for u in fake.requests)


def test_a_failed_scan_is_not_repeated_for_a_while(fake, monkeypatch):
    monkeypatch.setattr(config, "ACE_MUSIC_URL_SET", False)
    fake.ports = set()
    now = {"t": 0.0}
    fake.gen.clock = lambda: now["t"]
    assert not fake.gen.available()[0]
    assert len(fake.requests) == len(am.PORT_RANGE)
    fake.requests.clear()
    now["t"] = am.SCAN_RETRY / 2
    assert not fake.gen.available()[0]
    assert len(fake.requests) == 1                         # only the usual port
    fake.requests.clear()
    now["t"] = am.SCAN_RETRY + 1
    fake.gen.available()
    assert len(fake.requests) == len(am.PORT_RANGE)


def test_listed_before_ace_step_with_the_attribution(client, fake):
    listing = client.get("/api/generators?fresh=1").json()
    ids = [g["id"] for g in listing]
    assert ids.index("ace_music") < ids.index("ace_step")  # songs: Flash first
    info = {g["id"]: g for g in listing}["ace_music"]
    assert info["available"] is True
    assert set(info["capabilities"]) == {"song", "variations"}
    assert info["attribution"] == {"text": "ACE Music", "url": "https://acemusic.ai", "prefix": "Songs by"}
    assert "attribution" not in {g["id"]: g for g in listing}["rc_gradio"]


# ── Songs ───────────────────────────────────────────────────────────────────

def test_song_job_follows_the_project_and_records_the_plan(client, fake, tmp_generations, seen):
    job = run_job(client, {"mode": "song", "params": {
        "prompt": "synth pop, bright vocal", "lyrics": "[Verse]\nneon", "duration": 30, "bpm": 124.0,
        "key": "A minor", "time_signature": "4/4", "seed": 42}})
    assert job["state"] == "done", job
    assert fake.bodies[0] == {"caption": "synth pop, bright vocal", "duration": 30.0, "abc": True,
                              "lyrics": "[Verse]\nneon", "bpm": 124, "keyscale": "A minor", "timesignature": 4,
                              "seed": 42}
    (filename,) = job["result"]["files"]
    assert filename.startswith("ACE-Music/Songs/") and filename.endswith("_synth_pop_bright_vocal.wav")
    assert (tmp_generations / filename).is_file()
    assert not list((tmp_generations / "ACE-Music" / "Songs").glob("*.part"))
    sid = next(iter(fake.sessions))
    assert job["result"]["items"][0]["meta"] == {
        "generator": "ace_music", "mode": "song", "prompt": "synth pop, bright vocal", "seed": 42, "bpm": 124,
        "key": "A minor", "timeSignature": 4, "duration": 1.0, "aceMusicSession": sid,
        "bpmSource": "generator", "keySource": "generator"}
    assert any(e["type"] == "clip_added" and e["filename"] == filename for e in seen)
    messages = {e.get("message") for e in seen if e["type"] == "job_progress"}
    assert "Writing the score" in messages and any(m and m.endswith("of 1 s") for m in messages)

    # The library reports the planned tempo and key, not an estimate.
    clip = next(c for c in client.get("/api/clips").json() if c["filename"] == filename)
    assert clip["meta"]["bpm"] == 124 and clip["meta"]["bpmSource"] == "generator"
    assert clip["meta"]["key"] == "A minor" and clip["meta"]["keySource"] == "generator"


def test_instrumental_without_project_key_or_score(client, fake):
    job = run_job(client, {"mode": "song", "params": {"prompt": "ambient", "write_score": False}})
    assert job["state"] == "done", job
    assert fake.bodies[0] == {"caption": "ambient", "duration": 60.0, "abc": False}


def test_key_comes_from_the_score_when_the_plan_has_none(client, fake):
    fake.metadata = {"bpm": 90, "duration": 1.0}
    fake.score = "X:1\nM:3/4\nK:Bbm % flat key\nB,2|"
    job = run_job(client, {"mode": "song", "params": {"prompt": "waltz"}})
    meta = job["result"]["items"][0]["meta"]
    assert meta["key"] == "A# minor" and meta["bpm"] == 90


def test_variations_are_takes_with_consecutive_seeds(client, fake, tmp_generations):
    job = run_job(client, {"mode": "variations", "count": 3, "params": {"prompt": "lofi", "seed": 10}})
    assert job["state"] == "done", job
    # One song at a time, never a service batch: a queued song of a batch can't be cancelled.
    assert [b["seed"] for b in fake.bodies] == [10, 11, 12] and not any("batch" in b for b in fake.bodies)
    items = job["result"]["items"]
    assert [i["meta"]["seed"] for i in items] == [10, 11, 12]
    assert [i["meta"]["take"] for i in items] == [1, 2, 3]
    assert len({i["meta"]["group"] for i in items}) == 1
    assert len({i["filename"] for i in items}) == 3
    assert all((tmp_generations / i["filename"]).is_file() for i in items)


def test_random_seed_variations_pick_a_seed_up_front(client, fake):
    run_job(client, {"mode": "variations", "params": {"prompt": "lofi", "count": 2}})
    assert len(fake.bodies) == 2 and fake.bodies[0]["seed"] >= 0
    assert fake.bodies[1]["seed"] == fake.bodies[0]["seed"] + 1


def test_long_event_logs_are_read_page_by_page(client, fake, monkeypatch):
    monkeypatch.setattr(am, "PAGE", 2)
    fake.page_size, fake.step = 2, 100     # everything at once, two events a page
    job = run_job(client, {"mode": "song", "params": {"prompt": "x"}})
    assert job["state"] == "done", job
    assert job["result"]["items"][0]["meta"]["key"] == "A minor"


def test_failure_carries_the_services_message(client, fake):
    fake.fail = "CUDA out of memory"
    job = run_job(client, {"mode": "song", "params": {"prompt": "x"}})
    assert job["state"] == "error" and "CUDA out of memory" in job["error"]


def test_a_song_the_service_forgot_fails(client, fake):
    real = fake.handler

    def forgetful(request):
        if request.url.path.endswith("/events"):
            return httpx.Response(404, json={"error": "unknown session or range"})
        return real(request)

    fake.gen.transport = httpx.MockTransport(forgetful)
    job = run_job(client, {"mode": "song", "params": {"prompt": "x"}})
    assert job["state"] == "error" and "lost the song" in job["error"]


def test_transient_poll_errors_are_tolerated(client, fake):
    real = fake.handler
    calls = {"n": 0}

    def flaky(request):
        if request.url.path.endswith("/events"):
            calls["n"] += 1
            if calls["n"] == 1:
                raise httpx.ReadTimeout("busy")
            if calls["n"] == 2:
                return httpx.Response(503, json={"error": "busy"})
        return real(request)

    fake.gen.transport = httpx.MockTransport(flaky)
    assert run_job(client, {"mode": "song", "params": {"prompt": "x"}})["state"] == "done"


def test_cancel_stops_the_running_take_and_submits_no_more(client, fake):
    fake.stall = True
    fake.gen.poll_seconds = 0.01
    job_id = client.post("/api/generate", json={"generator": "ace_music", "mode": "variations", "count": 2,
                                                "params": {"prompt": "x"}}).json()["job_id"]
    for _ in range(300):
        if fake.sessions:
            break
        threading.Event().wait(0.01)
    threading.Event().wait(0.05)
    client.post(f"/api/jobs/{job_id}/cancel")
    jobs.wait(job_id, timeout=5)
    assert jobs.get(job_id).state == "cancelled"
    assert len(fake.sessions) == 1 and fake.stops == list(fake.sessions)


@pytest.mark.parametrize("mode, params, count", [
    ("song", {"prompt": "x", "duration": 5}, None),
    ("song", {"prompt": "x", "duration": "long"}, None),
    ("song", {"prompt": "x", "steps": 3}, None),
    ("song", {"prompt": ""}, None),
    ("song", {"prompt": "x", "key": "H dorian"}, None),
    ("song", {"prompt": "x", "bpm": 400}, None),
    ("song", {"prompt": "x", "time_signature": "waltz"}, None),
    ("loop", {"prompt": "x"}, None),
    ("variations", {"prompt": "x"}, 9),
])
def test_bad_requests_are_422(client, fake, mode, params, count):
    body = {"generator": "ace_music", "mode": mode, "params": params}
    if count is not None:
        body["count"] = count
    resp = client.post("/api/generate", json=body)
    assert resp.status_code == 422, resp.text


def test_not_ready_is_502(client, fake):
    fake.readiness = "warming"
    resp = client.post("/api/generate", json={"generator": "ace_music", "mode": "song", "params": {"prompt": "x"}})
    assert resp.status_code == 502 and "loading" in resp.json()["detail"]


# ── Helpers ─────────────────────────────────────────────────────────────────

def test_score_key_and_progress():
    assert am.score_key("X:1\nT:x\nK: F#m % comment\nabc") == "F#m"
    assert am.score_key("X:1\nabc") is None and am.score_key(None) is None
    assert am.song_progress("queued", None, 0, 30) == (0.0, "Queued in ACE Music")
    assert am.song_progress("running", None, 0, 30) == (0.0, "Starting")
    assert am.song_progress("running", "abc", 0, 30) == (0.08, "Writing the score")
    assert am.as_beats("3") == 3 and am.as_beats(None) is None and am.as_beats("x") is None
    frac, msg = am.song_progress("running", "music", 15 * SR, 30)
    assert abs(frac - (0.12 + 0.43)) < 1e-9 and msg == "15 of 30 s"


def test_generated_facts_beat_detection_and_a_manual_key_beats_them(tmp_generations):
    detected = {"bpm": 128, "bpm_source": "beats+loop", "key": "D", "scale": "major", "key_confidence": 0.32}
    analysis.set_generated("ACE-Music/Songs/a.wav", generator="ace_music", bpm=124, key="A minor")
    out = analysis.apply_override(detected, "ACE-Music/Songs/a.wav")
    assert (out["bpm"], out["bpm_source"], out["detected_bpm"]) == (124, "generator", 128)
    assert (out["key"], out["scale"], out["key_source"], out["key_confidence"]) == ("A", "minor", "generator", 1.0)
    assert analysis.clip_meta(out)["keySource"] == "generator"
    analysis.set_override("ACE-Music/Songs/a.wav", "C", "major")
    out = analysis.apply_override(detected, "ACE-Music/Songs/a.wav")
    assert (out["key"], out["key_source"], out["detected_key"], out["bpm"]) == ("C", "manual", "D", 124)
    analysis.set_generated("b.wav", generator="x", bpm=None, key="H dorian")   # nothing usable: not stored
    assert analysis.get_generated("b.wav") is None
    assert analysis.apply_override(detected, "c.wav") is detected
