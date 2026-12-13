"""A small deterministic synthesizer for MIDI clips (`clip.synth = {instrument, notes}`).

The browser never synthesizes: a MIDI clip plays the WAV this module renders (cached under
MIDI/<instrument>-<hash>.wav), so playback, export, effects and bounce treat it like any
other clip and sound the same everywhere. Notes are {pitch 0..127, start s, duration s,
velocity 1..127} relative to the clip start; the render is `length` seconds long, 44.1 kHz
stereo float. Instruments are additive (band-limited: no partial above Nyquist) with simple
envelopes, so a render is fast and identical on every machine.
"""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path

import numpy as np

SR = 44100
FOLDER = "MIDI"
MAX_NOTES = 20000
MAX_LENGTH = 600.0
INSTRUMENTS = ("piano", "epiano", "bass", "pad", "pluck", "organ")


class SynthRejected(ValueError):
    pass


def clean_notes(notes) -> list[dict]:
    """Untrusted notes -> sorted [{pitch, start, duration, velocity}] (model/midiclip.js sanitizeNotes)."""
    if not isinstance(notes, list):
        raise SynthRejected("notes must be a list")
    if len(notes) > MAX_NOTES:
        raise SynthRejected(f"At most {MAX_NOTES} notes")
    out = []
    for n in notes:
        if not isinstance(n, dict):
            continue
        try:
            pitch, start, dur = int(n.get("pitch")), float(n.get("start")), float(n.get("duration"))
            vel = int(n.get("velocity", 100))
        except (TypeError, ValueError):
            continue
        if not (0 <= pitch <= 127 and math.isfinite(start) and math.isfinite(dur) and start >= 0 and dur > 0):
            continue
        out.append({"pitch": pitch, "start": round(start, 6), "duration": round(min(dur, MAX_LENGTH), 6),
                    "velocity": min(127, max(1, vel))})
    out.sort(key=lambda x: (x["start"], x["pitch"]))
    return out


def _env(n: int, attack: float, decay_rate: float, release_at: int, release: float) -> np.ndarray:
    t = np.arange(n) / SR
    env = np.minimum(1.0, t / attack) if attack > 0 else np.ones(n)
    if decay_rate > 0:
        env = env * np.exp(-decay_rate * t)
    if release_at < n:
        tail = np.arange(n - release_at) / SR
        env[release_at:] *= np.exp(-tail * (6.9 / max(release, 1e-3)))
    return env


def _partials(instrument: str, f0: float) -> list[tuple[float, float, float]]:
    """(frequency ratio, amplitude, extra decay per second) of each partial."""
    if instrument == "piano":
        return [(k, 1 / k ** 1.5, 0.6 * k) for k in range(1, 9)]
    if instrument == "epiano":
        return [(1, 1.0, 0.0), (2, 0.15, 1.5), (4.0, 0.22, 6.0), (7.0, 0.05, 9.0)]
    if instrument == "bass":
        return [(k, 1 / k ** 1.6, 0.4 * k) for k in range(1, 13)]
    if instrument == "pad":
        out = []
        for detune in (-0.004, 0.0, 0.004):
            out += [(k * (1 + detune), 0.45 / k ** 1.3, 0.0) for k in range(1, 15)]
        return out
    if instrument == "pluck":
        return [(k, 1 / k, 2.5 + 1.5 * k) for k in range(1, 12)]
    # organ: drawbars 16', 8', 5 1/3', 4', 2', 1'
    return [(0.5, 0.5, 0.0), (1, 1.0, 0.0), (1.5, 0.6, 0.0), (2, 0.55, 0.0), (4, 0.35, 0.0), (8, 0.15, 0.0)]


ENVELOPES = {  # attack s, decay per s, release s
    "piano": (0.003, 0.9, 0.25), "epiano": (0.004, 0.7, 0.3), "bass": (0.005, 0.6, 0.08),
    "pad": (0.35, 0.0, 0.9), "pluck": (0.002, 0.0, 0.12), "organ": (0.01, 0.0, 0.06),
}


def render(notes: list[dict], instrument: str, length: float) -> np.ndarray:
    """Stereo float32 (frames × 2), `length` seconds."""
    if instrument not in INSTRUMENTS:
        raise SynthRejected(f"Unknown instrument {instrument!r}: one of {', '.join(INSTRUMENTS)}")
    if not (0 < length <= MAX_LENGTH):
        raise SynthRejected(f"length must be 0..{MAX_LENGTH:.0f} s")
    total = int(round(length * SR))
    out = np.zeros(total, dtype=np.float64)
    attack, decay, release = ENVELOPES[instrument]
    for n in notes:
        s = int(round(n["start"] * SR))
        if s >= total:
            continue
        held = int(round(n["duration"] * SR))
        span = min(total - s, held + int(release * SR))
        if span <= 0:
            continue
        f0 = 440.0 * 2 ** ((n["pitch"] - 69) / 12)
        t = np.arange(span) / SR
        env = _env(span, attack, decay, held, release)
        tone = np.zeros(span)
        for ratio, amp, extra in _partials(instrument, f0):
            f = f0 * ratio
            if f >= SR / 2:
                continue
            part = amp * np.sin(2 * np.pi * f * t)
            if extra:
                part *= np.exp(-extra * t)
            tone += part
        gain = 0.16 * (n["velocity"] / 127) ** 1.5
        out[s:s + span] += tone * env * gain
    mono = out.astype(np.float32)
    return np.stack([mono, mono], axis=1)


def render_key(notes: list[dict], instrument: str, length: float) -> str:
    blob = json.dumps({"n": notes, "i": instrument, "l": round(length, 6), "v": 1}, sort_keys=True).encode()
    return hashlib.sha1(blob).hexdigest()[:12]


def render_to_file(gen_dir: Path, notes, instrument: str, length: float) -> dict:
    """Render (or reuse) MIDI/<instrument>-<hash>.wav. Returns {filename, duration, cached}."""
    from composer.server.services.filecache import write_audio_atomic

    clean = clean_notes(notes)
    if not (isinstance(length, (int, float)) and math.isfinite(length)):
        raise SynthRejected("length must be a number")
    key = render_key(clean, instrument, float(length))
    rel = f"{FOLDER}/{instrument}-{key}.wav"
    target = Path(gen_dir) / rel
    if target.exists():
        return {"filename": rel, "duration": round(float(length), 6), "cached": True}
    audio = render(clean, instrument, float(length))
    write_audio_atomic(target, audio, SR, subtype="FLOAT")
    return {"filename": rel, "duration": round(len(audio) / SR, 6), "cached": False}
