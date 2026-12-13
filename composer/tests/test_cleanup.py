"""Disk cleanup: the trash, derived files no project uses, the cache sweep, bounded memos."""
import json
import os
import time

from composer.server.services import analysis, cleanup, library, takes
from composer.tests.conftest import create_test_wav


def make(gen, rel):
    p = gen / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    create_test_wav(p, duration_s=0.2)
    return p


def test_empty_trash_all_or_only_old_entries(client, tmp_generations):
    make(tmp_generations, "Loops/a.wav")
    make(tmp_generations, "Loops/b.wav")
    old = takes.trash_clip(tmp_generations, "Loops/a.wav")
    old_dir = tmp_generations / ".trash" / "20201010-101010"     # an entry from long ago
    (tmp_generations / ".trash" / old["trash"].split("/")[0]).rename(old_dir)
    takes.trash_clip(tmp_generations, "Loops/b.wav")
    past = time.time() - 40 * 86400
    os.utime(old_dir, (past, past))
    summary = client.post("/api/cleanup/report", json={"keep": []}).json()["trash"]
    assert summary["files"] == 2 and summary["bytes"] > 0
    assert cleanup.empty_trash(tmp_generations, older_than_days=30)["removed"] == 1
    assert not old_dir.exists() and cleanup.trash_summary(tmp_generations)["files"] == 1
    res = client.post("/api/cleanup/trash/empty").json()
    assert res["removed"] == 1 and res["failed"] == 0
    assert cleanup.trash_summary(tmp_generations) == {"entries": 0, "files": 0, "bytes": 0, "oldest": None}


def test_unused_derived_files_go_to_the_trash_and_used_ones_stay(client, tmp_generations, tmp_projects):
    make(tmp_generations, "Loops/src.wav")
    used = make(tmp_generations, "Stretched/Loops/src_120bpm_from128bpm.wav")
    open_ = make(tmp_generations, "Stretched/Loops/src_100bpm_from128bpm.wav")
    unused = make(tmp_generations, "Stems/src-abcd1234/4stem/drums.wav")
    (tmp_projects / "song.json").write_text(json.dumps({"tracks": [{"clips": [
        {"filename": "Stretched/Loops/src_120bpm_from128bpm.wav"}]}]}), encoding="utf-8")
    keep = ["Stretched/Loops/src_100bpm_from128bpm.wav"]          # the open project uses it
    report = client.post("/api/cleanup/report", json={"keep": keep}).json()["derived"]
    assert [f["filename"] for f in report["files"]] == ["Stems/src-abcd1234/4stem/drums.wav"]
    res = client.post("/api/cleanup/derived", json={"keep": keep}).json()
    assert res["moved"] == ["Stems/src-abcd1234/4stem/drums.wav"] and res["bytes"] > 0
    assert used.is_file() and open_.is_file() and not unused.exists()
    assert cleanup.trash_summary(tmp_generations)["files"] == 1          # restorable until emptied
    assert (tmp_generations / "Loops/src.wav").is_file()                 # sources are never cleaned


def test_cache_sweep_by_age_and_size_keeps_the_per_file_stores(tmp_path):
    cache = tmp_path / "cache"
    (cache / "analysis").mkdir(parents=True)
    (cache / "peaks").mkdir()
    old = cache / "analysis" / ("a" * 40 + ".json")
    new = [cache / "peaks" / (f"{i:040x}" + ".bin") for i in range(3)]
    old.write_bytes(b"x" * 10)
    for i, f in enumerate(new):
        f.write_bytes(b"y" * 100)
        os.utime(f, (time.time() - 10 + i, time.time() - 10 + i))
    stores = [cache / "analysis" / "overrides.json", cache / "analysis" / "generated.json"]
    for f in stores:
        f.write_text("{}")
    past = time.time() - 200 * 86400
    os.utime(old, (past, past))
    for f in stores:
        os.utime(f, (past, past))
    res = cleanup.sweep_cache(cache, max_bytes=250, max_age_days=180)
    assert res["removed"] == 2                       # the old one by age, the oldest peaks file by size
    assert not old.exists() and not new[0].exists() and new[1].exists() and new[2].exists()
    assert all(f.exists() for f in stores)


def test_clip_list_memos_hold_one_entry_per_file(client, tmp_generations):
    path = make(tmp_generations, "Loops/m.wav")
    for i in range(3):
        os.utime(path, (time.time() + i, time.time() + i))
        client.get("/api/clips")
    assert [k for k in library._meta_cache if k == "Loops/m.wav"] == ["Loops/m.wav"]
    assert all(isinstance(k, str) for k in library._meta_cache)
    assert all(isinstance(k, str) for k in analysis._meta_memo)
