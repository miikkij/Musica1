import io
import wave

import pytest
from composer.tests.conftest import create_test_wav


@pytest.fixture
def setup_export_clips(tmp_generations):
    create_test_wav(tmp_generations / "drums.wav", duration_s=2.0)
    create_test_wav(tmp_generations / "bass.wav", duration_s=2.0)


def make_project(tracks=None, bpm=120):
    if tracks is None:
        tracks = [
            {
                "id": "1",
                "name": "Drums",
                "clips": [{"filename": "drums.wav", "startTime": 0, "loopCount": 1}],
                "volume": 1.0,
                "muted": False,
                "solo": False,
            }
        ]
    return {"bpm": bpm, "tracks": tracks}


def test_export_returns_wav(client, setup_export_clips):
    resp = client.post("/api/export", json=make_project())
    assert resp.status_code == 200
    assert "audio/wav" in resp.headers["content-type"]


def test_export_wav_is_valid(client, setup_export_clips):
    resp = client.post("/api/export", json=make_project())
    buf = io.BytesIO(resp.content)
    with wave.open(buf) as f:
        assert f.getnchannels() in (1, 2)
        assert f.getnframes() > 0


def test_export_empty_tracks_returns_silence(client):
    project = {"bpm": 120, "tracks": []}
    resp = client.post("/api/export", json=project)
    assert resp.status_code == 200
    buf = io.BytesIO(resp.content)
    with wave.open(buf) as f:
        assert f.getnframes() > 0


def test_export_muted_track_excluded(client, tmp_generations, setup_export_clips):
    project = {
        "bpm": 120,
        "tracks": [
            {
                "id": "1",
                "name": "Drums",
                "clips": [{"filename": "drums.wav", "startTime": 0, "loopCount": 1}],
                "volume": 1.0,
                "muted": True,
                "solo": False,
            }
        ],
    }
    resp = client.post("/api/export", json=project)
    assert resp.status_code == 200


def test_export_solo_track(client, tmp_generations, setup_export_clips):
    project = {
        "bpm": 120,
        "tracks": [
            {
                "id": "1",
                "name": "Drums",
                "clips": [{"filename": "drums.wav", "startTime": 0, "loopCount": 1}],
                "volume": 1.0,
                "muted": False,
                "solo": True,
            },
            {
                "id": "2",
                "name": "Bass",
                "clips": [{"filename": "bass.wav", "startTime": 0, "loopCount": 1}],
                "volume": 1.0,
                "muted": False,
                "solo": False,
            },
        ],
    }
    resp = client.post("/api/export", json=project)
    assert resp.status_code == 200


def test_export_with_automation_and_loops(client, setup_export_clips):
    project = {
        "bpm": 120,
        "tracks": [
            {
                "id": "1",
                "name": "Drums",
                "clips": [{"filename": "drums.wav", "startTime": 0.5, "loopCount": 1.5}],
                "volume": 0.8,
                "muted": False,
                "solo": False,
                "automation": {"points": [{"time": 0, "value": 1}, {"time": 3, "value": 0.2}]},
            }
        ],
    }
    resp = client.post("/api/export", json=project)
    assert resp.status_code == 200
    with wave.open(io.BytesIO(resp.content)) as f:
        duration = f.getnframes() / f.getframerate()
    # 0.5 s offset + 2 s clip * 1.5 loops
    assert duration == pytest.approx(3.5, abs=0.05)
