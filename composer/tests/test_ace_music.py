"""ACE Music Flash generator against a fake ACE Music service (httpx.MockTransport).

The fake reproduces the API of ACE Music V1 Flash 0.1.1 (docs/API.md, checked live on
2026-12-12): /api/identity, /api/info readiness, POST /api/sessions with a batch,
paged /events?since=N, /wav, /stop and GET /api/sessions/{id}; and 0.1.2's SheetSage2
path (checked live 2026-12-13): GET /api/cover, POST /api/library/upload, POST
/api/sessions/{id}/score and POST /api/library delete_song. Retake requires a seed as in
0.3.2 (checked live 2026-12-19), and with `until`/`length` as in 0.4.1 (checked live 2026-12-25).
"""
import io
import json
import threading
from pathlib import Path

import httpx
import numpy as np
import pytest
import soundfile as sf

import composer.server.config as config
from composer.server.services import analysis, events, generators, jobs
from composer.server.services.generators import ace_music as am
from composer.tests.conftest import create_test_wav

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
        self.shutdowns = self.wakes = 0
        self.retakes = []
        self.version = "0.4.1"
        self.audio_backend = "pytorch"
        self.pcm_requests = []
        self.stall_at = 0
        self.linger = False      # keeps answering for a while after /api/shutdown
        self.sheetsage = False   # GET /api/cover ready
        self.cover_slow = False  # GET /api/cover does not answer in time
        self.transcribed = 'X:1\nM:4/4\nL:1/16\nQ:1/4=120\nK:C\nV: Vocal\n"Am"z16|'
        self.uploads, self.score_calls, self.deleted = [], [], []

    def script(self, sid):
        s = self.sessions[sid]
        evs = [{"event": "status", "status": "running", "seed": s["seed"], "elapsed": 0.0}]
        if s.get("fork"):
            evs.append({"event": "fork", "source": s["fork"][0], "cut_frame": int(s["fork"][1] * 25),
                        "seconds": round(s["fork"][1] - 0.02, 2), "seed": s["seed"], **s.get("part", {})})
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
            return httpx.Response(200, json={"service": self.service, "version": self.version})
        if path == "/api/info":
            return httpx.Response(200, json={"readiness": self.readiness, "busy": False, "running": [],
                                             "audio_backend": self.audio_backend})
        if path == "/api/shutdown":
            self.shutdowns += 1
            if not self.linger:
                self.ports = set()
            return httpx.Response(202, json={"shutting_down": True})
        if path == "/api/model/wake":
            self.wakes += 1
            self.readiness = "warming"
            return httpx.Response(200, json={"accepted": True})
        if path == "/api/cover":
            if self.cover_slow:
                raise httpx.ReadTimeout("busy", request=request)
            return httpx.Response(200, json={"ready": self.sheetsage, "device": "cuda"})
        if path == "/api/library/upload":
            sid = f"{0xabc000 + len(self.uploads):032x}"
            self.uploads.append((request.headers.get("x-filename"), len(request.content)))
            self.sessions[sid] = {"seed": 1, "shown": 0, "status": "complete", "options": {"caption": ""}, "upload": True}
            return httpx.Response(200, json={"id": sid, "status": "complete", "options": {"abc": True}})
        if path == "/api/library" and request.method == "POST":
            body = json.loads(request.content)
            if body.get("action") == "delete_song":
                self.deleted.append(body["id"])
                self.sessions.pop(body["id"], None)
            return httpx.Response(200, json={"workspaces": [{"id": "default", "name": ""}], "playlists": []})
        if path == "/api/sessions" and request.method == "POST":
            body = json.loads(request.content)
            self.bodies.append(body)
            seed = body.get("seed", 777)
            ids = [f"{len(self.sessions) + i + 1:032x}" for i in range(body.get("batch", 1))]
            for i, sid in enumerate(ids):
                self.sessions[sid] = {"seed": seed + i, "shown": 0, "status": "running" if i == 0 else "queued",
                                      "options": {**body, "seed": seed + i}}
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
                else:                               # stuck after the first stall_at events
                    s["shown"] = max(s["shown"], min(len(script) - 1, self.stall_at))
                visible = [e for e in script[:s["shown"]] if e["seq"] > since][:self.page_size]
                last = script[s["shown"] - 1] if s["shown"] else None
                done = s["shown"] == len(script) and (not visible or visible[-1] is script[-1])
                status = last["status"] if done and last and last["event"] == "status" else "running"
                if status in ("complete", "failed"):
                    s["status"] = status
                return httpx.Response(200, json={"events": visible, "status": status})
            if tail == "retake":
                body = json.loads(request.content)
                if "seed" not in body:     # 0.3.2 answers a retake without a seed with 400 'seed'
                    return httpx.Response(400, json={"error": "'seed'"})
                self.retakes.append((sid, body))
                new = f"{len(self.sessions) + 1:032x}"
                self.sessions[new] = {"seed": body.get("seed", 5), "shown": 0, "status": "running",
                                      "options": s["options"], "fork": (sid, body["seconds"])}
                if "until" in body:        # 0.4.1: the fork event has the part as it was rounded
                    self.sessions[new]["part"] = {"until": body["until"], "length": body.get("length", body["until"] - body["seconds"])}
                return httpx.Response(200, json={"id": new, "status": "running", "options": s["options"]})
            if tail == "score":
                self.score_calls.append(sid)
                if s.get("upload") and not self.sheetsage:
                    return httpx.Response(409, json={"error": "Install SheetSage2 first", "install": True})
                return httpx.Response(200, json={"abc": self.transcribed, "source": "sheetsage2", "seconds": 2.0})
            if tail == "stop":
                self.stops.append(sid)
                s["status"] = "stopped"
                return httpx.Response(200, json={"id": sid, "status": "stopped"})
            if tail == "pcm":
                start, end = int(request.url.params["start"]), int(request.url.params["end"])
                self.pcm_requests.append((sid, start, end))
                return httpx.Response(200, content=np.full((end - start) * 2, 0.25, dtype="<f4").tobytes())
            if tail == "wav":
                return httpx.Response(200, content=wav_bytes(), headers={"content-type": "audio/wav"})
            if tail == "":
                return httpx.Response(200, json={"id": sid, "status": s["status"], "options": s.get("options", {})})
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
    assert set(info["capabilities"]) == {"song", "variations", "retake", "cover", "edit_part"}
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
    stem = filename[:-4]
    assert job["result"]["items"][0]["meta"] == {
        "generator": "ace_music", "mode": "song", "prompt": "synth pop, bright vocal", "seed": 42, "bpm": 124,
        "key": "A minor", "timeSignature": 4, "duration": 1.0, "aceMusicSession": sid,
        "bpmSource": "generator", "keySource": "generator", "midi": f"{stem}.mid", "score": f"{stem}.abc"}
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


