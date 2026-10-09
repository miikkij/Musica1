"""Export parity for timeline edits: loop phase (left trim of loops), split, clip fades.

The browser computes the edited clip fields (model/clipedit.js); these tests feed the
same fields to the mix-down and check that the rendered samples follow the mapping
  sample at clip time t = segment[(phase + t) mod duration]
so a trimmed or split clip exports exactly like the original over the kept range.
"""
import numpy as np

from composer.server.services.audio import mix_down
from composer.tests.test_export import SR, write_wav


def ramp(seconds, sr=SR):
    """Stereo ramp: every sample's value encodes its own position (pan 0 keeps stereo as-is)."""
    n = int(round(seconds * sr))
    mono = (np.arange(n, dtype=np.float64) / n * 0.9).astype(np.float32)
    return np.stack([mono, mono], axis=1)


def render(gen_dir, clips):
    project = {"tracks": [{"id": "t", "volume": 1, "pan": 0, "clips": clips}]}
    return mix_down(project, gen_dir, limit=False).audio[:, 0]


def expected(source, clip, sr=SR):
    """Reference mapping (model/clipedit.js sourcePositionAt), sample by sample."""
    off = int(round(clip.get("offset", 0) * sr))
    seg_len = int(round(clip["duration"] * sr))
    total = int(round(seg_len * clip.get("loopCount", 1)))
    phase = int(round(clip.get("phase", 0) * sr)) % seg_len
    idx = off + (phase + np.arange(total)) % seg_len
    return source[idx, 0]


def test_phase_starts_the_first_pass_mid_segment(tmp_generations):
    src = ramp(3.0)
    write_wav(tmp_generations / "r.wav", src)
    clip = {"filename": "r.wav", "startTime": 0, "offset": 0.25, "duration": 1.0, "loopCount": 2.5, "phase": 0.4}
    out = render(tmp_generations, [clip])
    ref = expected(src, clip)
    assert len(out) == len(ref)
    np.testing.assert_allclose(out, ref, atol=1e-6)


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
    np.testing.assert_allclose(b[s:], a[s:], atol=1e-6)
    assert np.all(b[:s] == 0)


def test_left_trim_of_a_single_pass_clip_moves_the_offset(tmp_generations):
    src = ramp(2.0)
    write_wav(tmp_generations / "r.wav", src)
    original = {"filename": "r.wav", "startTime": 1, "offset": 0, "duration": 2.0, "loopCount": 1}
    trimmed = {**original, "startTime": 1.5, "offset": 0.5, "duration": 1.5}
    a = render(tmp_generations, [original])
    b = render(tmp_generations, [trimmed])
    s = int(1.5 * SR)
    np.testing.assert_allclose(b[s:], a[s:], atol=1e-6)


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
    np.testing.assert_allclose(b, a, atol=1e-6)


def test_split_halves_export_like_the_original_single_pass(tmp_generations):
    src = ramp(2.0)
    write_wav(tmp_generations / "r.wav", src)
    original = {"filename": "r.wav", "startTime": 0, "offset": 0.5, "duration": 1.5, "loopCount": 1}
    left = {**original, "duration": 0.6}
    right = {**original, "startTime": 0.6, "offset": 1.1, "duration": 0.9}
    np.testing.assert_allclose(render(tmp_generations, [left, right]), render(tmp_generations, [original]), atol=1e-6)
