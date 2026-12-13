"""Track effects in export: Web Audio biquad EQ and the shared reverb (contract 2)."""
import io
import json
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from composer.server.services import effects
from composer.server.services.audio import mix_down

SR = 44100
FIXTURE = Path(__file__).resolve().parents[1] / "test" / "fixtures" / "eq-coefficients.json"


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(path), np.asarray(data, dtype=np.float32), SR, subtype="FLOAT")


def sine(freq, seconds=2.0, amp=0.25):
    t = np.arange(int(seconds * SR)) / SR
    return amp * np.sin(2 * np.pi * freq * t)


def rms_db(x):
    return 20 * np.log10(np.sqrt(np.mean(np.asarray(x, dtype=np.float64) ** 2)))


def project(eq=None, reverb=None, filename="s.wav"):
    track = {"volume": 1, "clips": [{"filename": filename, "startTime": 0, "duration": 2}]}
    if eq is not None:
        track["eq"] = eq
    if reverb is not None:
        track["reverb"] = reverb
    return {"masterVolume": 1, "tracks": [track]}


def test_coefficients_match_the_browser_side():
    for case in json.loads(FIXTURE.read_text(encoding="utf-8")):
        got = effects.biquad_coefficients(case["type"], case["freq"], case["gainDb"], case["q"], case["sampleRate"])
        assert got == pytest.approx(case["coefficients"], abs=1e-12)


def test_sanitize_matches_the_model():
    assert effects.sanitize_eq({"low": 3, "mid": 0, "high": -2.04}) == {"low": 3.0, "mid": 0.0, "high": -2.0, "midFreq": 1000.0}
    assert effects.sanitize_eq({"low": 0, "mid": 0, "high": 0}) is None
    assert effects.sanitize_eq({"low": 99, "midFreq": 20})["low"] == 18.0
    assert effects.sanitize_send(0.333) == 0.33 and effects.sanitize_send(True) == 0.0 and effects.sanitize_send(5) == 1.0


def test_eq_shapes_the_track(tmp_generations):
    write(tmp_generations / "low.wav", sine(60))
    write(tmp_generations / "high.wav", sine(16000))
    mid = slice(SR // 2, int(1.5 * SR))
    base_low = rms_db(mix_down(project(filename="low.wav"), tmp_generations, limit=False).audio[mid, 0])
    boosted = rms_db(mix_down(project({"low": 6}, filename="low.wav"), tmp_generations, limit=False).audio[mid, 0])
    assert boosted - base_low == pytest.approx(6.0, abs=0.3)   # a 60 Hz tone under a 200 Hz shelf
    base_high = rms_db(mix_down(project(filename="high.wav"), tmp_generations, limit=False).audio[mid, 0])
    same = rms_db(mix_down(project({"low": 6}, filename="high.wav"), tmp_generations, limit=False).audio[mid, 0])
    cut = rms_db(mix_down(project({"high": -12}, filename="high.wav"), tmp_generations, limit=False).audio[mid, 0])
    assert same == pytest.approx(base_high, abs=0.1)
    assert cut - base_high == pytest.approx(-12.0, abs=1.0)  # 16 kHz, well above the 6 kHz shelf


def test_reverb_adds_a_tail_and_windows_match_the_full_render(tmp_generations):
    click = np.zeros(2 * SR)
    click[1000] = 0.8
    write(tmp_generations / "click.wav", click)
    dry = mix_down(project(filename="click.wav"), tmp_generations, limit=False).audio
    wet = mix_down(project(reverb=0.5, filename="click.wav"), tmp_generations, limit=False).audio
    late = slice(int(0.5 * SR), int(1.0 * SR))
    assert np.abs(dry[late]).max() < 1e-7
    assert np.abs(wet[late]).max() > 1e-4                 # the reverb tail
    window = mix_down(project(reverb=0.5, filename="click.wav"), tmp_generations, limit=False, start=0.5, end=1.0).audio
    assert np.allclose(window, wet[late], atol=1e-6)      # pre-roll: the tail from before the window is there


def test_reverb_ir_is_deterministic_and_served(client):
    a = effects.reverb_ir(SR)
    assert a.shape == (int(effects.IR_SECONDS * SR), 2)
    assert np.allclose(np.sum(a.astype(np.float64) ** 2, axis=0), 0.25, rtol=1e-4)
    r = client.get("/api/effects/reverb-ir")
    assert r.status_code == 200 and r.headers["content-type"] == "audio/wav"
    data, sr = sf.read(io.BytesIO(r.content), dtype="float32", always_2d=True)
    assert sr == SR and np.allclose(data, a)
