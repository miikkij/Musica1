"""tools/songs.py: prompt checks, the request it sends, measuring and a whole batch against a fake Composer."""
import importlib.util
import json
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("songs_tool", ROOT / "tools" / "songs.py")
songs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(songs)

SONG = {"id": "a", "title": "Ä Song / One", "bpm": 100, "key": "D minor", "timeSignature": "3/4", "duration": 60,
        "caption": "Warm folk waltz with a soft female voice, fingerpicked guitar and an upright bass.",
        "lyrics": ["[Verse 1 - Guitar Only]", "I left the kettle on the stove"]}


def levels(entry):
    return [level for level, _ in songs.lint(entry)]


def test_the_library_passes_its_own_check():
    prompts = songs.load_prompts(songs.LIBRARY)
    assert len(prompts) >= 20
    assert {p["id"]: songs.lint(p) for p in prompts if songs.lint(p)} == {}


def test_lint_finds_what_the_model_would_drop():
    assert levels(SONG) == []
    assert levels({**SONG, "lyrics": ["[Intro - Harp]", "", "[Outro]"]})[0] == "error"      # tags alone never reach it
    assert levels({**SONG, "caption": "x" * 4100, "lyrics": ""})[0] == "error"
    assert levels({**SONG, "caption": ""}) == ["error"]
    assert levels({**SONG, "duration": 900}) == ["error"]
    assert levels({**SONG, "lyrics": ""}) == ["warning"]                                    # doesn't say instrumental
    assert levels({**SONG, "lyrics": [*SONG["lyrics"], "(repeat chorus)"]}) == ["warning"]
    assert levels({**SONG, "lyrics": [*SONG["lyrics"], "[Outro - Horns Repeat, Echo Fade]"]}) == []


def test_request_puts_key_and_tempo_in_the_caption_and_the_fields():
    params = songs.request_body(SONG, 7)["params"]
    assert params["prompt"].startswith("D minor, 100 BPM. Warm folk waltz")
    assert (params["key"], params["bpm"], params["time_signature"], params["seed"], params["duration"]) == ("D minor", 100, "3/4", 7, 60)
    assert params["lyrics"] == "[Verse 1 - Guitar Only]\nI left the kettle on the stove"
    assert songs.full_caption({"caption": "Drone"}) == "Drone"


def test_measure_tells_a_cut_from_an_ending(tmp_path):
    sr = 8000
    tone = 0.3 * np.sin(np.arange(20 * sr) * 0.3)
    faded = tone * np.minimum(1, np.linspace(5, 0, len(tone)))
    for name, x in (("cut", tone), ("faded", faded)):
        sf.write(tmp_path / f"{name}.wav", np.stack([x, x], 1), sr)
    assert songs.measure(tmp_path / "cut.wav")["ends_abruptly"] is True
    facts = songs.measure(tmp_path / "faded.wav")
    assert facts["ends_abruptly"] is False and facts["seconds"] == 20.0 and facts["width"] == 0


def test_names_and_folders(tmp_path):
    assert songs.file_name(3, "Ä Song / One", 2, 3) == "03_A_Song_One_take2"
    assert songs.file_name(3, "夜", 1, 1) == "03_Song"
    for bad in ("../x", "/abs", "a//b", "C:/x", ""):
        with pytest.raises(songs.ApiError):
            songs.output_folder(tmp_path, bad)
    out = songs.output_folder(tmp_path, "Games/My Set")
    out.mkdir(parents=True)
    (out / "songs.json").write_text("[]")
    with pytest.raises(songs.ApiError):      # a finished batch is never overwritten
        songs.output_folder(tmp_path, "Games/My Set")


def test_make_runs_first_takes_first_and_reports_failures(tmp_path, monkeypatch, capsys):
    generations = tmp_path / "generations"
    generations.mkdir()
    sf.write(generations / "x.wav", np.random.default_rng(1).normal(0, 0.1, (8000 * 3, 2)), 8000)
    (tmp_path / "config.json").write_text("{}")
    (tmp_path / "mine.json").write_text(json.dumps([SONG, {**SONG, "id": "b", "title": "Two"}]), encoding="utf-8")
    posts, exported = [], []

    class FakeApi(songs.Api):
        def __call__(self, path, body=None, *, post=False, timeout=0):
            if path == "/api/generators":
                return [{"id": "ace_music", "available": True}]
            if path == "/api/generate":
                posts.append(body["params"])
                return {"job_id": str(len(posts))}
            if path == "/api/jobs/4":
                return {"state": "error", "error": "out of memory"}
            return {"state": "done", "result": {"items": [{"filename": "x.wav"}]}}

    monkeypatch.setattr(songs, "ROOT", tmp_path)
    monkeypatch.setattr(songs, "Api", FakeApi)
    monkeypatch.setattr(songs.shutil, "which", lambda name: name)
    monkeypatch.setattr(songs, "export_mp3", lambda src, dst, *a: exported.append(dst.name))
    code = songs.main(["make", "--file", str(tmp_path / "mine.json"), "--takes", "2", "--seed", "50", "--seconds", "30", "--folder", "Out"])
    assert code == 1
    assert [p["seed"] for p in posts] == [50, 50, 51, 51]
    assert {p["duration"] for p in posts} == {30}
    assert exported == ["01_A_Song_One_take1.mp3", "02_Two_take1.mp3", "01_A_Song_One_take2.mp3"]
    rows = json.loads((generations / "ACE-Music" / "MP3" / "Out" / "songs.json").read_text(encoding="utf-8"))
    assert [(r["id"], r["take"], r["request"]["seed"]) for r in rows] == [("a", 1, 50), ("b", 1, 50), ("a", 2, 51)]
    assert "FAILED b take 2: out of memory" in capsys.readouterr().out
