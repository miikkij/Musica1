"""Stem separation service and routes (fake engines; the real model is @slow)."""
import sys
import textwrap
import threading
import time
from unittest.mock import patch

import numpy as np
import pytest
import soundfile as sf

from composer.server.services import events, jobs, mlutil, stems

SR = 44100


@pytest.fixture(autouse=True)
def clean_jobs():
    jobs._reset_for_tests()
    yield
    jobs._reset_for_tests()


@pytest.fixture
def song(tmp_generations):
    path = tmp_generations / "Loops" / "song.wav"
    path.parent.mkdir()
    t = np.arange(SR) / SR
    sf.write(str(path), np.stack([np.sin(2 * np.pi * 220 * t), np.sin(2 * np.pi * 330 * t)], 1).astype(np.float32), SR)
    return "Loops/song.wav"


def fake_demucs(src, preset, device, ctx):
    data, sr = sf.read(str(src), dtype="float32", always_2d=True)
    for i in range(1, 5):
        if ctx:
            ctx.raise_if_cancelled()
            ctx.progress(i / 5, "Separating")
    share = data / len(preset.stems)
    return {name: share for name in preset.stems}, sr


def test_presets_listing(client, monkeypatch):
    monkeypatch.setattr(stems, "audio_separator_cmd", lambda: None)
    listed = {p["id"]: p for p in client.get("/api/stems/presets").json()}
    assert set(listed) == {"vocals", "4stem", "6stem", "vocals-roformer"}
    assert listed["4stem"]["stems"] == ["drums", "bass", "other", "vocals"]
    assert listed["vocals-roformer"]["available"] is False
    assert listed["6stem"]["available"] == mlutil.has_module("demucs")


def _h(src_rel):
    import hashlib
    return hashlib.sha1(src_rel.encode()).hexdigest()[:8]


def test_output_dir_slug(tmp_path):
    assert stems.output_dir(tmp_path, "Loops/my song.wav", "4stem") == \
        tmp_path / "Stems" / f"Loops__my_song-{_h('Loops/my song.wav')}" / "4stem"
    assert stems.output_dir(tmp_path, "x.wav", "vocals") == tmp_path / "Stems" / f"x-{_h('x.wav')}" / "vocals"


def test_output_dirs_of_different_sources_never_collide(tmp_path):
    names = ["Loops/a.wav", "Loops__a.wav", "a b.wav", "a_b.wav", "a&b.wav"]
    dirs = {stems.output_dir(tmp_path, n, "4stem") for n in names}
    assert len(dirs) == len(names)


def test_split_job_writes_stems_and_is_cached(client, tmp_generations, song, monkeypatch):
    monkeypatch.setattr(stems, "_separate_demucs", fake_demucs)
    monkeypatch.setattr(stems, "is_available", lambda preset: True)
    seen = []
    with patch.object(events, "publish", side_effect=seen.append):
        resp = client.post("/api/stems", json={"filename": song, "preset": "4stem"})
        assert resp.status_code == 202
        job = jobs.wait(resp.json()["job"]["id"], 10)
    assert job.state == "done", job.error
    result = job.result
    assert result["preset"] == "4stem" and result["source"] == song and result["cached"] is False
    names = [s["filename"] for s in result["stems"]]
    assert names == [f"Stems/Loops__song-{_h('Loops/song.wav')}/4stem/{n}.wav" for n in ("drums", "bass", "other", "vocals")]
    for name in names:
        info = sf.info(str(tmp_generations / name))
        assert info.frames == SR and info.subtype == "FLOAT"
    assert any(e["type"] == "clips_changed" and e["added"] == names for e in seen)
    assert [e["progress"] for e in seen if e["type"] == "job_progress" and e["state"] == "running"][-1] >= 0.8

    again = client.post("/api/stems", json={"filename": song, "preset": "4stem"})
    assert again.status_code == 200 and again.json() == {"status": "done", "result": {**result, "cached": True}}


def test_split_can_be_cancelled(client, song, monkeypatch):
    started = threading.Event()

    def slow(src, preset, device, ctx):
        started.set()
        while True:
            ctx.raise_if_cancelled()
            time.sleep(0.01)

    monkeypatch.setattr(stems, "_separate_demucs", slow)
    monkeypatch.setattr(stems, "is_available", lambda preset: True)
    job_id = client.post("/api/stems", json={"filename": song, "preset": "vocals"}).json()["job"]["id"]
    assert started.wait(5)
    assert client.post(f"/api/jobs/{job_id}/cancel").json()["cancelled"] is True
    assert jobs.wait(job_id, 5).state == "cancelled"


