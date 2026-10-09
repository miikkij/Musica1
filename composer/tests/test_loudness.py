"""Loudness targeting: true-peak limiter, LUFS mastering, export options."""
import io

import numpy as np
import pytest
import soundfile as sf

from composer.server.services import loudness

SR = 44100


def noise(seconds, rms_db, seed=0, channels=2):
    rng = np.random.default_rng(seed)
    x = rng.standard_normal((int(seconds * SR), channels)).astype(np.float32)
    return x * np.float32(10 ** (rms_db / 20))


def drums(seconds=6.0, bpm=120):
    """Decaying noise hits: transients with a high crest factor."""
    x = np.zeros((int(seconds * SR), 2), dtype=np.float32)
    rng = np.random.default_rng(3)
    hit = (rng.standard_normal((int(0.15 * SR), 2)) * np.exp(-np.linspace(0, 8, int(0.15 * SR)))[:, None]).astype(np.float32)
    step = int(60 / bpm * SR)
    for start in range(0, len(x) - len(hit), step):
        x[start:start + len(hit)] += hit * 0.9
    return x


def test_limit_holds_the_true_peak_ceiling():
    x = drums() * 3.0  # way over full scale
    out, reduction = loudness.limit(x, SR, -1.0)
    assert loudness.true_peak_db(out) <= -1.0 + 0.01
    assert reduction > 6
    assert out.shape == x.shape and out.dtype == np.float32


def test_limit_is_a_no_op_below_the_ceiling():
    x = noise(1.0, -30)
    out, reduction = loudness.limit(x, SR, -1.0)
    assert reduction == 0.0 and out is x


def test_limiter_gain_is_smooth():
    t = np.arange(SR * 2) / SR
    x = (np.sin(2 * np.pi * 100 * t) * np.where(t > 1, 2.0, 0.5)).astype(np.float32)[:, None]
    out, _ = loudness.limit(x, SR, -1.0)
    with np.errstate(divide="ignore", invalid="ignore"):
        gain = np.where(np.abs(x[:, 0]) > 0.05, out[:, 0] / x[:, 0], np.nan)
    steps = np.abs(np.diff(gain[~np.isnan(gain)]))
    assert np.nanmax(steps) < 0.02  # no clicks: the gain ramps over the 20 ms window


def test_true_peak_sees_inter_sample_peaks():
    # a full-scale sine at fs/4 with a 45 degree phase: samples hit 0.707, the wave hits 1.0
    n = np.arange(4000)
    x = np.sin(np.pi / 2 * n + np.pi / 4).astype(np.float32)[:, None]
    sample_peak = 20 * np.log10(np.abs(x).max())
    assert sample_peak == pytest.approx(-3.0, abs=0.1)
    assert loudness.true_peak_db(x) == pytest.approx(0.0, abs=0.3)


@pytest.mark.parametrize("target", [-14.0, -16.0, -9.0])
def test_master_hits_target_under_the_ceiling(target):
    x = drums() * 0.2 + noise(6.0, -36, seed=1)
    out, report = loudness.master(x, SR, target, -1.0)
    assert loudness.integrated_lufs(out, SR) == pytest.approx(target, abs=0.5)
    assert loudness.true_peak_db(out) <= -1.0 + 0.01
    assert report["lufs_in"] < -20 and report["gain_db"] > 0
    if target == -9.0:
        assert report["limiter_db"] > 0


def test_master_handles_silence():
    out, report = loudness.master(np.zeros((SR, 2), dtype=np.float32), SR, -14.0)
    assert report["lufs_in"] is None and np.all(out == 0)


# ── Export route ────────────────────────────────────────────────────────────

@pytest.fixture
def project(tmp_generations):
    # drums over a noise bed: a realistic crest factor
    sf.write(str(tmp_generations / "drums.wav"), drums() * 0.2 + noise(6.0, -36, seed=1), SR, subtype="FLOAT")
    return {"bpm": 120, "tracks": [{"name": "d", "volume": 1.0, "clips": [
        {"filename": "drums.wav", "startTime": 0, "duration": 6.0, "loopCount": 1}]}]}


def test_export_reports_loudness_without_target(client, project):
    resp = client.post("/api/export", json=project)
    assert resp.status_code == 200
    assert float(resp.headers["x-musica1-lufs"]) < -14
    assert "x-musica1-true-peak" in resp.headers and "x-musica1-loudness" not in resp.headers
    assert "X-Musica1-LUFS" in resp.headers["access-control-expose-headers"]


@pytest.mark.parametrize("via", ["query", "body"])
def test_export_with_target_lufs(client, project, via):
    if via == "query":
        resp = client.post("/api/export?target_lufs=-14&true_peak_limit_db=-1", json=project)
    else:
        resp = client.post("/api/export", json={**project, "target_lufs": -14})
    assert resp.status_code == 200
    assert float(resp.headers["x-musica1-lufs"]) == pytest.approx(-14, abs=0.5)
    assert float(resp.headers["x-musica1-true-peak"]) <= -0.9
    assert resp.headers["x-musica1-loudness"].startswith("target=-14;ceiling=-1;")
    assert "x-musica1-warning" not in resp.headers
    data, sr = sf.read(io.BytesIO(resp.content), dtype="float32", always_2d=True)
    assert loudness.integrated_lufs(data, sr) == pytest.approx(-14, abs=0.5)  # survives 16-bit encoding


def test_loud_mix_with_target_is_limited_not_clipped(client, project, tmp_generations):
    sf.write(str(tmp_generations / "drums.wav"), (drums() * 0.2 + noise(6.0, -36, seed=1)) * 8, SR, subtype="FLOAT")
    resp = client.post("/api/export?target_lufs=-14", json=project)
    assert "x-musica1-warning" not in resp.headers  # neither "clipped" nor "missed the target"
    assert float(resp.headers["x-musica1-true-peak"]) <= -0.9


def test_unreachable_target_is_reported(client, project, tmp_generations):
    sf.write(str(tmp_generations / "drums.wav"), drums() * 0.3, SR, subtype="FLOAT")  # sparse hits only
    resp = client.post("/api/export?target_lufs=-9", json=project)
    assert resp.status_code == 200
    assert float(resp.headers["x-musica1-lufs"]) < -10
    assert float(resp.headers["x-musica1-true-peak"]) <= -0.9
    assert resp.headers["x-musica1-warning"].startswith("Reached ")


@pytest.mark.parametrize("query", ["target_lufs=-3", "target_lufs=-40", "true_peak_limit_db=1"])
def test_export_rejects_bad_loudness_options(client, project, query):
    assert client.post(f"/api/export?{query}", json=project).status_code == 422


def test_export_rejects_bad_body_target(client, project):
    assert client.post("/api/export", json={**project, "target_lufs": "loud"}).status_code == 422
    assert client.post("/api/export", json={**project, "target_lufs": 0}).status_code == 422