# ── Start / stop (the Generate panel's service row) ────────────────────────

@pytest.fixture
def acemusic_cmd(tmp_path, monkeypatch):
    exe = tmp_path / "acemusic.exe"
    exe.write_bytes(b"")
    monkeypatch.setattr(config, "ACE_MUSIC_CMD", str(exe))
    monkeypatch.setattr(config, "ACE_MUSIC_MODELS", "")
    monkeypatch.setattr(config, "ACE_MUSIC_OUT", "")
    monkeypatch.setattr(config, "ACE_MUSIC_LOW_VRAM", True)
    return str(exe)


@pytest.fixture
def launched(fake, monkeypatch):
    calls = []
    monkeypatch.setattr(fake.gen, "_popen", lambda args, **kw: calls.append((args, kw)))
    return calls


def test_controls_follow_the_service_state(fake, acemusic_cmd, monkeypatch):
    fake.gen.available()
    assert fake.gen.state == "ready" and fake.gen.controls() == ["stop"]
    fake.ports = set()
    fake.gen.available()
    assert fake.gen.state == "stopped" and fake.gen.controls() == ["start"]
    monkeypatch.setattr(config, "ACE_MUSIC_CMD", "")
    monkeypatch.setattr(am.shutil, "which", lambda name: None)
    monkeypatch.setenv("USERPROFILE", str(Path(acemusic_cmd).parent / "nohome"))
    assert fake.gen.controls() == []                       # not installed: nothing to start
    fake.ports, fake.readiness = {23765}, "cold"
    fake.gen.available()
    assert fake.gen.controls() == ["start", "stop"]


