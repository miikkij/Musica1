"""Library culling: favourite takes and delete into a recoverable trash."""
import json
from unittest.mock import patch

from composer.server.services import events
from composer.tests.conftest import create_test_wav


def make(gen, rel, midi=False):
    p = gen / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    create_test_wav(p, duration_s=0.2)
    if midi:
        p.with_name(f"{p.stem}_basic_pitch.mid").write_bytes(b"MThd")
    return p


def listed(client):
    return {c["filename"]: c for c in client.get("/api/clips").json()}


def test_star_and_unstar(client, tmp_generations):
    make(tmp_generations, "Loops/a.wav")
    make(tmp_generations, "Loops/b.wav")
    seen = []
    with patch.object(events, "publish", side_effect=seen.append):
        assert client.post("/api/clips/favorite", json={"filename": "Loops/a.wav", "favorite": True}).json() == {
            "filename": "Loops/a.wav", "favorite": True}
    clips = listed(client)
    assert clips["Loops/a.wav"].get("favorite") is True and "favorite" not in clips["Loops/b.wav"]
    assert seen[0]["type"] == "clips_changed" and seen[0]["favorites"] == ["Loops/a.wav"]
    client.post("/api/clips/favorite", json={"filename": "Loops/a.wav", "favorite": False})
    assert "favorite" not in listed(client)["Loops/a.wav"]
    assert client.post("/api/clips/favorite", json={"filename": "Loops/nope.wav", "favorite": True}).status_code == 404
    assert client.post("/api/clips/favorite", json={"filename": "../x.wav", "favorite": True}).status_code == 400


def test_delete_moves_to_trash_with_midi_and_restore_undoes_it(client, tmp_generations):
    make(tmp_generations, "Loops/take.wav", midi=True)
    client.post("/api/clips/favorite", json={"filename": "Loops/take.wav", "favorite": True})
    seen = []
    with patch.object(events, "publish", side_effect=seen.append):
        resp = client.delete("/api/clips/Loops/take.wav")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["filename"] == "Loops/take.wav"
    assert sorted(body["moved"]) == ["Loops/take.wav", "Loops/take_basic_pitch.mid"]
    assert not (tmp_generations / "Loops/take.wav").exists()
    assert (tmp_generations / ".trash" / body["trash"]).is_file()
    assert "Loops/take.wav" not in listed(client)            # .trash is never listed
    assert seen[0] == {"type": "clips_changed", "added": [], "removed": ["Loops/take.wav"]}

    restored = client.post("/api/clips/restore", json={"trash": body["trash"]})
    assert restored.status_code == 200, restored.text
    assert (tmp_generations / "Loops/take.wav").is_file() and (tmp_generations / "Loops/take_basic_pitch.mid").is_file()
    assert listed(client)["Loops/take.wav"].get("favorite") is True   # the star came back with it
    assert client.post("/api/clips/restore", json={"trash": body["trash"]}).status_code == 404


def test_a_clip_used_by_a_saved_project_needs_force(client, tmp_generations, tmp_projects):
    make(tmp_generations, "pad.wav")
    project = {"version": 2, "tracks": [{"id": "t", "clips": [{"id": "c", "filename": "pad.wav", "startTime": 0}]}]}
    (tmp_projects / "song.json").write_text(json.dumps(project), encoding="utf-8")
    resp = client.delete("/api/clips/pad.wav")
    assert resp.status_code == 409
    assert resp.json()["detail"]["projects"] == ["song"]
    assert (tmp_generations / "pad.wav").is_file()
    assert client.delete("/api/clips/pad.wav?force=true").status_code == 200


def test_delete_refuses_what_it_should_not_touch(client, tmp_generations):
    make(tmp_generations, "Loops/a.wav")
    (tmp_generations / "notes.txt").write_text("x")
    assert client.delete("/api/clips/notes.txt").status_code == 422
    assert client.delete("/api/clips/Loops/missing.wav").status_code == 404
    assert client.delete("/api/clips/..%2Fconfig.json").status_code in (400, 404)
    body = client.delete("/api/clips/Loops/a.wav").json()
    assert client.delete(f"/api/clips/.trash/{body['trash']}").status_code == 422
    assert client.post("/api/clips/restore", json={"trash": "../../x"}).status_code in (400, 404, 422)


def test_delete_guards_on_the_resolved_path(client, tmp_generations):
    make(tmp_generations, "Keybed_Source/C4.wav")
    assert client.delete("/api/clips/Keybed_Source/C4.wav").status_code == 422
    make(tmp_generations, "Loops/a.wav")
    body = client.delete("/api/clips/Loops/a.wav").json()
    upper = ".TRASH/" + body["trash"]
    assert client.delete(f"/api/clips/{upper}").status_code in (404, 422)  # never trash inside the trash
    assert (tmp_generations / ".trash" / body["trash"]).is_file()


def test_restore_only_takes_trashed_wavs(client, tmp_generations):
    make(tmp_generations, "Loops/m.wav", midi=True)
    body = client.delete("/api/clips/Loops/m.wav").json()
    midi_entry = body["trash"].replace("m.wav", "m_basic_pitch.mid")
    assert client.post("/api/clips/restore", json={"trash": midi_entry}).status_code == 422
    assert client.post("/api/clips/restore", json={"trash": body["trash"]}).status_code == 200
    assert (tmp_generations / "Loops/m_basic_pitch.mid").is_file()
