"""Import the user's own audio into the library (Imported/<name>.wav).

Any format libsndfile reads (WAV, FLAC, OGG, AIFF, and MP3 with libsndfile >= 1.1) is
decoded and stored as a 24-bit WAV, so the library, the browser and every tool see a plain
WAV clip (contract 1). Names are sanitised and never overwrite an existing file.
"""
from __future__ import annotations

import io
import re
from pathlib import Path

import numpy as np
import soundfile as sf

from composer.server.services import filecache
from composer.server.services.paths import rel_posix

IMPORT_DIR = "Imported"
MAX_IMPORT_BYTES = 200 * 1024 * 1024
MAX_IMPORT_SECONDS = 20 * 60


class ImportRejected(ValueError):
    """The upload can't be imported; the message is shown to the user (HTTP 422)."""


def safe_stem(original_name: str) -> str:
    """A file-system safe stem from the uploaded file's name (no folders, no dots at the ends)."""
    base = str(original_name or "").replace("\\", "/").rsplit("/", 1)[-1]
    stem = Path(base).stem if "." in base else base
    stem = re.sub(r"[^\w\- ]+", "_", stem).strip(" ._")
    return stem[:80] or "audio"


def free_path(folder: Path, stem: str) -> Path:
    candidate = folder / f"{stem}.wav"
    n = 2
    while candidate.exists():
        candidate = folder / f"{stem}_{n}.wav"
        n += 1
    return candidate


def import_audio(gen_dir: Path, original_name: str, data: bytes) -> dict:
    """Decode ``data`` and store it as Imported/<stem>.wav. Returns {filename, duration, sampleRate}."""
    if not data:
        raise ImportRejected("The file is empty")
    # Check the length from the header first: a small compressed file can decode to gigabytes.
    try:
        info = sf.info(io.BytesIO(data))
    except Exception as e:  # libsndfile names the problem ("Format not recognised" etc.)
        raise ImportRejected(f"Not an audio file this server can read (WAV, FLAC, OGG, AIFF, MP3): {e}") from None
    if info.frames > 0 and info.samplerate > 0 and info.frames / info.samplerate > MAX_IMPORT_SECONDS:
        raise ImportRejected(
            f"The file is {info.frames / info.samplerate / 60:.0f} min long; the limit is {MAX_IMPORT_SECONDS // 60} min")
    try:
        audio, sr = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
    except Exception as e:
        raise ImportRejected(f"Not an audio file this server can read (WAV, FLAC, OGG, AIFF, MP3): {e}") from None
    if len(audio) == 0:
        raise ImportRejected("The file has no audio")
    seconds = len(audio) / sr
    if seconds > MAX_IMPORT_SECONDS:  # formats whose header doesn't know the length
        raise ImportRejected(f"The file is {seconds / 60:.0f} min long; the limit is {MAX_IMPORT_SECONDS // 60} min")
    if audio.shape[1] > 2:
        audio = audio[:, :2]
    np.clip(audio, -1.0, 1.0, out=audio)
    folder = Path(gen_dir) / IMPORT_DIR
    folder.mkdir(parents=True, exist_ok=True)
    target = free_path(folder, safe_stem(original_name))
    filecache.write_audio_atomic(target, audio, sr, subtype="PCM_24")
    return {"filename": rel_posix(gen_dir, target), "duration": round(seconds, 3), "sampleRate": sr}
