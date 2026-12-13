"""The real API responses have exactly the keys e2e/api-shapes.json lists (the e2e mocks use it)."""
import json
from pathlib import Path

from composer.tests.conftest import create_test_wav

SHAPES = json.loads((Path(__file__).resolve().parents[1] / "e2e" / "api-shapes.json").read_text(encoding="utf-8"))


def test_clip_list_items(client, tmp_generations):
    (tmp_generations / "Loops").mkdir()
    create_test_wav(tmp_generations / "Loops" / "a.wav")
    create_test_wav(tmp_generations / "b.wav")
    assert client.post("/api/clips/favorite", json={"filename": "b.wav", "favorite": True}).status_code == 200
    items = client.get("/api/clips").json()
    assert len(items) == 2
    for item in items:
        extra = set(item) - set(SHAPES["clip"])
        assert set(SHAPES["clip"]) <= set(item), item
        assert extra <= set(SHAPES["clipOptional"]), extra
    assert any(i.get("favorite") for i in items)


def test_project_details_and_health(client):
    assert client.put("/api/project/song", json={"version": 2, "tracks": []}).status_code == 200
    rows = client.get("/api/project?details=true").json()
    assert set(rows[0]) == set(SHAPES["projectDetails"])
    assert client.get("/api/project").json() == ["song"]
    assert set(client.get("/api/health").json()) == set(SHAPES["health"])
