import io
import os
import time
import wave
from unittest.mock import patch

import numpy as np
import pytest
import soundfile as sf

from composer.server.services.audio import DECLICK_SECONDS, fade_gain, mix_down
from composer.tests.conftest import create_test_wav

SR = 44100
# First sample index past the automatic 5 ms de-click fade at a clip start (model/fades.js).
POST_DECLICK = 300


def write_wav(path, data, sr=SR):
    """data: (frames,) mono or (frames, 2) stereo float."""
    path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(path), np.asarray(data, dtype=np.float32), sr, subtype="FLOAT")


def dc(seconds, value=0.5, channels=1, sr=SR):
    n = int(seconds * sr)
    return np.full((n,) if channels == 1 else (n, channels), value, dtype=np.float32)


def read_mix(resp):
    data, sr = sf.read(io.BytesIO(resp.content), dtype="float32", always_2d=True)
    return data, sr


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


def track(clips, **kw):
    return {"id": kw.pop("id", "t"), "clips": clips, **kw}


# ── HTTP behaviour (kept from the original suite) ───────────────────────────

def test_export_returns_wav(client, setup_export_clips):
    resp = client.post("/api/export", json=make_project())
    assert resp.status_code == 200
    assert "audio/wav" in resp.headers["content-type"]


def test_export_wav_is_valid(client, setup_export_clips):
    resp = client.post("/api/export", json=make_project())
    buf = io.BytesIO(resp.content)
    with wave.open(buf) as f:
        assert f.getnchannels() == 2
        assert f.getnframes() > 0


def test_export_empty_tracks_returns_silence(client):
    resp = client.post("/api/export", json={"bpm": 120, "tracks": []})
    assert resp.status_code == 200
    data, _ = read_mix(resp)
    assert len(data) > 0 and not data.any()


def test_export_with_automation_and_loops(client, setup_export_clips):
    project = make_project([track([{"filename": "drums.wav", "startTime": 0.5, "loopCount": 1.5}],
                                  volume=0.8, automation={"points": [{"time": 0, "value": 1}, {"time": 3, "value": 0.2}]})])
    resp = client.post("/api/export", json=project)
    assert resp.status_code == 200
    with wave.open(io.BytesIO(resp.content)) as f:
        duration = f.getnframes() / f.getframerate()
    # 0.5 s offset + 2 s clip * 1.5 loops
    assert duration == pytest.approx(3.5, abs=0.01)


def test_missing_clip_files_are_listed(client, setup_export_clips):
    project = make_project([track([{"filename": "drums.wav", "startTime": 0},
                                   {"filename": "Loops/gone.wav", "startTime": 1},
                                   {"filename": "lost.wav", "startTime": 2}])])
    resp = client.post("/api/export", json=project)
    assert resp.status_code == 422
    detail = resp.json()["detail"]
    assert "Loops/gone.wav" in detail and "lost.wav" in detail and "drums.wav" not in detail


def test_mp3_without_ffmpeg_is_501(client, setup_export_clips):
    with patch("composer.server.routes.export.shutil.which", return_value=None):
        resp = client.post("/api/export?format=mp3", json=make_project())
    assert resp.status_code == 501
    assert "FFmpeg" in resp.json()["detail"]


def test_unknown_format_rejected(client, setup_export_clips):
    assert client.post("/api/export?format=ogg", json=make_project()).status_code == 422


# ── Gain law (contract 2) ───────────────────────────────────────────────────

