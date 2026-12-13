"""Windowed renders read only what they need: lazy native-rate sources are sample-identical
to whole-file decoding, and a short window of a long file costs about the window."""
import tracemalloc

import numpy as np
import pytest
import soundfile as sf

from composer.server.services import audio

SR = audio.MIX_SAMPLE_RATE


def write(path, seconds, channels=2, sr=SR, freq=110.0, subtype="PCM_16"):
    path.parent.mkdir(parents=True, exist_ok=True)
    t = np.arange(int(seconds * sr)) / sr
    data = np.stack([0.4 * np.sin(2 * np.pi * freq * (1 + c * 0.01) * t) for c in range(channels)], axis=1)
    sf.write(str(path), data.astype(np.float32), sr, subtype=subtype)


def render(project, gen, lazy, monkeypatch, **window):
    monkeypatch.setattr(audio, "LAZY_SOURCES", lazy)
    return audio.mix_down(project, gen, limit=False, **window).audio


PROJECTS = [
    {"tracks": [{"clips": [{"filename": "a.wav", "startTime": 0.5, "offset": 1.25, "duration": 2.0, "loopCount": 2.5,
                            "phase": 0.7, "fadeIn": 0.3, "fadeOut": 0.4}],
                 "pan": -0.4, "automation": [{"time": 0, "value": 0.2}, {"time": 4, "value": 1}]}]},
    {"tracks": [  # mono + stereo on one track (up-mix), an overlap (crossfade), a 48 kHz file (resampled)
        {"clips": [{"filename": "a.wav", "startTime": 0, "duration": 3}, {"filename": "m.wav", "startTime": 2, "duration": 3},
                   {"filename": "hi.wav", "startTime": 4.5, "duration": 2}], "pan": 0.6},
        {"clips": [{"filename": "a.wav", "startTime": 1, "offset": 0.5, "duration": 1.5},
                   {"filename": "a.wav", "startTime": 2.5, "offset": 2.0, "duration": 1.5}], "volume": 0.7}]},
]


@pytest.mark.parametrize("project", PROJECTS)
@pytest.mark.parametrize("window", [{}, {"start": 1.3, "end": 3.7}, {"start": 5.9}])
def test_lazy_sources_render_the_same_samples(tmp_path, monkeypatch, project, window):
    write(tmp_path / "a.wav", 6)
    write(tmp_path / "m.wav", 6, channels=1, freq=220)
    write(tmp_path / "hi.wav", 3, sr=48000, freq=330)
    lazy = render(project, tmp_path, True, monkeypatch, **window)
    full = render(project, tmp_path, False, monkeypatch, **window)
    assert lazy.shape == full.shape and np.array_equal(lazy, full)


def test_a_short_window_of_a_long_file_costs_about_the_window(tmp_path, monkeypatch):
    write(tmp_path / "long.wav", 90)                      # 90 s stereo: 32 MB as float32
    project = {"tracks": [{"clips": [{"filename": "long.wav", "startTime": 0}],
                           "automation": [{"time": 0, "value": 0.5}, {"time": 90, "value": 1}]}]}
    peaks = {}
    for lazy in (True, False):
        monkeypatch.setattr(audio, "LAZY_SOURCES", lazy)
        tracemalloc.start()
        out = audio.mix_down(project, tmp_path, limit=False, start=45.0, end=46.0).audio
        peaks[lazy] = tracemalloc.get_traced_memory()[1]
        tracemalloc.stop()
        assert len(out) == SR
    assert peaks[True] < 4 * 1024 * 1024, peaks             # a 1 s window: a few MB at most
    assert peaks[False] > 8 * peaks[True], peaks             # whole-file decoding was the cost