def test_a_relative_command_is_from_the_repo_root_and_a_missing_one_falls_through(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "ROOT_DIR", tmp_path / "Musica1")   # needn't exist: resolved lexically
    (tmp_path / "ACE-Music" / "bin").mkdir(parents=True)
    exe = tmp_path / "ACE-Music" / "bin" / "acemusic.exe"
    exe.write_bytes(b"")
    monkeypatch.setattr(config, "ACE_MUSIC_CMD", "../ACE-Music/bin/acemusic.exe")
    assert am.AceMusicGenerator.command() == str(exe.resolve())
    exe.unlink()                                   # someone else's checkout: not there
    monkeypatch.setattr(am.shutil, "which", lambda name: "C:/tools/acemusic.exe" if name == "acemusic" else None)
    assert am.AceMusicGenerator.command() == "C:/tools/acemusic.exe"


def test_command_is_found_where_the_installer_puts_it(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "ACE_MUSIC_CMD", "")
    monkeypatch.setattr(am.shutil, "which", lambda name: None)
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    assert am.AceMusicGenerator.command() is None
    (tmp_path / ".local" / "bin").mkdir(parents=True)
    (tmp_path / ".local" / "bin" / "acemusic.exe").write_bytes(b"")
    assert am.AceMusicGenerator.command().endswith("acemusic.exe")


def test_start_launches_the_service_in_low_vram_mode(client, fake, acemusic_cmd, launched, monkeypatch):
    fake.ports = set()
    monkeypatch.setenv("VIRTUAL_ENV", "musica1-venv")
    monkeypatch.setattr(config, "ACE_MUSIC_MODELS", "E:/models")
    monkeypatch.setattr(config, "ACE_MUSIC_OUT", "E:/songs")
    resp = client.post("/api/generators/ace_music/start")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["message"].startswith("Starting ACE Music") and body["state"] == "starting"
    assert body["controls"] == [] and "starting" in body["reason"]
    (args, kw), = launched
    assert args == [acemusic_cmd, "service", "start", "--models", "E:/models", "--out", "E:/songs", "--port", "23765"]
    assert kw["env"]["ACEMUSIC_LOW_VRAM"] == "1" and "VIRTUAL_ENV" not in kw["env"]
    assert kw["stdin"] is am.subprocess.DEVNULL
    # The service comes up and loads its models.
    fake.ports, fake.readiness = {23765}, "warming"
    info = {g["id"]: g for g in client.get("/api/generators?fresh=1").json()}["ace_music"]
    assert info["state"] == "warming" and info["controls"] == ["stop"] and not info["available"]
    # A second Start while it loads launches nothing.
    assert client.post("/api/generators/ace_music/start").json()["message"] == "ACE Music is already starting"
    assert len(launched) == 1


def test_low_vram_can_be_switched_off(fake, acemusic_cmd, launched, monkeypatch):
    fake.ports = set()
    monkeypatch.setattr(config, "ACE_MUSIC_LOW_VRAM", False)
    monkeypatch.delenv("ACEMUSIC_LOW_VRAM", raising=False)
    fake.gen.start()
    assert "ACEMUSIC_LOW_VRAM" not in launched[0][1]["env"]


def test_start_wakes_a_cold_service_and_needs_the_program_otherwise(client, fake, acemusic_cmd, launched, monkeypatch):
    fake.readiness = "cold"
    assert client.post("/api/generators/ace_music/start").status_code == 200
    assert fake.wakes == 1 and not launched
    fake.ports = set()
    monkeypatch.setattr(config, "ACE_MUSIC_CMD", "C:/nowhere/acemusic.exe")
    monkeypatch.setattr(am.shutil, "which", lambda name: None)
    monkeypatch.setenv("USERPROFILE", str(Path(acemusic_cmd).parent / "nohome"))
    resp = client.post("/api/generators/ace_music/start")
    assert resp.status_code == 502 and "not found" in resp.json()["detail"]


def test_stop_frees_the_gpu_and_reports_stopping_until_it_is_gone(client, fake, acemusic_cmd):
    fake.linger = True
    now = {"t": 0.0}
    fake.gen.clock = lambda: now["t"]
    resp = client.post("/api/generators/ace_music/stop")
    assert resp.status_code == 200 and fake.shutdowns == 1
    assert resp.json()["state"] == "stopping" and resp.json()["controls"] == []
    assert "stopping" in fake.gen.available()[1]
    fake.ports = set()                                      # the service ended
    fake.gen.available()
    assert fake.gen.state == "stopped" and fake.gen.controls() == ["start"]
    assert client.post("/api/generators/ace_music/stop").json()["message"] == "ACE Music is not running"


