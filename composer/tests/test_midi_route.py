"""The MIDI viewer downloads basic-pitch .mid files through GET /api/clips/{path} (safe_join)."""
import shutil
from pathlib import Path

import pytest

FIXTURE = Path(__file__).resolve().parents[1] / "test" / "fixtures" / "chord-progression.mid"


@pytest.fixture
def midi_file(tmp_generations):
    (tmp_generations / "Loops").mkdir(exist_ok=True)
    dest = tmp_generations / "Loops" / "chords_basic_pitch.mid"
    shutil.copyfile(FIXTURE, dest)
    return dest


def test_serves_a_mid_file_under_generations(client, midi_file):
    resp = client.get("/api/clips/Loops/chords_basic_pitch.mid")
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "audio/midi"
    assert resp.content == midi_file.read_bytes()
    assert resp.content[:4] == b"MThd"


def test_missing_mid_is_404(client, midi_file):
    assert client.get("/api/clips/Loops/nope_basic_pitch.mid").status_code == 404


@pytest.mark.parametrize("path", [
    "/api/clips/..%2Fsecret.mid",
    "/api/clips/%2E%2E%2Fsecret.mid",
    "/api/clips/Loops%5C..%5C..%5Csecret.mid",
    "/api/clips/C:%5Csecret.mid",
    "/api/clips/%2Fsecret.mid",
])
def test_mid_paths_cannot_escape_the_generations_root(client, midi_file, tmp_generations, path):
    (tmp_generations.parent / "secret.mid").write_bytes(b"MThd-secret")
    resp = client.get(path)
    assert resp.status_code in (400, 404)
    assert b"secret" not in resp.content
