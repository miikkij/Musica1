"""POST /api/analyze/override: manual key corrections stored in the analysis cache sidecar."""
import pytest

from composer.server.services import analysis, events
from composer.tests.conftest import create_click_track_wav


@pytest.fixture
def clip(tmp_generations):
    path = tmp_generations / "Loops" / "loop.wav"
    path.parent.mkdir()
    create_click_track_wav(path, bpm=120.0, duration_s=8.0)
    return "Loops/loop.wav"


def list_meta(client, name):
    return {c["filename"]: c for c in client.get("/api/clips").json()}[name]["meta"]


def test_override_is_reported_by_analyze_and_clip_list(client, clip, tmp_generations):
    detected = client.post("/api/analyze", json={"filename": clip}).json()["analysis"]
    resp = client.post("/api/analyze/override", json={"filename": clip, "key": "Eb", "scale": "minor"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["key"] == "D#" and body["scale"] == "minor" and body["key_source"] == "manual"
    assert body["meta"]["key"] == "D# minor" and body["meta"]["keySource"] == "manual"

    again = client.post("/api/analyze", json={"filename": clip}).json()["analysis"]
    assert again["key"] == "D#" and again["scale"] == "minor" and again["key_source"] == "manual"
    assert again["detected_key"] == detected["key"] and again["bpm"] == detected["bpm"]
    meta = list_meta(client, clip)
    assert meta["key"] == "D# minor" and meta["keySource"] == "manual" and meta["bpm"] == 120.0

    # The cache file itself keeps the detected key.
    assert analysis.cached(tmp_generations / clip)["key"] == detected["key"]


def test_override_survives_forced_reanalysis(client, clip):
    client.post("/api/analyze/override", json={"filename": clip, "key": "A", "scale": "major"})
    forced = client.post("/api/analyze", json={"filename": clip, "force": True}).json()["analysis"]
    assert forced["key"] == "A" and forced["scale"] == "major" and forced["key_source"] == "manual"


def test_clearing_restores_the_detected_key(client, clip):
    detected = client.post("/api/analyze", json={"filename": clip}).json()["analysis"]
    client.post("/api/analyze/override", json={"filename": clip, "key": "F#", "scale": "major"})
    assert list_meta(client, clip)["key"] == "F# major"
    resp = client.post("/api/analyze/override", json={"filename": clip, "key": None})
    assert resp.status_code == 200
    body = resp.json()
    assert body["key"] == detected["key"] and body["key_source"] == "detected"
    meta = list_meta(client, clip)
    assert "keySource" not in meta
    assert meta["key"] == f"{detected['key']} {detected['scale']}"
    assert "key_source" not in client.post("/api/analyze", json={"filename": clip}).json()["analysis"]
    assert analysis.load_overrides() == {}


def test_override_before_analysis_shows_in_the_list(client, clip, monkeypatch):
    monkeypatch.setattr(analysis, "enqueue", lambda gen_dir, name: None)
    client.post("/api/analyze/override", json={"filename": clip, "key": "C", "scale": "minor"})
    meta = list_meta(client, clip)
    assert meta["key"] == "C minor" and meta["keySource"] == "manual" and meta["bpm"] is None


def test_override_persists_in_the_sidecar(client, clip, tmp_path):
    client.post("/api/analyze/override", json={"filename": clip, "key": "Bb", "scale": "major"})
    sidecar = tmp_path / "cache" / "analysis" / "overrides.json"
    assert sidecar.is_file()
    assert analysis.load_overrides() == {clip: {"key": "A#", "scale": "major"}}
    analysis._reset_for_tests()   # in-memory memo gone: still read from disk
    assert list_meta(client, clip)["key"] == "A# major"


def test_override_publishes_clips_changed(client, clip):
    seen = []
    events.add_listener(seen.append)
    try:
        client.post("/api/analyze/override", json={"filename": clip, "key": "G", "scale": "minor"})
    finally:
        events.remove_listener(seen.append)
    assert any(e.get("type") == "clips_changed" and e.get("analyzed") == [clip] for e in seen)


@pytest.mark.parametrize("body", [
    {"key": "H", "scale": "minor"},
    {"key": "C##", "scale": "minor"},
    {"key": "", "scale": "minor"},
    {"key": "C", "scale": "dorian"},
    {"key": "C"},
    {"key": 5, "scale": "minor"},
])
def test_override_validation(client, clip, body):
    assert client.post("/api/analyze/override", json={"filename": clip, **body}).status_code == 422
    assert analysis.load_overrides() == {}


@pytest.mark.parametrize("name,status", [
    ("missing.wav", 404),
    ("../config.json", 400),
    ("..\\config.json", 400),
    ("C:\\Windows\\win.ini", 400),
    ("/etc/passwd", 400),
    ("Loops/loop.wav:stream", 400),
])
def test_override_rejects_bad_paths(client, clip, name, status):
    resp = client.post("/api/analyze/override", json={"filename": name, "key": "C", "scale": "major"})
    assert resp.status_code == status
    assert analysis.load_overrides() == {}


def test_override_key_is_normalised_path(client, clip):
    client.post("/api/analyze/override", json={"filename": "Loops\\loop.wav", "key": "c#", "scale": "minor"})
    assert analysis.load_overrides() == {clip: {"key": "C#", "scale": "minor"}}
    assert list_meta(client, clip)["key"] == "C# minor"