def test_master_track_and_automation_multiply(tmp_generations):
    write_wav(tmp_generations / "dc.wav", dc(2.0, 0.5, channels=2))
    project = {"masterVolume": 0.5, "tracks": [track(
        [{"filename": "dc.wav", "startTime": 0}], volume=0.8,
        automation=[{"time": 0.0, "value": 1.0}, {"time": 1.0, "value": 0.0}])]}
    mix = mix_down(project, tmp_generations).audio
    # t=10 ms (past the 5 ms de-click ramp): 0.5 * 0.5 * 0.8 * automation 0.99
    assert mix[SR // 100, 0] == pytest.approx(0.2 * 0.99, abs=1e-4)
    # t=0.5: automation 0.5 → 0.1
    assert mix[SR // 2, 0] == pytest.approx(0.1, abs=1e-3)
    # after the last point the value holds (0)
    assert abs(mix[int(1.5 * SR), 0]) < 1e-6


def test_automation_holds_first_value_before_first_point(tmp_generations):
    write_wav(tmp_generations / "dc.wav", dc(2.0, 0.5, channels=2))
    project = {"tracks": [track([{"filename": "dc.wav", "startTime": 0}],
                                automation={"points": [{"time": 1.0, "value": 0.5}, {"time": 2.0, "value": 1.0}]})]}
    mix = mix_down(project, tmp_generations).audio
    assert mix[POST_DECLICK, 0] == pytest.approx(0.25, abs=1e-4)


def test_no_automation_means_unity(tmp_generations):
    write_wav(tmp_generations / "dc.wav", dc(1.0, 0.5, channels=2))
    mix = mix_down({"tracks": [track([{"filename": "dc.wav", "startTime": 0}], automation=[])]}, tmp_generations).audio
    assert mix[POST_DECLICK, 0] == pytest.approx(0.5, abs=1e-5)


def test_mute_and_solo(tmp_generations):
    write_wav(tmp_generations / "a.wav", dc(1.0, 0.25, channels=2))
    write_wav(tmp_generations / "b.wav", dc(1.0, 0.5, channels=2))
    a = track([{"filename": "a.wav", "startTime": 0}], id="a")
    b = track([{"filename": "b.wav", "startTime": 0}], id="b")
    i = POST_DECLICK
    assert mix_down({"tracks": [a, {**b, "mute": True}]}, tmp_generations).audio[i, 0] == pytest.approx(0.25)
    assert mix_down({"tracks": [a, {**b, "muted": True}]}, tmp_generations).audio[i, 0] == pytest.approx(0.25)
    assert mix_down({"tracks": [a, {**b, "solo": True}]}, tmp_generations).audio[i, 0] == pytest.approx(0.5)


# ── Pan (StereoPannerNode equal-power law) ──────────────────────────────────

@pytest.mark.parametrize("pan", [-1.0, -0.5, 0.0, 0.3, 1.0])
def test_pan_mono_source(tmp_generations, pan):
    write_wav(tmp_generations / "m.wav", dc(0.5, 0.8))
    mix = mix_down({"tracks": [track([{"filename": "m.wav", "startTime": 0}], pan=pan)]}, tmp_generations).audio
    mix = mix[POST_DECLICK:]
    x = (pan + 1) / 2
    assert mix[0, 0] == pytest.approx(0.8 * np.cos(x * np.pi / 2), abs=1e-4)
    assert mix[0, 1] == pytest.approx(0.8 * np.sin(x * np.pi / 2), abs=1e-4)
    # equal power: total energy constant
    assert mix[0, 0] ** 2 + mix[0, 1] ** 2 == pytest.approx(0.64, abs=1e-3)


def test_pan_stereo_source(tmp_generations):
    lr = np.stack([dc(0.5, 0.4), dc(0.5, 0.2)], axis=1)
    write_wav(tmp_generations / "s.wav", lr)
    clip = [{"filename": "s.wav", "startTime": 0}]
    i = POST_DECLICK
    center = mix_down({"tracks": [track(clip, pan=0)]}, tmp_generations).audio[i]
    assert center == pytest.approx([0.4, 0.2], abs=1e-4)
    hard_left = mix_down({"tracks": [track(clip, pan=-1)]}, tmp_generations).audio[i]
    assert hard_left == pytest.approx([0.6, 0.0], abs=1e-4)
    right = mix_down({"tracks": [track(clip, pan=0.5)]}, tmp_generations).audio[i]
    g = np.pi / 4  # pan 0.5 → x = 0.5
    assert right == pytest.approx([0.4 * np.cos(g), 0.2 + 0.4 * np.sin(g)], abs=1e-4)


def test_mono_clip_upmixed_when_track_has_stereo(tmp_generations):
    write_wav(tmp_generations / "m.wav", dc(0.5, 0.3))
    write_wav(tmp_generations / "s.wav", dc(0.5, 0.1, channels=2))
    mix = mix_down({"tracks": [track([{"filename": "m.wav", "startTime": 0},
                                      {"filename": "s.wav", "startTime": 0}])]}, tmp_generations).audio
    assert mix[POST_DECLICK] == pytest.approx([0.4, 0.4], abs=1e-4)


def test_mono_clip_not_overlapping_stereo_keeps_the_mono_pan_law(tmp_generations):
    """Browser: a mono source alone in the panner is panned as mono (-3 dB per side at centre);
    it is only up-mixed while a stereo source plays at the same time."""
    write_wav(tmp_generations / "m.wav", dc(0.5, 0.3))
    write_wav(tmp_generations / "s.wav", dc(0.5, 0.1, channels=2))
    clips = [{"filename": "s.wav", "startTime": 0}, {"filename": "m.wav", "startTime": 1.0}]
    mix = mix_down({"tracks": [track(clips)]}, tmp_generations).audio
    assert mix[SR // 4] == pytest.approx([0.1, 0.1], abs=1e-4)                       # stereo clip alone
    g = np.float32(np.cos(np.pi / 4))
    assert mix[SR + SR // 4] == pytest.approx([0.3 * g, 0.3 * g], abs=1e-4)        # mono clip alone
    # same answer as the mono clip on a track of its own
    alone = mix_down({"tracks": [track([{"filename": "m.wav", "startTime": 1.0}])]}, tmp_generations).audio
    assert mix[SR + SR // 4] == pytest.approx(alone[SR + SR // 4], abs=1e-5)


def test_mono_upmix_only_where_stereo_overlaps_with_pan(tmp_generations):
    write_wav(tmp_generations / "m.wav", dc(1.0, 0.3))
    write_wav(tmp_generations / "s.wav", dc(0.5, 0.1, channels=2))
    clips = [{"filename": "m.wav", "startTime": 0}, {"filename": "s.wav", "startTime": 0}]
    mix = mix_down({"tracks": [track(clips, pan=-1)]}, tmp_generations).audio
    assert mix[SR // 4] == pytest.approx([0.8, 0.0], abs=1e-4)          # up-mixed, stereo law: L+R to the left
    assert mix[SR // 2 + SR // 4] == pytest.approx([0.3, 0.0], abs=1e-4)  # mono law, hard left: gain 1


# ── Clip placement ──────────────────────────────────────────────────────────

def test_offset_duration_and_fractional_loops(tmp_generations):
    ramp = np.linspace(0, 1, SR, endpoint=False, dtype=np.float32)  # 1 s, value == time
    write_wav(tmp_generations / "Loops" / "ramp.wav", ramp)
    clip = {"filename": "Loops/ramp.wav", "startTime": 1.0, "offset": 0.25, "duration": 0.5, "loopCount": 2.5}
    mix = mix_down({"tracks": [track([clip], pan=-1)]}, tmp_generations).audio[:, 0]  # hard-left: mono gain 1
    assert len(mix) == int(1.0 * SR + 1.25 * SR)
    assert not mix[: SR].any()
    assert mix[SR] == 0                                        # de-click ramp starts at 0
    assert mix[SR + POST_DECLICK] == pytest.approx(0.25 + POST_DECLICK / SR, abs=1e-3)  # starts at offset
    assert mix[SR + SR // 2 - 1] == pytest.approx(0.75, abs=1e-3)
    assert mix[SR + SR // 2] == pytest.approx(0.25, abs=1e-3)  # loops back
    assert mix[-POST_DECLICK] == pytest.approx(0.5 - POST_DECLICK / SR, abs=1e-3)  # half of 3rd loop


def test_resamples_other_rates(tmp_generations):
    write_wav(tmp_generations / "lo.wav", dc(1.0, 0.5, sr=22050), sr=22050)
    result = mix_down({"tracks": [track([{"filename": "lo.wav", "startTime": 0}])]}, tmp_generations)
    assert result.sample_rate == SR
    assert len(result.audio) == pytest.approx(SR, abs=64)


# ── Normalisation and clip guard ────────────────────────────────────────────

def test_normalize_off_by_default(client, tmp_generations):
    write_wav(tmp_generations / "q.wav", dc(0.5, 0.1, channels=2))
    project = {"tracks": [track([{"filename": "q.wav", "startTime": 0}])]}
    data, _ = read_mix(client.post("/api/export", json=project))
    assert np.max(np.abs(data)) == pytest.approx(0.1, abs=1e-3)

    resp = client.post("/api/export?normalize=true", json=project)
    assert resp.headers["X-Musica1-Normalized"] == "true"
    data, _ = read_mix(resp)
    assert np.max(np.abs(data)) == pytest.approx(10 ** (-1 / 20), abs=1e-3)

    data, _ = read_mix(client.post("/api/export", json={**project, "normalize": True}))
    assert np.max(np.abs(data)) == pytest.approx(10 ** (-1 / 20), abs=1e-3)


def test_clip_guard_warns(client, tmp_generations):
    write_wav(tmp_generations / "loud.wav", dc(0.5, 0.9, channels=2))
    clips = [{"filename": "loud.wav", "startTime": 0}]
    project = {"tracks": [track(clips, id="a"), track(clips, id="b")]}
    resp = client.post("/api/export", json=project)
    assert resp.status_code == 200
    assert "limited" in resp.headers["X-Musica1-Warning"]
    assert float(resp.headers["X-Musica1-Peak-dBFS"]) > 0
    data, _ = read_mix(resp)
    assert np.max(np.abs(data)) <= 1.0


# ── Performance ─────────────────────────────────────────────────────────────

@pytest.mark.perf
def test_120s_clip_with_automation_is_fast(tmp_generations):
    rng = np.random.default_rng(0)
    write_wav(tmp_generations / "long.wav", (rng.standard_normal((120 * SR, 2)) * 0.1).astype(np.float32))
    project = {"tracks": [track([{"filename": "long.wav", "startTime": 0}], volume=0.9, pan=0.2,
                                automation=[{"time": t, "value": (t % 7) / 7} for t in range(0, 120, 3)])]}
    mix_down(project, tmp_generations)  # warm-up (imports, page cache)
    timings = []
    for _ in range(3):  # best of 3: robust to a busy machine
        t0 = time.perf_counter()
        mix_down(project, tmp_generations)
        timings.append(time.perf_counter() - t0)
    # MUSICA1_PERF_FACTOR loosens the bound on slower machines (the nightly CI runner uses 5).
    bound = 0.2 * float(os.environ.get("MUSICA1_PERF_FACTOR", "1"))
    assert min(timings) < bound, f"mix took {min(timings):.3f}s, bound {bound:.2f}s (old chunked pydub path: ~4.25s)"


# ── Over-0 dBFS mixes are limited, not hard-clipped (review fix) ────────────

def sine(seconds, freq=220.0, amp=0.9, sr=SR):
    t = np.arange(int(seconds * sr)) / sr
    mono = (amp * np.sin(2 * np.pi * freq * t)).astype(np.float32)
    return np.stack([mono, mono], axis=1)


def test_hot_mix_is_limited_to_minus_1_dbfs_not_clipped(client, tmp_generations):
    write_wav(tmp_generations / "s.wav", sine(1.0))
    clips = [{"filename": "s.wav", "startTime": 0}]
    project = {"tracks": [track(clips, id="a"), track(clips, id="b")]}   # 1.8 peak
    resp = client.post("/api/export", json=project)
    assert resp.status_code == 200
    data, _ = read_mix(resp)
    assert np.max(np.abs(data)) <= 10 ** (-1 / 20) + 2e-3
    # Gain reduction keeps the waveform shape; hard clipping at 1.0 would flatten the tops.
    ref = sine(1.0, amp=1.8)[:, 0]
    ref = ref * fade_gain(np.arange(len(ref)) / SR, DECLICK_SECONDS, DECLICK_SECONDS, len(ref) / SR)  # de-click ramps
    corr = np.corrcoef(data[:, 0], ref)[0, 1]
    assert corr > 0.999, corr
    warning = resp.headers["X-Musica1-Warning"]
    assert "limited" in warning and "Loudness" in warning
    assert float(resp.headers["X-Musica1-Peak-dBFS"]) > 0


@pytest.mark.parametrize("value, normalized", [("false", "false"), ("true", "true"), (False, "false"), (True, "true"),
                                               (0, "false"), (1, "true")])
def test_normalize_in_body_is_a_real_bool(client, tmp_generations, value, normalized):
    write_wav(tmp_generations / "q.wav", dc(0.5, 0.1, channels=2))
    project = {"tracks": [track([{"filename": "q.wav", "startTime": 0}])], "normalize": value}
    resp = client.post("/api/export", json=project)
    assert resp.status_code == 200
    assert resp.headers["X-Musica1-Normalized"] == normalized


def test_normalize_garbage_is_422(client, tmp_generations):
    write_wav(tmp_generations / "q.wav", dc(0.5, 0.1, channels=2))
    project = {"tracks": [track([{"filename": "q.wav", "startTime": 0}])], "normalize": "maybe"}
    assert client.post("/api/export", json=project).status_code == 422


@pytest.mark.parametrize("query", ["start=0.5&end=0.50001&target_lufs=-14", "start=3&end=3.00001&target_lufs=-14",
                                   "start=0.5&end=0.50001"])
def test_empty_range_is_422(client, tmp_generations, query):
    write_wav(tmp_generations / "q.wav", dc(1.0, 0.3, channels=2))
    project = {"tracks": [track([{"filename": "q.wav", "startTime": 0}])]}
    resp = client.post(f"/api/export?{query}", json=project)
    assert resp.status_code == 422 and "empty" in resp.json()["detail"]


def test_muted_clip_is_not_exported(tmp_generations):
    write_wav(tmp_generations / "a.wav", dc(0.5, 0.4, channels=2))
    write_wav(tmp_generations / "b.wav", dc(0.5, 0.2, channels=2))
    clips = [{"filename": "a.wav", "startTime": 0, "mute": True}, {"filename": "b.wav", "startTime": 0}]
    mix = mix_down({"tracks": [track(clips)]}, tmp_generations).audio
    assert mix[POST_DECLICK] == pytest.approx([0.2, 0.2], abs=1e-4)


# ── Render window, length cap, memory (phase 4 of the 2026-12 plan) ────────────

def test_window_render_matches_the_same_part_of_a_full_render(tmp_generations):
    rng = np.random.default_rng(3)
    write_wav(tmp_generations / "n.wav", (rng.standard_normal((SR, 2)) * 0.1).astype(np.float32))
    write_wav(tmp_generations / "m.wav", rng.standard_normal(SR // 2) * 0.1)
    project = {"masterVolume": 0.8, "tracks": [
        track([{"filename": "n.wav", "startTime": 0.25, "loopCount": 2.5, "fadeIn": 0.1, "fadeOut": 0.3}],
              id="a", pan=0.3, automation=[{"time": 0.5, "value": 1}, {"time": 2.0, "value": 0.2}]),
        track([{"filename": "m.wav", "startTime": 1.0, "phase": 0.1, "loopCount": 3},
               {"filename": "n.wav", "startTime": 1.6}], id="b", pan=-0.5),
    ]}
    full = mix_down(project, tmp_generations, limit=False).audio
    a, b = int(round(1.2 * SR)), int(round(2.7 * SR))
    part = mix_down(project, tmp_generations, limit=False, start=1.2, end=2.7).audio
    assert part.shape == (b - a, 2)
    np.testing.assert_allclose(part, full[a:b], atol=1e-6)
    # past the end is silence
    c = int(round(2.5 * SR))
    tail = mix_down(project, tmp_generations, limit=False, start=2.5, end=6.0).audio
    assert len(full) < 6 * SR and tail.shape == (int(round(6.0 * SR)) - c, 2)
    np.testing.assert_allclose(tail[: len(full) - c], full[c:], atol=1e-6)
    assert not tail[len(full) - c:].any()


def test_render_length_is_capped(client, tmp_generations):
    from composer.server.services.audio import MAX_RENDER_SECONDS, RenderTooLongError
    write_wav(tmp_generations / "d.wav", dc(1.0))
    looped = {"tracks": [track([{"filename": "d.wav", "startTime": 0, "duration": 1, "loopCount": 1e9}])]}
    with pytest.raises(RenderTooLongError):
        mix_down(looped, tmp_generations)
    resp = client.post("/api/export", json=looped)
    assert resp.status_code == 422 and "limit" in resp.json()["detail"]
    ok = {"tracks": [track([{"filename": "d.wav", "startTime": 0}])]}
    resp = client.post(f"/api/export?end={MAX_RENDER_SECONDS + 1}", json=ok)
    assert resp.status_code == 422
    # a clip whose length comes from the file (no duration) is checked after decoding
    far = {"tracks": [track([{"filename": "d.wav", "startTime": MAX_RENDER_SECONDS + 5}])]}
    assert client.post("/api/export", json=far).status_code == 422


def test_automation_is_sample_accurate_past_2_pow_24_frames(tmp_generations):
    # float32 frame numbers stop being exact at 2^24 (about 6:20 at 44.1 kHz)
    write_wav(tmp_generations / "d.wav", dc(1.0, value=1.0))
    t0 = 400.0
    project = {"tracks": [track(
        [{"filename": "d.wav", "startTime": t0, "fadeIn": 0, "fadeOut": 0}],
        automation=[{"time": t0, "value": 0.0}, {"time": t0 + 1.0, "value": 1.0}],
    )]}
    mix = mix_down(project, tmp_generations, limit=False, start=t0, end=t0 + 1.0).audio[:, 0]
    k = np.arange(POST_DECLICK, SR - POST_DECLICK)
    pan_l = np.float32(np.cos(np.pi / 4))  # mono, centred: equal-power
    np.testing.assert_allclose(mix[k], (k / SR) * pan_l, atol=2e-6)


def test_chunked_true_peak_matches_one_pass():
    from scipy.signal import resample_poly
    from composer.server.services import loudness
    rng = np.random.default_rng(5)
    x = (rng.standard_normal((loudness._BLOCK * 2 + 777, 2)) * 0.3).astype(np.float32)
    up = resample_poly(x, loudness.OVERSAMPLE, 1, axis=0)
    env = np.abs(up).max(axis=1)[: len(x) * loudness.OVERSAMPLE].reshape(len(x), -1).max(axis=1)
    np.testing.assert_allclose(loudness._oversampled_peaks(x), np.maximum(env, np.abs(x).max(axis=1)), atol=1e-6)


def test_start_past_the_end_without_end_is_a_422_not_a_500(client, tmp_generations):
    write_wav(tmp_generations / "d.wav", dc(1.0))
    resp = client.post("/api/export?start=5", json={"tracks": [track([{"filename": "d.wav", "startTime": 0}])]})
    assert resp.status_code == 422


# ── Per-track stems and WAV sample formats ──────────────────────────────────

def test_unlimited_float_stems_add_up_to_the_unlimited_mix(client, tmp_generations):
    write_wav(tmp_generations / "s.wav", sine(1.0))
    clips = [{"filename": "s.wav", "startTime": 0}]
    a, b = track(clips, id="a"), track(clips, id="b")
    query = "?limit=false&subtype=FLOAT"
    mix = client.post(f"/api/export{query}", json={"tracks": [a, b]})
    stems = [client.post(f"/api/export{query}", json={"tracks": [t]}) for t in (a, b)]
    mix_data, _ = read_mix(mix)
    stem_sum = sum(read_mix(s)[0] for s in stems)
    assert np.max(np.abs(mix_data)) > 1.5                    # the 1.8 peak is kept, not limited
    assert np.max(np.abs(mix_data - stem_sum)) < 1e-5
    assert "X-Musica1-Warning" not in mix.headers
    assert sf.info(io.BytesIO(mix.content)).subtype == "FLOAT"


def test_an_unlimited_integer_wav_warns_about_clipped_peaks(client, tmp_generations):
    write_wav(tmp_generations / "s.wav", sine(1.0))
    clips = [{"filename": "s.wav", "startTime": 0}]
    resp = client.post("/api/export?limit=false&subtype=PCM_24", json={"tracks": [track(clips, id="a"), track(clips, id="b")]})
    assert sf.info(io.BytesIO(resp.content)).subtype == "PCM_24"
    assert "clipped" in resp.headers["X-Musica1-Warning"] and "32-bit float" in resp.headers["X-Musica1-Warning"]


def test_wav_sample_format_and_the_default(client, setup_export_clips):
    assert sf.info(io.BytesIO(client.post("/api/export", json=make_project()).content)).subtype == "PCM_16"
    assert sf.info(io.BytesIO(client.post("/api/export?subtype=PCM_24", json=make_project()).content)).subtype == "PCM_24"
    assert client.post("/api/export?subtype=PCM_8", json=make_project()).status_code == 422


# ── Clip gain (contract 2) ──────────────────────────────────────────────────

def test_clip_gain_multiplies_the_clip(tmp_generations):
    from composer.server.services.audio import clip_gain_db
    write_wav(tmp_generations / "dc.wav", dc(1.0, 0.25, channels=2))
    project = {"tracks": [track([{"filename": "dc.wav", "startTime": 0, "gain": 6.0}]),
                          track([{"filename": "dc.wav", "startTime": 0, "gain": -60}], id="t2")]}
    mix = mix_down(project, tmp_generations, limit=False).audio
    # +6 dB doubles (10^(6/20) = 1.995); -60 is clamped to -48 dB (0.00398)
    assert mix[SR // 2, 0] == pytest.approx(0.25 * 10 ** (6 / 20) + 0.25 * 10 ** (-48 / 20), abs=1e-5)
    assert clip_gain_db({"gain": "6"}) == 0.0 and clip_gain_db({"gain": float("nan")}) == 0.0
    assert clip_gain_db({"gain": True}) == 0.0 and clip_gain_db({"gain": 30}) == 24.0


def test_a_seam_between_different_gains_is_not_seamless():
    from composer.server.services.audio import is_seamless
    left = {"filename": "a.wav", "startTime": 0, "offset": 0, "duration": 1, "loopCount": 1}
    right = {"filename": "a.wav", "startTime": 1, "offset": 1, "duration": 1, "loopCount": 1}
    assert is_seamless(left, right)
    assert not is_seamless(left, {**right, "gain": 3})
    assert is_seamless({**left, "gain": 3}, {**right, "gain": 3.0})