def test_stop_is_refused_while_generating(client, fake):
    fake.stall = True
    fake.gen.poll_seconds = 0.01
    job_id = client.post("/api/generate", json={"generator": "ace_music", "mode": "song",
                                                "params": {"prompt": "x"}}).json()["job_id"]
    for _ in range(300):
        if fake.sessions:
            break
        threading.Event().wait(0.01)
    resp = client.post("/api/generators/ace_music/stop")
    assert resp.status_code == 409 and "cancel the job" in resp.json()["detail"]
    assert fake.shutdowns == 0
    client.post(f"/api/jobs/{job_id}/cancel")
    jobs.wait(job_id, timeout=5)


def test_control_route_rejects_unknown_generators_and_actions(client, fake):
    assert client.post("/api/generators/nope/start").status_code == 404
    assert client.post("/api/generators/ace_music/explode").status_code == 404
    assert client.post("/api/generators/rc_gradio/stop").status_code == 404   # has no controls
    info = {g["id"]: g for g in client.get("/api/generators?fresh=1").json()}
    assert "controls" not in info["rc_gradio"] and info["ace_music"]["controls"] == ["stop"]


# ── Retake (Rewrite From Playhead) ─────────────────────────────────────────

def test_retake_rewrites_a_flash_song_from_a_point(client, fake, tmp_generations):
    first = run_job(client, {"mode": "song", "params": {"prompt": "funk", "duration": 20, "bpm": 110, "seed": 8}})
    source = first["result"]["items"][0]["meta"]["aceMusicSession"]
    job = run_job(client, {"mode": "retake", "params": {
        "source_session": source, "keep_seconds": 8.0, "seed": 99, "prompt": "funk", "bpm": 110,
        "key": "A minor", "time_signature": "4/4"}})       # the timeline sends project values too
    assert job["state"] == "done", job
    assert fake.retakes == [(source, {"seconds": 8.0, "seed": 99})]
    item = job["result"]["items"][0]
    assert item["filename"].startswith("ACE-Music/Songs/") and item["filename"].endswith("_funk_rewrite.wav")
    meta = item["meta"]
    assert meta["mode"] == "retake" and meta["retakeOf"] == source and meta["keptSeconds"] == 7.98   # the real cut
    assert meta["seed"] == 99 and meta["bpm"] == 124 and meta["aceMusicSession"] != source
    assert (tmp_generations / item["filename"]).is_file()


def test_a_retake_with_a_random_seed_sends_one_drawn_up_front(client, fake):
    first = run_job(client, {"mode": "song", "params": {"prompt": "funk", "duration": 20}})
    source = first["result"]["items"][0]["meta"]["aceMusicSession"]
    job = run_job(client, {"mode": "retake", "params": {"source_session": source, "keep_seconds": 8.0, "seed": -1}})
    assert job["state"] == "done", job
    (sid, body), = fake.retakes
    assert sid == source and body["seconds"] == 8.0 and 0 <= body["seed"] < 2**31


@pytest.mark.parametrize("params, words", [
    ({"source_session": "nope", "keep_seconds": 5}, "id of a song"),
    ({"source_session": "f" * 32, "keep_seconds": 5}, "no longer has this song"),
    ({"source_session": "SESSION"}, "keep_seconds is required"),
    ({"source_session": "SESSION", "keep_seconds": 0.5}, "at least 1 s"),
    ({"source_session": "SESSION", "keep_seconds": 19.5}, "at least 1 s"),
])
def test_retake_requests_are_checked(client, fake, params, words):
    first = run_job(client, {"mode": "song", "params": {"prompt": "funk", "duration": 20}})
    sid = first["result"]["items"][0]["meta"]["aceMusicSession"]
    params = {k: (sid if v == "SESSION" else v) for k, v in params.items()}
    resp = client.post("/api/generate", json={"generator": "ace_music", "mode": "retake", "params": params})
    assert resp.status_code == 422 and words in resp.json()["detail"], resp.text


