"""High-quality time-stretch and transpose.

Engines:

* ``signalsmith``: Signalsmith Stretch (MIT) through ``python-stretch``. Default when installed.
* ``librosa``: phase vocoder ``time_stretch`` + ``pitch_shift``. Always available, lower quality
  (smeared transients, "phasey" sustains).

Both engines get the same edge treatment: the audio is padded with context before
processing and the padding is cut off afterwards. Loops are padded circularly (the
tail before the start, the head after the end), so the stretched loop joins
seamlessly; one-shots are padded with silence. The output length is exactly
``round(len / rate)``, so a stretched N-bar loop is still exactly N bars at the new tempo.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
import soundfile as sf

from composer.server.services import mlutil
from composer.server.services.paths import rel_posix

ENGINES = ("signalsmith", "librosa")
CONTEXT_SECONDS = 0.25
OUTPUT_DIR = "Stretched"


def default_engine() -> str:
    return "signalsmith" if mlutil.has_module("python_stretch") else "librosa"


def _signalsmith(x: np.ndarray, sr: int, rate: float, semitones: float) -> np.ndarray:
    """x: (frames, channels) float32 -> (≈frames / rate, channels)."""
    stretch_mod = mlutil.require("python_stretch.Signalsmith", "python-stretch", "Signalsmith stretch")
    proc = stretch_mod.Stretch()
    proc.preset(x.shape[1], float(sr))
    proc.setTimeFactor(float(rate))
    if semitones:
        proc.setTransposeSemitones(float(semitones))
    out = proc.process(np.ascontiguousarray(x.T, dtype=np.float32))
    return np.asarray(out, dtype=np.float32).T


def _librosa(x: np.ndarray, sr: int, rate: float, semitones: float) -> np.ndarray:
    import librosa
    channels = []
    for ch in range(x.shape[1]):
        y = x[:, ch]
        if rate != 1.0:
            y = librosa.effects.time_stretch(y, rate=rate)
        if semitones:
            y = librosa.effects.pitch_shift(y, sr=sr, n_steps=semitones)
        channels.append(y.astype(np.float32, copy=False))
    n = min(len(c) for c in channels)
    return np.stack([c[:n] for c in channels], axis=1)


def stretch_audio(audio: np.ndarray, sr: int, *, rate: float = 1.0, semitones: float = 0.0,
                  engine: str | None = None, seamless: bool = False) -> np.ndarray:
    """Time-stretch by ``rate`` (speed factor: 2.0 = twice as fast, half as long) and
    transpose by ``semitones``. ``audio`` is (frames, channels); returns the same layout."""
    if rate <= 0:
        raise ValueError("rate must be positive")
    engine = engine or default_engine()
    if engine not in ENGINES:
        raise ValueError(f"unknown engine {engine!r}")
    audio = np.asarray(audio, dtype=np.float32)
    if audio.ndim == 1:
        audio = audio[:, None]
    n = len(audio)
    out_len = int(round(n / rate))
    if n == 0:
        return audio
    pad = min(n, int(CONTEXT_SECONDS * sr))
    if seamless:
        padded = np.concatenate([audio[-pad:], audio, audio[:pad]])
    else:
        silence = np.zeros((pad, audio.shape[1]), dtype=np.float32)
        padded = np.concatenate([silence, audio, silence])
    process = _signalsmith if engine == "signalsmith" else _librosa
    processed = process(padded, sr, rate, semitones)
    start = int(round(pad / rate))
    out = processed[start:start + out_len]
    if len(out) < out_len:
        out = np.concatenate([out, np.zeros((out_len - len(out), out.shape[1]), dtype=np.float32)])
    return out


MIN_RATE, MAX_RATE = 0.25, 4.0   # target/original tempo; beyond this the result is mush


def _fmt(value: float) -> str:
    return f"{value:g}".replace(".", "_")


def output_name(src_rel: str, *, original_bpm: float | None = None, target_bpm: float | None, semitones: float,
                engine: str, seamless: bool = True) -> str:
    """``Stretched/<folder>/<stem>[_<bpm>bpm_from<src bpm>][_<+n>st][_lr][_pad].wav`` (contract 1 path).

    The name is the cache key, so it carries everything that changes the render: the
    rate (target and source tempo, rounded to 0.01 BPM), the transposition, the engine
    and the padding mode.
    """
    src = Path(src_rel)
    parts = [src.stem]
    if target_bpm:
        parts.append(f"{_fmt(round(target_bpm, 2))}bpm")
        if original_bpm:
            parts.append(f"from{_fmt(round(original_bpm, 2))}")
    if semitones:
        parts.append(f"{'+' if semitones > 0 else '-'}{_fmt(abs(semitones))}st")
    if engine == "librosa":
        parts.append("lr")
    if not seamless:
        parts.append("pad")
    folder = Path(OUTPUT_DIR) / src.parent
    return (folder / ("_".join(parts) + ".wav")).as_posix()


def is_loop_path(src_rel: str) -> bool:
    """One-shots stretch with silence padding; everything else as a seamless loop."""
    return "One_Shots" not in Path(src_rel).parts


def stretch_file(gen_dir: Path, src: Path, *, original_bpm: float | None = None, target_bpm: float | None = None,
                 semitones: float = 0.0, engine: str | None = None, seamless: bool | None = None) -> dict:
    """Render a stretched/transposed copy under ``Stretched/``; reuses an up-to-date output.

    Returns ``{output_filename, engine, rate, duration, cached}``.
    """
    engine = engine or default_engine()
    src_rel = rel_posix(gen_dir, src)
    rate = (target_bpm / original_bpm) if (original_bpm and target_bpm) else 1.0
    if not MIN_RATE <= rate <= MAX_RATE:
        raise ValueError(f"tempo ratio {rate:.3f} is outside {MIN_RATE}..{MAX_RATE}")
    loop = is_loop_path(src_rel) if seamless is None else seamless
    out_rel = output_name(src_rel, original_bpm=original_bpm, target_bpm=target_bpm, semitones=semitones,
                          engine=engine, seamless=loop)
    out_path = Path(gen_dir) / out_rel
    if out_path.is_file() and out_path.stat().st_mtime >= src.stat().st_mtime:
        info = sf.info(str(out_path))
        return {"output_filename": out_rel, "engine": engine, "rate": rate,
                "duration": info.frames / info.samplerate, "cached": True}
    audio, sr = sf.read(str(src), dtype="float32", always_2d=True)
    out = stretch_audio(audio, sr, rate=rate, semitones=semitones, engine=engine, seamless=loop)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(out_path), out, sr, subtype="FLOAT")
    return {"output_filename": out_rel, "engine": engine, "rate": rate, "duration": len(out) / sr, "cached": False}
