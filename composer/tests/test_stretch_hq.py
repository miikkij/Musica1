"""High-quality stretch/transpose service and the extended /api/stretch route."""
import numpy as np
import pytest
import soundfile as sf
from unittest.mock import patch

from composer.server.services import events, mlutil, stretch

SR = 22050
ENGINES = [e for e in stretch.ENGINES if e != "signalsmith" or mlutil.has_module("python_stretch")]


def sine(freq, seconds, sr=SR, channels=2):
    t = np.arange(int(seconds * sr)) / sr
    mono = (0.5 * np.sin(2 * np.pi * freq * t)).astype(np.float32)
    return np.repeat(mono[:, None], channels, axis=1)


def dominant_freq(x, sr=SR):
    mono = x.mean(axis=1) if x.ndim == 2 else x
    mid = mono[len(mono) // 4: 3 * len(mono) // 4]
    spec = np.abs(np.fft.rfft(mid * np.hanning(len(mid))))
    return np.argmax(spec) * sr / len(mid)


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("rate", [0.5, 120 / 128, 1.0, 1.5])
def test_length_is_exact(engine, rate):
    x = sine(440, 2.0)
    out = stretch.stretch_audio(x, SR, rate=rate, engine=engine, seamless=True)
    assert out.shape == (round(len(x) / rate), 2)
    assert out.dtype == np.float32


@pytest.mark.parametrize("engine", ENGINES)
def test_transpose_keeps_length_and_moves_pitch(engine):
    x = sine(440, 2.0)
    out = stretch.stretch_audio(x, SR, semitones=12, engine=engine)
    assert len(out) == len(x)
    assert dominant_freq(out) == pytest.approx(880, rel=0.02)
    down = stretch.stretch_audio(x, SR, semitones=-5, engine=engine)
    assert dominant_freq(down) == pytest.approx(440 * 2 ** (-5 / 12), rel=0.02)


@pytest.mark.parametrize("engine", ENGINES)
def test_stretch_keeps_pitch(engine):
    out = stretch.stretch_audio(sine(440, 2.0), SR, rate=0.75, engine=engine, seamless=True)
    assert dominant_freq(out) == pytest.approx(440, rel=0.02)


@pytest.mark.parametrize("engine", ENGINES)
def test_seamless_loop_has_full_level_at_the_edges(engine):
    x = sine(441, 2.0)  # whole number of cycles: a perfect loop
    rms = lambda a: float(np.sqrt(np.mean(a ** 2)))
    edge = int(0.02 * SR)
    looped = stretch.stretch_audio(x, SR, rate=0.9, engine=engine, seamless=True)
    mid = rms(looped[len(looped) // 2: len(looped) // 2 + edge])
    assert rms(looped[:edge]) > 0.8 * mid and rms(looped[-edge:]) > 0.8 * mid
    # the wrap-around point joins without a jump
    assert abs(float(looped[-1, 0]) - float(looped[0, 0])) < 0.2


def test_output_names():
    name = stretch.output_name
    assert name("Loops/a.wav", original_bpm=120, target_bpm=128, semitones=0, engine="signalsmith") \
        == "Stretched/Loops/a_128bpm_from120.wav"
    assert name("a.wav", target_bpm=None, semitones=-3, engine="signalsmith") == "Stretched/a_-3st.wav"
    assert name("Loops/a.wav", original_bpm=99.996, target_bpm=127.5, semitones=2, engine="librosa") \
        == "Stretched/Loops/a_127_5bpm_from100_+2st_lr.wav"
    # silence padding (one-shots) renders differently from a seamless loop
    assert name("One_Shots/b.wav", original_bpm=120, target_bpm=128, semitones=0, engine="signalsmith",
                seamless=False) == "Stretched/One_Shots/b_128bpm_from120_pad.wav"
    assert stretch.is_loop_path("Loops/a.wav") and not stretch.is_loop_path("One_Shots/kick.wav")


# ── Route ───────────────────────────────────────────────────────────────────

@pytest.fixture
def loop(tmp_generations):
    path = tmp_generations / "Loops" / "pad.wav"
    path.parent.mkdir()
    sf.write(str(path), sine(441, 2.0), SR)
    return "Loops/pad.wav"


@pytest.fixture
def seen():
    captured = []
    with patch.object(events, "publish", side_effect=captured.append):
        yield captured


def test_route_tempo_and_transpose(client, tmp_generations, loop, seen):
    resp = client.post("/api/stretch", json={"filename": loop, "original_bpm": 120, "target_bpm": 150, "semitones": 2})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    # librosa (no audio-ml extra) marks its renders with _lr
    suffix = "_lr" if stretch.default_engine() == "librosa" else ""
    assert body["output_filename"] == f"Stretched/Loops/pad_150bpm_from120_+2st{suffix}.wav"
    assert body["engine"] == stretch.default_engine() and body["rate"] == pytest.approx(1.25)
    assert body["duration"] == pytest.approx(1.6, abs=1e-3) and body["cached"] is False
    info = sf.info(str(tmp_generations / body["output_filename"]))
    assert info.frames == round(2.0 * SR / 1.25)
    assert seen == [{"type": "clip_added", "filename": body["output_filename"], "source": "stretch"}]
    # an up-to-date output is reused
    again = client.post("/api/stretch", json={"filename": loop, "original_bpm": 120, "target_bpm": 150, "semitones": 2}).json()
    assert again["cached"] is True and len(seen) == 1


def test_route_semitones_only_and_engine_choice(client, loop):
    body = client.post("/api/stretch", json={"filename": loop, "semitones": -3, "engine": "librosa"}).json()
    assert body["output_filename"] == "Stretched/Loops/pad_-3st_lr.wav"
    assert body["engine"] == "librosa" and body["rate"] == 1.0


@pytest.mark.parametrize("payload", [
    {"original_bpm": 120},                       # half a pair
    {"semitones": 30},                           # out of range
    {"engine": "rubberband"},
    {"original_bpm": 30, "target_bpm": 150},     # rate 5 > 4
    {"original_bpm": 200, "target_bpm": 40},     # rate 0.2 < 0.25
])
def test_route_validation(client, loop, payload):
    assert client.post("/api/stretch", json={"filename": loop, **payload}).status_code == 422


def test_route_501_when_signalsmith_missing(client, loop, monkeypatch):
    def missing(*a, **k):
        raise mlutil.MissingDependency("python-stretch", "Signalsmith stretch")
    monkeypatch.setattr(stretch, "_signalsmith", missing)
    resp = client.post("/api/stretch", json={"filename": loop, "semitones": 1, "engine": "signalsmith"})
    assert resp.status_code == 501
    assert "uv sync --extra audio-ml" in resp.json()["detail"]


def test_route_rejects_traversal(client, tmp_generations):
    assert client.post("/api/stretch", json={"filename": "../config.json", "semitones": 1}).status_code == 400


def test_loop_route_handles_float_wavs(client, tmp_generations, loop):
    stretched = client.post("/api/stretch", json={"filename": loop, "semitones": 1}).json()["output_filename"]
    resp = client.post("/api/loop", json={"filename": stretched, "repeat_count": 3})
    assert resp.status_code == 200
    out = tmp_generations / resp.json()["output_filename"]
    assert sf.info(str(out)).frames == 3 * sf.info(str(tmp_generations / stretched)).frames
    assert sf.info(str(out)).subtype == "FLOAT"


def test_cache_key_includes_source_tempo(client, tmp_generations):
    """Same file and target tempo from a different source tempo must render again."""
    path = tmp_generations / "Loops" / "beat.wav"
    path.parent.mkdir(exist_ok=True)
    sf.write(str(path), sine(441, 4.0), SR)
    first = client.post("/api/stretch", json={"filename": "Loops/beat.wav", "original_bpm": 120, "target_bpm": 128}).json()
    assert first["duration"] == pytest.approx(3.75, abs=1e-3)
    second = client.post("/api/stretch", json={"filename": "Loops/beat.wav", "original_bpm": 100, "target_bpm": 128}).json()
    assert second["cached"] is False
    assert second["duration"] == pytest.approx(3.125, abs=1e-3)
    assert first["output_filename"] != second["output_filename"]
    info = sf.info(str(tmp_generations / first["output_filename"]))
    assert info.frames / info.samplerate == pytest.approx(3.75, abs=1e-3)   # first render untouched


def test_cache_key_includes_padding_mode(client, tmp_generations, loop):
    a = client.post("/api/stretch", json={"filename": loop, "original_bpm": 120, "target_bpm": 128}).json()
    b = client.post("/api/stretch", json={"filename": loop, "original_bpm": 120, "target_bpm": 128, "seamless": False}).json()
    assert a["output_filename"] != b["output_filename"] and b["cached"] is False