def test_retake_waits_for_the_song_to_finish(client, fake):
    fake.stall = True
    fake.gen.poll_seconds = 0.01
    job_id = client.post("/api/generate", json={"generator": "ace_music", "mode": "song",
                                                "params": {"prompt": "x", "duration": 20}}).json()["job_id"]
    for _ in range(300):
        if fake.sessions:
            break
        threading.Event().wait(0.01)
    sid = next(iter(fake.sessions))
    resp = client.post("/api/generate", json={"generator": "ace_music", "mode": "retake",
                                              "params": {"source_session": sid, "keep_seconds": 5}})
    assert resp.status_code == 422 and "still writing" in resp.json()["detail"]
    client.post(f"/api/jobs/{job_id}/cancel")
    jobs.wait(job_id, timeout=5)


# ── Edit a part of a song ──────────────────────────────────────────────────

LYRICS = "[Verse]\nold words here\n[Chorus]\nsing it again"


def make_song(client, **params):
    job = run_job(client, {"mode": "song", "params": {"prompt": "funk", "duration": 20, "lyrics": LYRICS, "seed": 8, **params}})
    return job["result"]["items"][0]["meta"]["aceMusicSession"]


def test_a_part_is_written_again_and_the_song_says_so(client, fake, tmp_generations):
    source = make_song(client)
    job = run_job(client, {"mode": "edit_part", "params": {
        "source_session": source, "part_start": 8, "part_end": 12.5, "seed": 99, "prompt": "funk", "lyrics": LYRICS,
        "bpm": 110, "key": "A minor", "time_signature": "4/4"}})
    assert job["state"] == "done", job
    # Unchanged words aren't sent: any new text would drop the song's score.
    assert fake.retakes == [(source, {"seconds": 8.0, "until": 12.5, "seed": 99})]
    item = job["result"]["items"][0]
    assert item["filename"].endswith("_edit_funk.wav") and (tmp_generations / item["filename"]).is_file()
    meta = item["meta"]
    assert meta["mode"] == "edit_part" and meta["editOf"] == source and meta["editKind"] == "rewrite"
    assert meta["editPart"] == [7.98, 12.5] and meta["editLength"] == 4.5 and "retakeOf" not in meta   # the real cut
    assert meta["score"].endswith("_edit_funk.abc")
    assert meta["aceMusicSession"] != source


def test_new_words_insert_and_cut(client, fake):
    source = make_song(client)
    new = LYRICS.replace("old words", "new words")
    run_job(client, {"mode": "edit_part", "params": {"source_session": source, "part_start": 8, "part_end": 12, "seed": 1,
                                                     "part_length": 6, "lyrics": new, "prompt": "slow blues"}})
    kinds = []
    for params in ({"part_start": 9, "part_end": 9, "part_length": 8, "lyrics": new},
                   {"part_start": 0, "part_end": 4, "part_length": 0, "lyrics": new, "prompt": "ignored"}):
        job = run_job(client, {"mode": "edit_part", "params": {"source_session": source, "seed": 1, **params}})
        meta = job["result"]["items"][0]["meta"]
        kinds.append(meta["editKind"])
        assert "score" not in meta and "midi" not in meta   # the original's bars no longer match the audio
    assert [body for _, body in fake.retakes] == [
        {"seconds": 8.0, "until": 12.0, "length": 6.0, "seed": 1, "lyrics": new, "caption": "slow blues"},
        {"seconds": 9.0, "until": 9.0, "length": 8.0, "seed": 1, "lyrics": new},
        {"seconds": 0.0, "until": 4.0, "length": 0.0, "seed": 1},
    ]
    assert kinds == ["insert", "cut"]


@pytest.mark.parametrize("params, words", [
    ({"part_start": 5}, "are required"),
    ({"source_session": "nope", "part_start": 5, "part_end": 8}, "id of a song"),
    ({"source_session": "f" * 32, "part_start": 5, "part_end": 8}, "no longer has this song"),
    ({"part_start": 8, "part_end": 5}, "after part_start"),
    ({"part_start": 5, "part_end": 5}, "give the length"),
    ({"part_start": 5, "part_end": 5, "part_length": 0}, "Cut out at least"),
    ({"part_start": 5, "part_end": 8, "part_length": 400}, "long"),
    ({"part_start": 0, "part_end": 4}, "music before"),
    ({"part_start": "x", "part_end": 4}, "part_start"),
])
def test_edit_requests_are_checked(client, fake, params, words):
    params = {"source_session": make_song(client), **params}
    resp = client.post("/api/generate", json={"generator": "ace_music", "mode": "edit_part", "params": params})
    assert resp.status_code == 422 and words in resp.json()["detail"], resp.text
    assert fake.retakes == []


