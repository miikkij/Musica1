"""Backend robustness fixes (phase 5 of the 2026-12 plan): config errors, locks, atomic
writes, scan pruning, the watcher, source validation and project saves."""
import asyncio
import json
import threading
import time
from unittest.mock import patch

import numpy as np
import pytest
import soundfile as sf

from composer.server import config
from composer.server.services import events, filecache, gradio_proxy, library
from composer.server.services.generators import GeneratorInputError
from composer.server.services.generators.common import check_source


# ── config.json ──────────────────────────────────────────────────────────────

def test_config_errors_are_readable(tmp_path):
    bad = tmp_path / "config.json"
    bad.write_text('{"generations_directory": "gen",}', encoding="utf-8")
    with pytest.raises(config.ConfigError, match=r"not valid JSON \(line 1"):
        config.load_config(bad)
    bad.write_text("[1, 2]", encoding="utf-8")
    with pytest.raises(config.ConfigError, match="JSON object"):
        config.load_config(bad)
    assert config.load_config(tmp_path / "missing.json") == {}
    good = tmp_path / "ok.json"
    good.write_text('{"gradio_url": "http://127.0.0.1:7860", "name": "Sävel"}', encoding="utf-8")
    assert config.load_config(good)["name"] == "Sävel"


def test_unknown_choice_falls_back_with_a_warning(caplog):
    assert config._choice("gpu", ("auto", "cuda", "cpu"), "audio_ml_device") == "auto"
    assert "audio_ml_device" in caplog.text
    assert config._choice("cpu", ("auto", "cuda", "cpu"), "audio_ml_device") == "cpu"


# ── Gradio client: no network I/O under the state lock ───────────────────────

def test_cached_schema_does_not_wait_for_a_hanging_connect(monkeypatch):
    gradio_proxy.reset_client()
    entered, release = threading.Event(), threading.Event()

    class HangingClient:
        def __init__(self, *a, **kw):
            entered.set()
            release.wait(5)
            raise ConnectionError("gave up")

    monkeypatch.setattr(gradio_proxy, "Client", HangingClient)
    def connect():
        with pytest.raises(gradio_proxy.GenerationError):
            gradio_proxy._get_client()

    t = threading.Thread(target=connect)
    t.start()
    try:
        assert entered.wait(5)
        started = time.monotonic()
        assert gradio_proxy.cached_schema() is None
        assert time.monotonic() - started < 0.5
    finally:
        release.set()
        t.join(5)
        gradio_proxy.reset_client()


# ── Atomic writes and the library scan ───────────────────────────────────────

def test_write_audio_atomic_leaves_no_temp_files(tmp_path):
    target = tmp_path / "Stretched" / "Loops" / "x.wav"
    filecache.write_audio_atomic(target, np.zeros((100, 2), dtype=np.float32), 44100)
    assert sf.info(str(target)).frames == 100
    assert [p.name for p in target.parent.iterdir()] == ["x.wav"]


def test_write_audio_atomic_cleans_up_after_a_failure(tmp_path):
    target = tmp_path / "x.wav"
    with patch("soundfile.write", side_effect=RuntimeError("disk full")):
        with pytest.raises(RuntimeError):
            filecache.write_audio_atomic(target, np.zeros((10, 1), dtype=np.float32), 44100)
    assert list(tmp_path.iterdir()) == []


def test_scan_skips_temp_files_and_excluded_folders(tmp_path):
    for rel in ["Loops/a.wav", "Loops/.tmp-123.wav", "Keybed_Source/C4.wav", ".hidden/b.wav", "c.WAV", "d.txt"]:
        p = tmp_path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"")
    found = sorted(p.relative_to(tmp_path).as_posix() for p in library.iter_audio_files(tmp_path))
    assert found == ["Loops/a.wav", "c.WAV"]


def test_watcher_survives_a_failing_scan(tmp_path, monkeypatch):
    calls = {"n": 0}
    real = library.snapshot

    def flaky(gen_dir):
        calls["n"] += 1
        if calls["n"] == 2:
            raise OSError("folder vanished")
        return real(gen_dir)

    monkeypatch.setattr(library, "snapshot", flaky)
    seen = []
    monkeypatch.setattr(events, "publish", lambda e: seen.append(e))
    subscribers = {"n": 1}
    monkeypatch.setattr(events, "subscriber_count", lambda: subscribers["n"])

    async def run():
        task = asyncio.create_task(library._watch(lambda: tmp_path, 0.01))
        await asyncio.sleep(0.05)                      # scan 2 fails, the loop goes on
        (tmp_path / "new.wav").write_bytes(b"")
        for _ in range(100):
            if seen:
                break
            await asyncio.sleep(0.01)
        subscribers["n"] = 0
        await asyncio.wait_for(task, 2)

    asyncio.run(run())
    assert calls["n"] > 2
    assert seen and seen[0]["added"] == ["new.wav"]


# ── Generator sources ────────────────────────────────────────────────────────

@pytest.mark.parametrize("source, message", [
    ({"project": {"tracks": []}, "start": 0, "end": float("nan")}, "finite"),
    ({"project": {"tracks": []}, "start": float("nan"), "end": 5}, "finite"),
    ({"project": {"tracks": []}, "start": 0}, "start and end"),
    ({"project": {"tracks": ["x"]}, "start": 0, "end": 5}, "objects"),
    ({"project": {"tracks": [{"clips": ["x"]}]}, "start": 0, "end": 5}, "clips must be objects"),
    ({"project": {"tracks": {"a": 1}}, "start": 0, "end": 5}, "list"),
])
def test_bad_project_sources_are_422s(source, message, tmp_generations):
    with pytest.raises(GeneratorInputError, match=message):
        check_source(source)


# ── Project saves ────────────────────────────────────────────────────────────

def test_chunked_project_upload_stops_at_the_limit(client):
    from composer.server.routes.project import MAX_PROJECT_BYTES

    def body():
        chunk = b" " * 65536
        for _ in range(MAX_PROJECT_BYTES // len(chunk) + 2):
            yield chunk

    resp = client.put("/api/project/big", content=body(), headers={"Content-Type": "application/json"})
    assert resp.status_code == 413


def test_project_save_is_atomic_and_round_trips(client, tmp_projects):
    project = {"version": 2, "name": "Sävel", "tracks": []}
    assert client.put("/api/project/song", json=project).status_code == 200
    assert json.loads((tmp_projects / "song.json").read_text(encoding="utf-8")) == project
    assert sorted(p.name for p in tmp_projects.iterdir()) == ["song.json"]  # no temp files left
    assert client.get("/api/project/song").json() == project
