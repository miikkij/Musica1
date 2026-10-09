"""Server-side waveform peaks: values, chunking, cache, route and ETag."""
import numpy as np
import pytest
import soundfile as sf

from composer.server.services import peaks

SR = 44100


def test_compute_min_max_across_channels():
    audio = np.zeros((600, 2), dtype=np.float32)
    audio[10, 0] = 1.0     # block 0 max (left)
    audio[300, 1] = -0.5   # block 1 min (right)
    audio[599, 0] = 0.25   # last, partial block
    data = peaks.compute(audio, 256).reshape(-1, 2)
    assert data.dtype == np.int8 and data.shape == (3, 2)
    assert data[0].tolist() == [0, 127]
    assert data[1].tolist() == [-64, 0]
    assert data[2].tolist() == [0, 32]   # zero padding doesn't count, real zeros do


def test_partial_last_block_ignores_padding():
    audio = np.full((300, 1), 0.5, dtype=np.float32)  # block 1 is 44 samples of 0.5
    data = peaks.compute(audio, 256).reshape(-1, 2)
    assert data[1].tolist() == [64, 64]


def test_chunked_file_matches_in_memory(tmp_path, monkeypatch):
    rng = np.random.default_rng(1)
    audio = (rng.uniform(-0.9, 0.9, (10_000, 2))).astype(np.float32)
    path = tmp_path / "noise.wav"
    sf.write(str(path), audio, SR, subtype="FLOAT")
    monkeypatch.setattr(peaks, "BLOCK_FRAMES", 1000)  # several chunks, edges on 256-blocks
    data, sr, frames = peaks._compute_file(path, 256)
    assert (sr, frames) == (SR, 10_000)
    assert np.array_equal(data, peaks.compute(audio, 256))


@pytest.mark.parametrize("spp,ok", [(256, True), (1024, True), (32, True), (100, False), (16, False), (131072, False)])
def test_valid_spp(spp, ok):
    assert peaks.valid_spp(spp) is ok


@pytest.fixture
def clip(tmp_generations):
    t = np.arange(SR * 2) / SR
    path = tmp_generations / "Loops" / "tone.wav"
    path.parent.mkdir()
    sf.write(str(path), (0.5 * np.sin(2 * np.pi * 110 * t)).astype(np.float32), SR)
    return "Loops/tone.wav"


def test_route_returns_binary_peaks(client, clip):
    resp = client.get(f"/api/clips/{clip}/peaks?spp=1024")
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "application/octet-stream"
    assert resp.headers["x-peaks-format"] == "int8-minmax"
    assert resp.headers["x-peaks-sample-rate"] == str(SR)
    assert resp.headers["x-peaks-samples-per-peak"] == "1024"
    assert resp.headers["x-peaks-frames"] == str(SR * 2)
    data = np.frombuffer(resp.content, dtype=np.int8).reshape(-1, 2)
    assert len(data) == -(-SR * 2 // 1024)
    assert 62 <= data[:, 1].max() <= 64 and -64 <= data[:, 0].min() <= -62  # about 0.5 * 127


def test_route_etag_and_cache(client, clip, tmp_generations, monkeypatch):
    first = client.get(f"/api/clips/{clip}/peaks")
    etag = first.headers["etag"]
    assert first.headers["x-peaks-samples-per-peak"] == "256"
    calls = []
    monkeypatch.setattr(peaks, "_compute_file", lambda *a: calls.append(a) or (_ for _ in ()).throw(AssertionError))
    again = client.get(f"/api/clips/{clip}/peaks")
    assert again.content == first.content and not calls  # served from the disk cache
    assert client.get(f"/api/clips/{clip}/peaks", headers={"If-None-Match": etag}).status_code == 304


def test_route_does_not_shadow_clip_serving(client, clip):
    assert client.get(f"/api/clips/{clip}").headers["content-type"] == "audio/wav"


@pytest.mark.parametrize("url,status", [
    ("/api/clips/missing.wav/peaks", 404),
    ("/api/clips/..%5Cconfig.json/peaks", 400),
    ("/api/clips/C:%5CWindows%5Cwin.ini/peaks", 400),
    ("/api/clips/Loops/tone.wav/peaks?spp=100", 422),
])
def test_route_errors(client, clip, url, status):
    assert client.get(url).status_code == status


def test_route_rejects_non_audio(client, tmp_generations):
    (tmp_generations / "notes.wav").write_text("not audio")
    assert client.get("/api/clips/notes.wav/peaks").status_code == 422