@pytest.mark.parametrize("change, words", [
    ({"version": "0.3.3"}, "0.4.1 or later (this is 0.3.3)"),   # it would ignore `until` and rewrite the rest
    ({"version": ""}, "unknown version"),
    ({"audio_backend": "ggml"}, "PyTorch or MLX"),
])
def test_an_ace_music_that_cant_edit_a_part_is_refused(client, fake, change, words):
    source = make_song(client)
    for key, value in change.items():
        setattr(fake, key, value)
    resp = client.post("/api/generate", json={"generator": "ace_music", "mode": "edit_part", "params": {
        "source_session": source, "part_start": 5, "part_end": 8}})
    assert resp.status_code == 422 and words in resp.json()["detail"], resp.text
    assert fake.retakes == []
    info = next(g for g in client.get("/api/generators?fresh=1").json() if g["id"] == "ace_music")
    assert info["features"]["editPart"] is False


def test_only_a_finished_song_can_be_edited(client, fake):
    source = make_song(client)
    fake.sessions[source]["status"] = "stopped"
    resp = client.post("/api/generate", json={"generator": "ace_music", "mode": "edit_part", "params": {
        "source_session": source, "part_start": 5, "part_end": 8}})
    assert resp.status_code == 422 and "finished song" in resp.json()["detail"]


def test_the_words_of_a_song_can_be_read(client, fake):
    source = make_song(client)
    assert client.get(f"/api/generators/ace_music/song/{source}").json() == {
        "session": source, "status": "complete", "prompt": "funk", "lyrics": LYRICS}
    assert client.get(f"/api/generators/ace_music/song/{'f' * 32}").status_code == 422
    assert client.get("/api/generators/ace_music/song/nope").status_code == 422
    assert client.get(f"/api/generators/rc_gradio/song/{source}").status_code == 404
    fake.readiness = "warming"
    assert client.get(f"/api/generators/ace_music/song/{source}").status_code == 502


def test_version_tuple():
    assert am.version_tuple("0.4.1") == (0, 4, 1) and am.version_tuple("0.10.0-rc1") == (0, 10, 0) and am.version_tuple("") == ()


# ── The score as ABC and MIDI next to the take ─────────────────────────────

def test_the_score_is_kept_as_abc_and_midi(client, fake, tmp_generations):
    fake.score = 'X:1\nM:4/4\nL:1/8\nQ:1/4=120\nK:Am\n"Am"ABcd efga|'
    job = run_job(client, {"mode": "song", "params": {"prompt": "funk", "duration": 10}})
    item = job["result"]["items"][0]
    stem = item["filename"][:-4]
    assert item["midi"] == f"{stem}.mid" == item["meta"]["midi"] and item["meta"]["score"] == f"{stem}.abc"
    assert (tmp_generations / f"{stem}.abc").read_text(encoding="utf-8") == fake.score
    data = (tmp_generations / f"{stem}.mid").read_bytes()
    assert data.startswith(b"MThd")
    assert not list(tmp_generations.rglob(".*.part"))
    clip = next(c for c in client.get("/api/clips").json() if c["filename"] == item["filename"])
    assert clip["midi"] == f"{stem}.mid"                       # the library lists it with the take
    # Deleting the take moves the score too, and Undo brings it back.
    trashed = client.delete(f"/api/clips/{item['filename']}").json()
    assert not (tmp_generations / f"{stem}.abc").exists()
    client.post("/api/clips/restore", json={"trash": trashed["trash"]})
    assert (tmp_generations / f"{stem}.abc").exists() and (tmp_generations / f"{stem}.mid").exists()