def test_split_errors(client, tmp_generations, song, monkeypatch):
    assert client.post("/api/stems", json={"filename": "nope.wav"}).status_code == 404
    assert client.post("/api/stems", json={"filename": "../x.wav"}).status_code == 400
    assert client.post("/api/stems", json={"filename": song, "preset": "karaoke"}).status_code == 422
    monkeypatch.setattr(stems, "is_available", lambda preset: False)
    resp = client.post("/api/stems", json={"filename": song, "preset": "6stem"})
    assert resp.status_code == 501 and "uv sync --extra audio-ml" in resp.json()["detail"]
    resp = client.post("/api/stems", json={"filename": song, "preset": "vocals-roformer"})
    assert resp.status_code == 501 and "audio-separator" in resp.json()["detail"]


def test_audio_separator_cli_engine(client, tmp_generations, tmp_path, song, monkeypatch):
    fake = tmp_path / "fake_separator.py"
    fake.write_text(textwrap.dedent("""
        import sys, numpy as np, soundfile as sf
        from pathlib import Path
        args = sys.argv[1:]
        src, out = Path(args[0]), Path(args[args.index("--output_dir") + 1])
        assert args[args.index("--model_filename") + 1].startswith("model_bs_roformer")
        data, sr = sf.read(str(src), dtype="float32", always_2d=True)
        sf.write(str(out / f"{src.stem}_(Vocals)_model.wav"), data * 0.25, sr)
        sf.write(str(out / f"{src.stem}_(Instrumental)_model.wav"), data * 0.75, sr)
    """))
    monkeypatch.setattr(stems, "audio_separator_cmd", lambda: [sys.executable, str(fake)])
    resp = client.post("/api/stems", json={"filename": song, "preset": "vocals-roformer"})
    assert resp.status_code == 202
    job = jobs.wait(resp.json()["job"]["id"], 30)
    assert job.state == "done", job.error
    vocals, _ = sf.read(str(tmp_generations / job.result["stems"][0]["filename"]), always_2d=True)
    src, _ = sf.read(str(tmp_generations / song), always_2d=True)
    assert np.allclose(vocals, src * 0.25, atol=1e-3)  # the fake writes 16-bit PCM
    assert job.result["engine"].startswith("audio-separator:")


def test_audio_separator_failure_is_a_job_error(client, tmp_path, song, monkeypatch):
    fake = tmp_path / "broken.py"
    fake.write_text("import sys; print('CUDA out of memory'); sys.exit(3)")
    monkeypatch.setattr(stems, "audio_separator_cmd", lambda: [sys.executable, str(fake)])
    job_id = client.post("/api/stems", json={"filename": song, "preset": "vocals-roformer"}).json()["job"]["id"]
    job = jobs.wait(job_id, 30)
    assert job.state == "error" and "CUDA out of memory" in job.error


def _wait_or_cancel(job_id, timeout):
    """Wait for a job; if it hangs (the bug), cancel it so the fake child is killed."""
    job = jobs.wait(job_id, timeout)
    if job.state not in ("done", "error", "cancelled"):
        jobs.cancel(job_id)
        jobs.wait(job_id, 15)
    return job


def test_audio_separator_chatty_cli_does_not_deadlock(client, tmp_generations, tmp_path, song, monkeypatch):
    fake = tmp_path / "chatty.py"
    fake.write_text(textwrap.dedent("""
        import sys, soundfile as sf
        from pathlib import Path
        args = sys.argv[1:]
        src, out = Path(args[0]), Path(args[args.index("--output_dir") + 1])
        for i in range(3000):                      # ~300 KB: far more than a pipe buffer
            print(f"progress line {i:05d} " + "x" * 80, flush=True)
        data, sr = sf.read(str(src), dtype="float32", always_2d=True)
        sf.write(str(out / f"{src.stem}_(Vocals)_m.wav"), data * 0.5, sr)
        sf.write(str(out / f"{src.stem}_(Instrumental)_m.wav"), data * 0.5, sr)
    """))
    monkeypatch.setattr(stems, "audio_separator_cmd", lambda: [sys.executable, str(fake)])
    job_id = client.post("/api/stems", json={"filename": song, "preset": "vocals-roformer"}).json()["job"]["id"]
    job = _wait_or_cancel(job_id, 30)
    assert job.state == "done", f"{job.state}: {job.error}"


