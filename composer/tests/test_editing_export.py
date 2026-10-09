"""Export parity for timeline edits: loop phase (left trim of loops), split, clip fades.

The browser computes the edited clip fields (model/clipedit.js); these tests feed the
same fields to the mix-down and check that the rendered samples follow the mapping
  sample at clip time t = segment[(phase + t) mod duration]
so a trimmed or split clip exports exactly like the original over the kept range.
"""
import json
from pathlib import Path

import numpy as np
import pytest

from composer.server.services.audio import DECLICK_SECONDS, effective_fades, fade_gain, mix_down
from composer.tests.test_export import SR, write_wav

# Shared with composer/test/fades.test.js (Vitest): the browser schedules the same curve.
FADE_FIXTURE = json.loads((Path(__file__).resolve().parents[1] / "test" / "fixtures" / "fade-curve.json").read_text())
W = int(np.ceil(DECLICK_SECONDS * SR)) + 1  # samples touched by a de-click ramp


def ramp(seconds, sr=SR):
    """Stereo ramp: every sample's value encodes its own position (pan 0 keeps stereo as-is)."""
    n = int(round(seconds * sr))
    mono = (np.arange(n, dtype=np.float64) / n * 0.9).astype(np.float32)
    return np.stack([mono, mono], axis=1)


def render(gen_dir, clips):
    project = {"tracks": [{"id": "t", "volume": 1, "pan": 0, "clips": clips}]}
    return mix_down(project, gen_dir, limit=False).audio[:, 0]


def expected(source, clip, sr=SR):
    """Reference mapping (model/clipedit.js sourcePositionAt), sample by sample, times the
    clip envelope (de-click ramps / fades)."""
    off = int(round(clip.get("offset", 0) * sr))
    seg_len = int(round(clip["duration"] * sr))
    total = int(round(seg_len * clip.get("loopCount", 1)))
    phase = int(round(clip.get("phase", 0) * sr)) % seg_len
    idx = off + (phase + np.arange(total)) % seg_len
    fi, fo = effective_fades(clip.get("fadeIn", 0), clip.get("fadeOut", 0), total / sr)
    return source[idx, 0] * fade_gain(np.arange(total) / sr, fi, fo, total / sr)


def test_phase_starts_the_first_pass_mid_segment(tmp_generations):
    src = ramp(3.0)
    write_wav(tmp_generations / "r.wav", src)
    clip = {"filename": "r.wav", "startTime": 0, "offset": 0.25, "duration": 1.0, "loopCount": 2.5, "phase": 0.4}
    out = render(tmp_generations, [clip])
    ref = expected(src, clip)
    assert len(out) == len(ref)
    np.testing.assert_allclose(out, ref, atol=1e-6)


# Trim and split equivalence: identical samples except the new 5 ms de-click ramp(s) at the edit.

def test_left_trim_of_a_loop_exports_like_the_original(tmp_generations):
    src = ramp(2.0)
    write_wav(tmp_generations / "r.wav", src)
    original = {"filename": "r.wav", "startTime": 0, "offset": 0.5, "duration": 1.0, "loopCount": 3}
    # trimStartFields(original, 1.25): start 1.25, phase 0.25, loopCount 1.75 (end stays at 3 s).
    trimmed = {**original, "startTime": 1.25, "phase": 0.25, "loopCount": 1.75}
    a = render(tmp_generations, [original])
    b = render(tmp_generations, [trimmed])
    s = int(1.25 * SR)
    assert len(a) == len(b) == 3 * SR
    np.testing.assert_allclose(b[s + W:], a[s + W:], atol=1e-6)
    assert np.all(b[:s + 1] == 0)
    assert np.all(np.abs(b[s:s + W]) <= np.abs(a[s:s + W]) + 1e-6)  # only the de-click ramp differs


def test_left_trim_of_a_single_pass_clip_moves_the_offset(tmp_generations):
    src = ramp(2.0)
    write_wav(tmp_generations / "r.wav", src)
    original = {"filename": "r.wav", "startTime": 1, "offset": 0, "duration": 2.0, "loopCount": 1}
    trimmed = {**original, "startTime": 1.5, "offset": 0.5, "duration": 1.5}
    a = render(tmp_generations, [original])
    b = render(tmp_generations, [trimmed])
    s = int(1.5 * SR)
    np.testing.assert_allclose(b[s + W:], a[s + W:], atol=1e-6)


