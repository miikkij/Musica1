"""Loudness targeting for exports: integrated LUFS (ITU-R BS.1770 via pyloudnorm) and a
true-peak ceiling.

The limiter is a lookahead brick-wall written with numpy/scipy instead of pedalboard's
``Limiter``, which is two compressors plus a hard clipper fixed at 0 dBFS (no ceiling
setting, no lookahead), so it cannot hold a -1 dBTP limit. Here the required gain is
taken from a 4x oversampled peak envelope (true peak), spread with a minimum filter and
smoothed with a box filter of the same width. Box-averaging a window-W minimum never
exceeds the required gain at any sample, so there are no overs and no clicks.
"""
from __future__ import annotations

import numpy as np

from composer.server.services import mlutil

OVERSAMPLE = 4
LIMITER_WINDOW_S = 0.02     # attack/release smoothing; also the lookahead
TARGETS = (-9.0, -14.0, -16.0)  # club, streaming, quieter streaming / podcasts
# Very peaky material (sparse drums) would need absurd limiting to reach a loud target;
# stop pushing past this and report the loudness actually reached.
MAX_EXTRA_GAIN_DB = 12.0
MISS_WARNING_DB = 1.0


def _require_pyloudnorm():
    return mlutil.require("pyloudnorm", "pyloudnorm", "Loudness measurement")


def integrated_lufs(audio: np.ndarray, sr: int) -> float | None:
    """Integrated loudness of (frames, channels) audio; None for silence or < 400 ms."""
    if len(audio) < int(0.4 * sr):
        return None
    pyln = _require_pyloudnorm()
    value = float(pyln.Meter(sr).integrated_loudness(audio))
    return value if np.isfinite(value) else None


# Frames per block when oversampling. resample_poly's filter is short (a few hundred taps at
# 4x), so blocks overlap by PAD frames on each side and the result matches one whole-signal
# pass to float precision, while memory stays at one block instead of 4x the whole mix.
_BLOCK = 1 << 18
_PAD = 1024


def _oversampled_peaks(audio: np.ndarray) -> np.ndarray:
    """Per original frame: max |x| of the 4x oversampled signal across channels."""
    from scipy.signal import resample_poly
    n = len(audio)
    out = np.empty(n, dtype=np.float32)
    for lo in range(0, max(n, 1), _BLOCK):
        hi = min(n, lo + _BLOCK)
        a, b = max(0, lo - _PAD), min(n, hi + _PAD)
        up = resample_poly(audio[a:b], OVERSAMPLE, 1, axis=0)
        env = np.abs(up).max(axis=1)
        need = (b - a) * OVERSAMPLE
        env = env[:need] if len(env) >= need else np.pad(env, (0, need - len(env)))
        env = env.reshape(b - a, OVERSAMPLE).max(axis=1)[lo - a:hi - a]
        out[lo:hi] = np.maximum(env, np.abs(audio[lo:hi]).max(axis=1))
    return out


def true_peak_db(audio: np.ndarray) -> float | None:
    if not len(audio):
        return None
    peak = float(_oversampled_peaks(audio).max())
    return 20 * np.log10(peak) if peak > 0 else None


def limit(audio: np.ndarray, sr: int, ceiling_db: float) -> tuple[np.ndarray, float]:
    """Brick-wall limit to ``ceiling_db`` true peak. Returns (audio, max gain reduction dB)."""
    from scipy.ndimage import minimum_filter1d, uniform_filter1d
    if not len(audio):
        return audio, 0.0
    ceiling = 10 ** (ceiling_db / 20)
    env = _oversampled_peaks(audio)
    if env.max() <= ceiling:
        return audio, 0.0
    need = np.minimum(1.0, ceiling / np.maximum(env, 1e-12))
    w = max(3, int(LIMITER_WINDOW_S * sr) | 1)  # odd, so both filters are centred
    gain = uniform_filter1d(minimum_filter1d(need, size=w, mode="nearest"), size=w, mode="nearest")
    gain = np.minimum(gain, need)  # float rounding guard only; the math already guarantees it
    out = (audio * gain[:, None]).astype(np.float32)
    # The envelope was measured before gain; a fast gain change can still nudge an
    # interpolated peak over. Trim statically if so (rare, fractions of a dB).
    tp = _oversampled_peaks(out).max()
    if tp > ceiling:
        out *= np.float32(ceiling / tp)
        gain = gain * (ceiling / tp)
    return out, float(-20 * np.log10(gain.min()))


def master(audio: np.ndarray, sr: int, target_lufs: float, ceiling_db: float = -1.0) -> tuple[np.ndarray, dict]:
    """Gain to ``target_lufs``, then limit to ``ceiling_db`` dBTP (a second pass makes up
    loudness the limiter took away). Returns (audio, report)."""
    audio = np.asarray(audio, dtype=np.float32)
    lufs_in = integrated_lufs(audio, sr)
    report = {"lufs_in": None if lufs_in is None else round(lufs_in, 2), "target_lufs": target_lufs,
              "ceiling_db": ceiling_db, "gain_db": 0.0, "limiter_db": 0.0}
    if lufs_in is None:  # silence / too short: only enforce the ceiling
        out, reduction = limit(audio, sr, ceiling_db)
        report["limiter_db"] = round(reduction, 2)
        return out, report
    gain_db = target_lufs - lufs_in
    max_gain = gain_db + MAX_EXTRA_GAIN_DB
    out, reduction, measured = audio, 0.0, None
    for _ in range(4):
        scaled = audio * np.float32(10 ** (gain_db / 20))
        out, reduction = limit(scaled, sr, ceiling_db)
        measured = integrated_lufs(out, sr)
        if measured is None or abs(measured - target_lufs) < 0.1 or reduction == 0.0 or gain_db >= max_gain:
            break
        gain_db = min(max_gain, gain_db + (target_lufs - measured))  # push into the limiter a bit more
    report["gain_db"] = round(gain_db, 2)
    report["limiter_db"] = round(reduction, 2)
    report["lufs_out"] = None if measured is None else round(measured, 2)
    return out, report


def measure(audio: np.ndarray, sr: int) -> dict:
    lufs = integrated_lufs(audio, sr) if mlutil.has_module("pyloudnorm") else None
    tp = true_peak_db(audio)
    return {"lufs": None if lufs is None else round(lufs, 2), "true_peak_db": None if tp is None else round(tp, 2)}