def test_no_score_no_files_and_a_broken_score_never_fails_the_take(client, fake, tmp_generations, monkeypatch):
    fake.score = None
    item = run_job(client, {"mode": "song", "params": {"prompt": "a", "write_score": False}})["result"]["items"][0]
    assert item["midi"] is None and "score" not in item["meta"]
    fake.score = "X:1\nK:C\nCDEF|"
    monkeypatch.setattr(am.abc, "abc_to_midi", lambda *a, **k: (_ for _ in ()).throw(ValueError("odd score")))
    job = run_job(client, {"mode": "song", "params": {"prompt": "b"}})
    assert job["state"] == "done" and job["result"]["items"][0]["midi"] is None


# ── Listening while it writes ──────────────────────────────────────────────

def test_the_take_being_written_can_be_heard(client, fake):
    info = {g["id"]: g for g in client.get("/api/generators?fresh=1").json()}
    assert info["ace_music"]["live"] is True and "live" not in info["rc_gradio"]
    assert client.get("/api/generators/ace_music/live").json() == {"active": False}
    assert client.get("/api/generators/ace_music/live/pcm?start=0&end=10").status_code == 409

    fake.stall, fake.stall_at = True, 7     # stuck after both audio events (1 s), before "complete"
    fake.gen.poll_seconds = 0.01
    job_id = client.post("/api/generate", json={"generator": "ace_music", "mode": "song",
                                                "params": {"prompt": "x", "duration": 20}}).json()["job_id"]
    live = {}
    for _ in range(300):
        live = client.get("/api/generators/ace_music/live").json()
        if live.get("takes") and live["takes"][0]["end"]:
            break
        threading.Event().wait(0.01)
    sid = next(iter(fake.sessions))
    assert live == {"active": True, "job_id": job_id, "running": True, "count": 1, "sample_rate": SR, "channels": 2,
                    "takes": [{"session": sid, "take": 1, "end": SR, "done": False}]}
    resp = client.get(f"/api/generators/ace_music/live/pcm?start=0&end={2 * SR}")   # past what exists: cut
    assert resp.status_code == 200 and resp.headers["x-sample-rate"] == "48000"
    assert len(resp.content) == SR * 2 * 4 and fake.pcm_requests == [(sid, 0, SR)]
    assert client.get(f"/api/generators/ace_music/live/pcm?start=0&end=10&session={sid}").status_code == 200
    assert client.get(f"/api/generators/ace_music/live/pcm?start=0&end=10&session={'f' * 32}").status_code == 409
    assert client.get("/api/generators/ace_music/live/pcm?start=5&end=5").status_code == 422
    assert client.get(f"/api/generators/ace_music/live/pcm?start=0&end={33 * SR}").status_code == 422
    assert client.get("/api/generators/rc_gradio/live").status_code == 404
    client.post(f"/api/jobs/{job_id}/cancel")
    jobs.wait(job_id, timeout=5)
    # Kept for a while after the job, so a listener can fetch the rest; then gone.
    after = client.get("/api/generators/ace_music/live").json()
    assert after["active"] and after["running"] is False
    now = fake.gen.clock()
    fake.gen.clock = lambda: now + am.LIVE_KEEP + 1
    assert client.get("/api/generators/ace_music/live").json() == {"active": False}


def test_every_take_of_a_variations_run_stays_listenable(client, fake):
    job = run_job(client, {"mode": "variations", "count": 2, "params": {"prompt": "x", "seed": 3}})
    assert job["state"] == "done"
    live = client.get("/api/generators/ace_music/live").json()
    assert live["running"] is False and [t["take"] for t in live["takes"]] == [1, 2]
    assert all(t["done"] and t["end"] == SR for t in live["takes"])
    first = live["takes"][0]["session"]
    assert client.get(f"/api/generators/ace_music/live/pcm?start=0&end=100&session={first}").status_code == 200
    assert fake.pcm_requests[-1] == (first, 0, 100)


# ── Covers ──────────────────────────────────────────────────────────────────