def test_split_halves_export_like_the_original_loop(tmp_generations):
    src = ramp(2.0)
    write_wav(tmp_generations / "r.wav", src)
    original = {"filename": "r.wav", "startTime": 0.5, "offset": 0.25, "duration": 1.0, "loopCount": 2.5}
    # splitClipFields(original, 1.75)
    left = {**original, "loopCount": 1.25}
    right = {**original, "startTime": 1.75, "loopCount": 1.25, "phase": 0.25}
    a = render(tmp_generations, [original])
    b = render(tmp_generations, [left, right])
    assert len(a) == len(b)
    cut = int(1.75 * SR)
    np.testing.assert_allclose(b[:cut - W], a[:cut - W], atol=1e-6)
    np.testing.assert_allclose(b[cut + W:], a[cut + W:], atol=1e-6)


def test_split_halves_export_like_the_original_single_pass(tmp_generations):
    src = ramp(2.0)
    write_wav(tmp_generations / "r.wav", src)
    original = {"filename": "r.wav", "startTime": 0, "offset": 0.5, "duration": 1.5, "loopCount": 1}
    left = {**original, "duration": 0.6}
    right = {**original, "startTime": 0.6, "offset": 1.1, "duration": 0.9}
    a, b = render(tmp_generations, [original]), render(tmp_generations, [left, right])
    cut = int(0.6 * SR)
    np.testing.assert_allclose(b[:cut - W], a[:cut - W], atol=1e-6)
    np.testing.assert_allclose(b[cut + W:], a[cut + W:], atol=1e-6)


# ── Fades: the export renders the same equal-power curve the browser schedules ──

def test_declick_matches_the_shared_fixture():
    assert DECLICK_SECONDS == FADE_FIXTURE["declick"]


@pytest.mark.parametrize("case", FADE_FIXTURE["cases"], ids=lambda c: f"in{c['fadeIn']}-out{c['fadeOut']}-len{c['length']}")
def test_fade_curve_matches_the_shared_fixture(case):
    fi, fo = effective_fades(case["fadeIn"], case["fadeOut"], case["length"])
    assert (fi, fo) == pytest.approx(case["effective"], abs=1e-12)
    ts = np.array([t for t, _ in case["points"]])
    np.testing.assert_allclose(fade_gain(ts, fi, fo, case["length"]), [g for _, g in case["points"]], atol=1e-12)


@pytest.mark.parametrize("case", FADE_FIXTURE["cases"], ids=lambda c: f"in{c['fadeIn']}-out{c['fadeOut']}-len{c['length']}")
def test_exported_clip_follows_the_fixture_curve(tmp_generations, case):
    """A DC clip with the case's fades: the rendered samples trace the fixture values."""
    n = int(round(case["length"] * SR))
    write_wav(tmp_generations / "dc.wav", np.full((n, 2), 0.5, dtype=np.float32))
    clip = {"filename": "dc.wav", "startTime": 0, "duration": n / SR, "loopCount": 1,
            "fadeIn": case["fadeIn"], "fadeOut": case["fadeOut"]}
    out = render(tmp_generations, [clip]) / 0.5
    assert len(out) == n
    for t, g in case["points"]:
        if t * SR > n - 1:
            continue  # the last fixture point (gain 0 at the very end) lies past the last sample
        assert np.interp(t * SR, np.arange(n), out) == pytest.approx(g, abs=1e-4), t


def test_fades_span_the_whole_looped_clip(tmp_generations):
    write_wav(tmp_generations / "dc.wav", np.full((SR, 2), 0.5, dtype=np.float32))
    clip = {"filename": "dc.wav", "startTime": 0, "duration": 1.0, "loopCount": 3, "fadeIn": 0.5, "fadeOut": 1.5}
    out = render(tmp_generations, [clip]) / 0.5
    assert len(out) == 3 * SR
    assert out[int(0.25 * SR)] == pytest.approx(np.sin(np.pi / 4), abs=1e-4)   # fade-in in pass 1
    assert out[SR] == pytest.approx(1.0, abs=1e-6)                             # no dip at the pass boundary
    assert out[int(2.25 * SR)] == pytest.approx(np.sin(np.pi / 4), abs=1e-4)   # fade-out over passes 2-3
    assert out[-1] < 1e-3


def test_fades_are_skipped_on_muted_clips_and_absent_fields_mean_declick_only(tmp_generations):
    write_wav(tmp_generations / "dc.wav", np.full((SR, 2), 0.5, dtype=np.float32))
    out = render(tmp_generations, [{"filename": "dc.wav", "startTime": 0, "duration": 1.0, "loopCount": 1}]) / 0.5
    assert out[0] == 0
    assert out[W] == pytest.approx(1.0, abs=1e-6)
    assert out[SR // 2] == pytest.approx(1.0, abs=1e-6)