def test_audio_separator_failure_keeps_only_the_log_tail(client, tmp_path, song, monkeypatch):
    fake = tmp_path / "loud_failure.py"
    fake.write_text("import sys\nfor i in range(5000): print('noise ' * 20)\nprint('FINAL: CUDA out of memory')\nsys.exit(2)")
    monkeypatch.setattr(stems, "audio_separator_cmd", lambda: [sys.executable, str(fake)])
    job_id = client.post("/api/stems", json={"filename": song, "preset": "vocals-roformer"}).json()["job"]["id"]
    job = _wait_or_cancel(job_id, 30)
    assert job.state == "error", job.state
    assert "FINAL: CUDA out of memory" in job.error and len(job.error) < 1000


def test_audio_separator_overall_timeout(client, tmp_path, song, monkeypatch):
    fake = tmp_path / "stuck.py"
    fake.write_text("import time\nprint('loading', flush=True)\ntime.sleep(60)")
    monkeypatch.setattr(stems, "audio_separator_cmd", lambda: [sys.executable, str(fake)])
    monkeypatch.setattr(stems, "CLI_TIMEOUT", 1.5)
    t0 = time.monotonic()
    job_id = client.post("/api/stems", json={"filename": song, "preset": "vocals-roformer"}).json()["job"]["id"]
    job = _wait_or_cancel(job_id, 20)
    assert job.state == "error" and "timed out" in job.error, (job.state, job.error)
    assert time.monotonic() - t0 < 15


@pytest.mark.slow
def test_real_demucs_4stem(tmp_generations, song, monkeypatch, tmp_path):
    import composer.server.config as config_module
    from composer.server.config import ROOT_DIR
    monkeypatch.setattr(config_module, "SEPARATOR_MODELS_DIR", ROOT_DIR / "models" / "separator")
    result = stems.separate(tmp_generations, tmp_generations / song, "4stem", device=mlutil.resolve_device())
    total = sum(sf.read(str(tmp_generations / s["filename"]), always_2d=True)[0] for s in result["stems"])
    src, _ = sf.read(str(tmp_generations / song), always_2d=True)
    assert total.shape == src.shape
    assert np.sqrt(np.mean((total - src) ** 2)) < 0.05 * np.sqrt(np.mean(src ** 2))


def test_cancel_kills_the_whole_process_tree_and_stays_cancelled(client, tmp_path, song, monkeypatch):
    """A CLI that spawned a worker: cancel must kill both, and a busy temp dir must not
    turn the cancellation into an error."""
    psutil = pytest.importorskip("psutil")
    pid_file = tmp_path / "grandchild.pid"
    fake = tmp_path / "spawner.py"
    worker = tmp_path / "worker.py"
    worker.write_text(textwrap.dedent("""
        import os, sys, time
        f = open(sys.argv[1], 'w')   # keeps a file in the temp dir open
        open(os.environ['MUSICA1_TEST_PIDFILE'], 'w').write(str(os.getpid()))
        time.sleep(120)
    """))
    fake.write_text(textwrap.dedent("""
        import subprocess, sys, time
        out = sys.argv[sys.argv.index('--output_dir') + 1]
        subprocess.Popen([sys.executable, WORKER, out + '/busy.tmp'])
        print('started', flush=True)
        time.sleep(120)
    """).replace("WORKER", repr(str(worker))))
    monkeypatch.setenv("MUSICA1_TEST_PIDFILE", str(pid_file))
    monkeypatch.setattr(stems, "audio_separator_cmd", lambda: [sys.executable, str(fake)])
    job_id = client.post("/api/stems", json={"filename": song, "preset": "vocals-roformer"}).json()["job"]["id"]
    for _ in range(200):
        if pid_file.exists() and pid_file.read_text():
            break
        time.sleep(0.05)
    grandchild = int(pid_file.read_text())
    assert client.post(f"/api/jobs/{job_id}/cancel").json()["cancelled"] is True
    job = jobs.wait(job_id, 30)
    try:
        assert job.state == "cancelled", (job.state, job.error)
        for _ in range(50):
            if not psutil.pid_exists(grandchild):
                break
            time.sleep(0.1)
        assert not psutil.pid_exists(grandchild), "the CLI's worker process survived the cancel"
    finally:
        if psutil.pid_exists(grandchild):
            psutil.Process(grandchild).kill()