def test_a_cover_follows_the_score_of_a_flash_take(client, fake, tmp_generations):
    fake.score = 'X:1\nM:4/4\nL:1/8\nQ:1/4=96\nK:G\n"G"GABc dedB|'
    first = run_job(client, {"mode": "song", "params": {"prompt": "folk", "lyrics": "[Verse]\nriver", "duration": 20}})
    take = first["result"]["items"][0]
    job = run_job(client, {"mode": "cover", "params": {
        "prompt": "synthwave", "source_clip": take["filename"], "source_session": take["meta"]["aceMusicSession"],
        "bpm": 120, "key": "C minor", "time_signature": "3/4"}})      # project values: the score decides
    assert job["state"] == "done", job
    body = fake.bodies[-1]
    assert body["score"] == fake.score and body["caption"] == "synthwave"
    assert body["lyrics"] == "[Verse]\nriver"                    # kept from the original song
    assert body["duration"] == 10.0                              # the original's length, at least 10 s (fake: 1 s)
    assert not {"bpm", "keyscale", "timesignature"} & set(body)
    assert job["result"]["items"][0]["meta"]["coverOf"] == take["filename"]

    # A length of its own: a cover in another genre can be longer or shorter than the original.
    job = run_job(client, {"mode": "cover", "params": {"prompt": "acid house", "source_clip": take["filename"], "duration": 330}})
    assert job["state"] == "done" and fake.bodies[-1]["duration"] == 330.0


def test_a_cover_needs_a_take_with_a_score(client, fake, tmp_generations):
    (tmp_generations / "Loops").mkdir()
    create_test_wav(tmp_generations / "Loops" / "beat.wav", duration_s=2.0)
    for params, words in [({"prompt": "x"}, "needs source_clip"),
                          ({"prompt": "x", "source_clip": "Loops/beat.wav"}, "has no score"),
                          ({"prompt": "x", "source_clip": "Loops/missing.wav"}, "not found"),
                          ({"source_clip": "Loops/beat.wav"}, "prompt is required")]:
        resp = client.post("/api/generate", json={"generator": "ace_music", "mode": "cover", "params": params})
        assert resp.status_code == 422 and words in resp.json()["detail"], (params, resp.text)


def test_a_cover_of_any_clip_transcribes_it_with_sheetsage2_once(client, fake, tmp_generations):
    (tmp_generations / "Imported").mkdir()
    create_test_wav(tmp_generations / "Imported" / "my song.wav", duration_s=12.0)
    info = next(g for g in client.get("/api/generators?fresh=1").json() if g["id"] == "ace_music")
    assert info["features"] == {"coverAny": False, "editPart": True}
    fake.sheetsage = True
    fake.gen._cover_status = None
    info = next(g for g in client.get("/api/generators?fresh=1").json() if g["id"] == "ace_music")
    assert info["features"] == {"coverAny": True, "editPart": True}

    job = run_job(client, {"mode": "cover", "params": {"prompt": "jazz trio", "source_clip": "Imported/my song.wav"}})
    assert job["state"] == "done", job
    assert fake.uploads == [("my%20song.wav", (tmp_generations / "Imported" / "my song.wav").stat().st_size)]
    assert fake.deleted == [fake.score_calls[0]]                 # the upload left ACE Music's library again
    body = fake.bodies[-1]
    assert body["score"] == fake.transcribed and body["caption"] == "jazz trio" and body["duration"] == 12.0
    meta = job["result"]["items"][0]["meta"]
    assert meta["coverOf"] == "Imported/my song.wav" and meta["coverScore"] == "sheetsage2"

    # The transcription is cached per file version: a second cover doesn't upload again.
    job2 = run_job(client, {"mode": "cover", "params": {"prompt": "metal", "source_clip": "Imported/my song.wav"}})
    assert job2["state"] == "done" and len(fake.uploads) == 1
    assert fake.bodies[-1]["score"] == fake.transcribed


def test_a_slow_sheetsage2_check_keeps_the_cover_on_offer(client, fake):
    fake.cover_slow = True
    info = next(g for g in client.get("/api/generators?fresh=1").json() if g["id"] == "ace_music")
    assert info["features"]["coverAny"] is True
    assert fake.gen.sheetsage_ready(fresh=True) is True


def test_without_sheetsage2_a_clip_without_a_score_says_how_to_set_it_up(client, fake, tmp_generations):
    (tmp_generations / "Loops").mkdir()
    create_test_wav(tmp_generations / "Loops" / "beat.wav", duration_s=2.0)
    resp = client.post("/api/generate", json={"generator": "ace_music", "mode": "cover",
                                             "params": {"prompt": "x", "source_clip": "Loops/beat.wav"}})
    assert resp.status_code == 422
    assert "acemusic sheetsage2" in resp.json()["detail"] and "CC BY-NC" in resp.json()["detail"]
    assert fake.uploads == []
