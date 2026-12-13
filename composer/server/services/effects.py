"""Track effects in export (contract 2; model/effects.js is the browser side).

- EQ: ``track.eq = {low, mid, midFreq, high}`` (dB, −18..+18; midFreq 200..8000 Hz): a low
  shelf at 200 Hz, a peaking band (Q 0.9) and a high shelf at 6 kHz with the Web Audio
  BiquadFilterNode coefficients (``biquad_coefficients``; test/fixtures/eq-coefficients.json
  pins them for both sides), applied to the track's clip sum before automation/volume/pan.
- Reverb: ``track.reverb`` (0..1) sends the track's post-pan signal into one shared reverb
  whose impulse response (``reverb_ir``) is the very file the browser's ConvolverNode loads
  (GET /api/effects/reverb-ir), so playback and export reverberate alike.
"""
from __future__ import annotations

import functools
import io
import math

import numpy as np

EQ_LIMIT_DB = 18.0
LOW_FREQ, HIGH_FREQ, MID_Q = 200.0, 6000.0, 0.9
MID_FREQ_DEFAULT, MID_FREQ_MIN, MID_FREQ_MAX = 1000.0, 200.0, 8000.0
IR_SECONDS = 2.2
IR_RT60 = 1.8
IR_PREDELAY = 0.008
IR_SAMPLE_RATE = 44100
EQ_PREROLL = 0.05  # seconds rendered before a window so the filters have settled


def _num(v):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        return None
    return float(v)


def sanitize_eq(eq) -> dict | None:
    """model/effects.js sanitizeEq: {low, mid, midFreq, high} or None when it does nothing."""
    if not isinstance(eq, dict):
        return None

    def g(v):
        n = _num(v)
        return round(min(EQ_LIMIT_DB, max(-EQ_LIMIT_DB, n if n is not None else 0.0)) * 10) / 10 + 0.0

    out = {"low": g(eq.get("low")), "mid": g(eq.get("mid")), "high": g(eq.get("high"))}
    f = _num(eq.get("midFreq"))
    out["midFreq"] = float(round(min(MID_FREQ_MAX, max(MID_FREQ_MIN, f if f is not None else MID_FREQ_DEFAULT))))
    return out if (out["low"] or out["mid"] or out["high"]) else None


def sanitize_send(v) -> float:
    n = _num(v)
    return 0.0 if n is None else round(min(1.0, max(0.0, n)) * 100) / 100


def biquad_coefficients(kind: str, freq: float, gain_db: float, q: float, sr: int) -> tuple[float, ...]:
    """Normalised (b0, b1, b2, a1, a2) of a Web Audio BiquadFilterNode (model/effects.js)."""
    A = 10 ** (gain_db / 40)
    w0 = 2 * math.pi * min(freq, sr / 2) / sr
    cos, sin = math.cos(w0), math.sin(w0)
    if kind == "peaking":
        alpha = sin / (2 * q)
        b0, b1, b2 = 1 + alpha * A, -2 * cos, 1 - alpha * A
        a0, a1, a2 = 1 + alpha / A, -2 * cos, 1 - alpha / A
    else:
        alpha = sin / 2 * math.sqrt(2)  # shelf slope S = 1
        k = 2 * math.sqrt(A) * alpha
        if kind == "lowshelf":
            b0 = A * ((A + 1) - (A - 1) * cos + k)
            b1 = 2 * A * ((A - 1) - (A + 1) * cos)
            b2 = A * ((A + 1) - (A - 1) * cos - k)
            a0 = (A + 1) + (A - 1) * cos + k
            a1 = -2 * ((A - 1) + (A + 1) * cos)
            a2 = (A + 1) + (A - 1) * cos - k
        else:  # highshelf
            b0 = A * ((A + 1) + (A - 1) * cos + k)
            b1 = -2 * A * ((A - 1) + (A + 1) * cos)
            b2 = A * ((A + 1) + (A - 1) * cos - k)
            a0 = (A + 1) - (A - 1) * cos + k
            a1 = 2 * ((A - 1) - (A + 1) * cos)
            a2 = (A + 1) - (A - 1) * cos - k
    return (b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0)


def apply_eq(buf: np.ndarray, eq: dict | None, sr: int) -> np.ndarray:
    """Run the track's EQ over ``buf`` (frames × channels), in place where possible."""
    eq = sanitize_eq(eq)
    if eq is None or len(buf) == 0:
        return buf
    from scipy.signal import lfilter

    bands = [("lowshelf", LOW_FREQ, eq["low"], 1.0), ("peaking", eq["midFreq"], eq["mid"], MID_Q),
             ("highshelf", HIGH_FREQ, eq["high"], 1.0)]
    out = buf.astype(np.float64)
    for kind, f, g, q in bands:
        if g == 0:
            continue  # a 0 dB band is the identity
        b0, b1, b2, a1, a2 = biquad_coefficients(kind, f, g, q, sr)
        out = lfilter([b0, b1, b2], [1.0, a1, a2], out, axis=0)
    return out.astype(np.float32)


@functools.lru_cache(maxsize=4)
def reverb_ir(sr: int = IR_SAMPLE_RATE) -> np.ndarray:
    """The shared reverb's stereo impulse response: decaying noise (RT60 1.8 s) with a short
    pre-delay and a gentle darkening of the tail, deterministic (fixed seed), scaled to
    0.25 energy per channel so a full send sits about 6 dB under the dry signal."""
    rng = np.random.default_rng(20261213)
    n = int(IR_SECONDS * sr)
    t = np.arange(n) / sr
    noise = rng.standard_normal((n, 2))
    env = np.exp(-6.9 * t / IR_RT60)
    env[: int(IR_PREDELAY * sr)] = 0.0
    ir = noise * env[:, None]
    # Darker as it decays: a one-pole low-pass whose cutoff falls over the tail.
    from scipy.signal import lfilter
    dark = lfilter([0.35], [1.0, -0.65], ir, axis=0)
    mix = np.clip(t / IR_SECONDS, 0.0, 1.0)[:, None]
    ir = ir * (1 - mix) + dark * mix
    ir *= np.sqrt(0.25 / np.sum(ir ** 2, axis=0))
    return ir.astype(np.float32)


def reverb_ir_wav() -> bytes:
    import soundfile as sf
    buf = io.BytesIO()
    sf.write(buf, reverb_ir(IR_SAMPLE_RATE), IR_SAMPLE_RATE, subtype="FLOAT", format="WAV")
    return buf.getvalue()


def apply_reverb(send: np.ndarray, sr: int) -> np.ndarray:
    """The wet signal of the shared reverb for a stereo send bus (same length as ``send``)."""
    from scipy.signal import fftconvolve
    ir = reverb_ir(sr)
    wet = np.stack([fftconvolve(send[:, c], ir[:, c])[: len(send)] for c in range(2)], axis=1)
    return wet.astype(np.float32)
