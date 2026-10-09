"""Recursive clip library, Send to Composer, SSE events (contracts 1 and 4)."""
import asyncio
import json
import os
from unittest.mock import MagicMock, patch

import pytest

from composer.server.services import events, library
from composer.tests.conftest import create_test_wav


@pytest.fixture
def tree(tmp_generations):
    g = tmp_generations
    for rel in ["root.wav", "Loops/loop_a.wav", "One_Shots/kick.wav",
                "Batch_Generation/Loops/run1/b1.wav", "Keybed_Source/C4.wav",
                "Batch_Generation/Keybed_Source/D4.wav", "Sampler_Exports/x/y.wav"]:
        (g / rel).parent.mkdir(parents=True, exist_ok=True)
        create_test_wav(g / rel, duration_s=0.5)
    (g / "Loops" / "loop_a_basic_pitch.mid").write_bytes(b"MThd")
    (g / "Loops" / "loop_a.txt").write_text("sidecar")
    return g


@pytest.fixture
def captured_events():
    seen = []
    with patch.object(events, "publish", side_effect=seen.append):
        yield seen


def test_list_is_recursive_with_contract_fields(client, tree):
    clips = {c["filename"]: c for c in client.get("/api/clips").json()}
    assert set(clips) == {"root.wav", "Loops/loop_a.wav", "One_Shots/kick.wav", "Batch_Generation/Loops/run1/b1.wav"}
    c = clips["Loops/loop_a.wav"]
    assert c["name"] == "loop_a" and c["folder"] == "Loops"
    assert c["duration"] == pytest.approx(0.5, abs=0.01)
    assert c["sampleRate"] == 44100
    assert c["modified"] > 0
    assert c["midi"] == "Loops/loop_a_basic_pitch.mid"
    assert clips["root.wav"]["folder"] == "" and clips["root.wav"]["midi"] is None


def test_nested_clips_served(client, tree):
    for path in ("Batch_Generation/Loops/run1/b1.wav", "One_Shots%2Fkick.wav"):
        resp = client.get(f"/api/clips/{path}")
        assert resp.status_code == 200
        assert resp.headers["content-type"] == "audio/wav"


@pytest.mark.parametrize("file", ["loop_a.wav", "Loops/loop_a.wav",
                                  "C:\\Users\\me\\AppData\\Local\\Temp\\gradio\\abc\\loop_a.wav", "/tmp/gradio/x/loop_a.wav"])
def test_notify_accepts_basename_rel_or_cache_path(client, tree, captured_events, file):
    resp = client.post("/api/clips/notify", json={"file": file})
    assert resp.status_code == 200
    assert resp.json()["filename"] == "Loops/loop_a.wav"
    assert captured_events[-1]["type"] == "clip_added"
    assert captured_events[-1]["filename"] == "Loops/loop_a.wav"


@pytest.mark.parametrize("file", ["missing.wav", "../config.json", "*", "..", "notes.txt"])
def test_notify_unknown_is_404(client, tree, captured_events, file):
    assert client.post("/api/clips/notify", json={"file": file}).status_code == 404
    assert captured_events == []


def test_notify_requires_json_body(client, tree):
    assert client.post("/api/clips/notify?file=loop_a.wav").status_code == 422


def test_cors_allows_gradio_on_127(client):
    for origin in ("http://127.0.0.1:7860", "http://localhost:7860"):
        resp = client.options("/api/clips/notify", headers={
            "Origin": origin, "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type"})
        assert resp.headers.get("access-control-allow-origin") == origin


def test_generate_publishes_clip_added(client, tree, captured_events):
    from composer.server.services import generators, jobs
    result = {"status": "ok", "filename": "Loops/loop_a.wav", "audio_path": "x", "midi": None, "ignored": []}
    handle = MagicMock()
    handle.done.return_value = True
    handle.result.return_value = result
    with patch("composer.server.services.gradio_proxy.check_params", return_value=[]),          patch("composer.server.services.gradio_proxy.submit_generation", return_value=handle):
        resp = client.post("/api/generate", json={"prompt": "x"})
        assert resp.status_code == 202
        jobs.wait(resp.json()["job_id"], timeout=5)
    added = [e for e in captured_events if e["type"] == "clip_added"]
    assert added == [{"type": "clip_added", "filename": "Loops/loop_a.wav", "source": "composer",
                      "generator": "rc_gradio", "midi": None, "group": None}]


# ── Pub/sub and SSE framing ─────────────────────────────────────────────────

def test_publish_reaches_subscriber_and_formats_sse():
    async def run():
        async with events.subscribe() as queue:
            assert events.subscriber_count() >= 1
            stream = events.event_stream(queue, keepalive=0.05)
            assert await stream.__anext__() == "retry: 3000\n\n"
            assert await stream.__anext__() == ": keepalive\n\n"
            # publish from another thread, as sync routes do
            await asyncio.to_thread(events.publish, {"type": "job_progress", "pct": 50})
            chunk = await asyncio.wait_for(stream.__anext__(), 1)
            await stream.aclose()
            return chunk
    chunk = asyncio.run(run())
    assert chunk.startswith("data: ") and chunk.endswith("\n\n")
    assert json.loads(chunk[6:]) == {"type": "job_progress", "pct": 50}
    assert events.subscriber_count() == 0


def test_publish_requires_type():
    with pytest.raises(ValueError):
        events.publish({"no": "type"})


def test_slow_subscriber_drops_oldest():
    async def run():
        async with events.subscribe() as queue:
            for i in range(events.QUEUE_SIZE + 5):
                events.publish({"type": "clips_changed", "i": i})
            await asyncio.sleep(0.05)
            return queue.qsize(), queue.get_nowait()["i"]
    size, first = asyncio.run(run())
    assert size == events.QUEUE_SIZE and first == 5


def test_watcher_emits_clips_changed(tree):
    async def run():
        async with events.subscribe() as queue:
            library.ensure_watcher(lambda: tree, interval=0.05)
            await asyncio.sleep(0.15)
            create_test_wav(tree / "Loops" / "new.wav", duration_s=0.2)
            evt = await asyncio.wait_for(queue.get(), 3)
        await asyncio.sleep(0.15)  # watcher notices no subscribers and exits
        return evt
    evt = asyncio.run(run())
    assert evt == {"type": "clips_changed", "added": ["Loops/new.wav"], "removed": []}


def test_events_route_is_sse():
    from composer.server.app import app
    # FastAPI >= 0.14x keeps included routers nested in app.routes, so ask the schema.
    paths = app.openapi()["paths"]
    assert "get" in paths["/api/events"]
