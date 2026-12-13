"""Per-file state follows a take through delete and restore; moves are all-or-nothing."""
import os
import threading
import time

import pytest

from composer.server.services import analysis, filecache, takes
from composer.tests.conftest import create_test_wav


def make(gen, rel, value=0, midi=False):
    p = gen / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    create_test_wav(p, duration_s=0.2, value=value)
    if midi:
        p.with_suffix(".mid").write_bytes(b"MThd")
    return p


def listed(client):
    return {c["filename"]: c for c in client.get("/api/clips").json()}


def test_star_key_and_generator_facts_go_to_the_trash_and_come_back(client, tmp_generations):
    make(tmp_generations, "Imported/song.wav")
    client.post("/api/clips/favorite", json={"filename": "Imported/song.wav", "favorite": True})
    client.post("/api/analyze/override", json={"filename": "Imported/song.wav", "key": "F", "scale": "minor"})
    analysis.set_generated("Imported/song.wav", generator="ace_music", bpm=96)
    clip = listed(client)["Imported/song.wav"]
    assert clip["favorite"] and clip["meta"]["key"] == "F minor" and clip["meta"]["bpm"] == 96

    trashed = client.delete("/api/clips/Imported/song.wav").json()
    assert analysis.get_override("Imported/song.wav") is None and analysis.get_generated("Imported/song.wav") is None
    assert "Imported/song.wav" not in takes.load_favorites()

    # A new file with the same name (an import, a generation) starts clean.
    make(tmp_generations, "Imported/song.wav", value=1000)
    fresh = listed(client)["Imported/song.wav"]
    assert "favorite" not in fresh and fresh["meta"].get("keySource") != "manual" and fresh["meta"].get("bpm") != 96
    assert client.post("/api/clips/restore", json={"trash": trashed["trash"]}).status_code == 409   # it's taken

    os.remove(tmp_generations / "Imported/song.wav")
    assert client.post("/api/clips/restore", json={"trash": trashed["trash"]}).status_code == 200
    back = listed(client)["Imported/song.wav"]
    assert back["favorite"] and back["meta"]["key"] == "F minor" and back["meta"]["keySource"] == "manual"
    assert back["meta"]["bpm"] == 96 and back["meta"]["bpmSource"] == "generator"
    assert not list((tmp_generations / ".trash").rglob(takes.STATE_FILE))   # used up


def test_a_file_in_use_is_409_and_nothing_moves(client, tmp_generations, monkeypatch):
    make(tmp_generations, "Loops/busy.wav", midi=True)
    client.post("/api/clips/favorite", json={"filename": "Loops/busy.wav", "favorite": True})
    real = os.replace

    def refuse_wav(src, dst):
        if str(src).endswith(".wav"):
            raise PermissionError(32, "The process cannot access the file because it is being used")
        return real(src, dst)

    monkeypatch.setattr(takes.os, "replace", refuse_wav)
    resp = client.delete("/api/clips/Loops/busy.wav")
    assert resp.status_code == 409 and "in use" in resp.json()["detail"]
    assert (tmp_generations / "Loops/busy.wav").is_file() and (tmp_generations / "Loops/busy.mid").is_file()  # rolled back
    assert listed(client)["Loops/busy.wav"]["favorite"]                     # state untouched
    assert not list((tmp_generations / ".trash").rglob("*.mid"))


def test_two_deletes_of_one_take_move_it_once(tmp_generations):
    make(tmp_generations, "Loops/twice.wav")
    results, errors = [], []

    def delete():
        try:
            results.append(takes.trash_clip(tmp_generations, "Loops/twice.wav"))
        except takes.TakeError as e:
            errors.append(e.status)

    threads = [threading.Thread(target=delete) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(results) == 1 and errors == [404, 404, 404]
    assert len(list((tmp_generations / ".trash").rglob("twice.wav"))) == 1


def test_a_derived_file_knows_which_source_it_came_from(tmp_path):
    src, out = tmp_path / "x.wav", tmp_path / "Stretched" / "x_120bpm.wav"
    create_test_wav(src, duration_s=0.2)
    out.parent.mkdir()
    create_test_wav(out, duration_s=0.2)
    filecache.record_derived(out, src)
    assert filecache.derived_fresh(out, src)
    # Another file at the source's path, older than the output (a restore keeps mtimes).
    old = time.time() - 3600
    create_test_wav(src, duration_s=0.3)
    os.utime(src, (old, old))
    assert not filecache.derived_fresh(out, src)
    # An output from before the record: the old rule (newer than the source).
    legacy = tmp_path / "Stretched" / "legacy.wav"
    create_test_wav(legacy, duration_s=0.2)
    assert filecache.derived_fresh(legacy, src)
    assert not filecache.derived_fresh(tmp_path / "missing.wav", src)


@pytest.mark.parametrize("store", ["favorite", "key_override", "generated"])
def test_every_store_is_registered(store):
    from composer.server.services import filestate
    assert store in filestate._stores
