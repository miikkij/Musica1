"""Waveform peaks for the timeline: min/max per block of samples, int8, cached on disk.

Binary format (``int8-minmax``): ``2 * ceil(frames / spp)`` signed bytes, interleaved
``[min, max]`` per block, scaled by 127 and taken across all channels. Small enough to
ship whole (a 30 s clip at 256 samples per peak is about 10 KB); the client builds its
coarser zoom levels from it.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import soundfile as sf

from composer.server.services import filecache

CACHE_KIND = "peaks"
DEFAULT_SPP = 256
MIN_SPP, MAX_SPP = 32, 65536
FORMAT = "int8-minmax"
BLOCK_FRAMES = 1 << 20  # decode long files in chunks


@dataclass
class Peaks:
    data: bytes
    sample_rate: int
    frames: int
    samples_per_peak: int
    etag: str


def valid_spp(spp: int) -> bool:
    return MIN_SPP <= spp <= MAX_SPP and spp & (spp - 1) == 0


def compute(audio: np.ndarray, spp: int) -> np.ndarray:
    """(frames, channels) float -> int8 array of interleaved [min, max] per ``spp`` frames."""
    if audio.ndim == 1:
        audio = audio[:, None]
    n = len(audio)
    blocks = -(-n // spp) if n else 0
    out = np.zeros((blocks, 2), dtype=np.float32)
    if blocks:
        padded = np.zeros((blocks * spp, audio.shape[1]), dtype=np.float32)
        padded[:n] = audio
        shaped = padded.reshape(blocks, spp * audio.shape[1])
        out[:, 0] = shaped.min(axis=1)
        out[:, 1] = shaped.max(axis=1)
        # the zero padding must not widen the last block
        tail = audio[(blocks - 1) * spp:]
        out[-1] = (tail.min(), tail.max())
    return np.clip(np.round(out * 127), -127, 127).astype(np.int8).reshape(-1)


def _compute_file(path: Path, spp: int) -> tuple[np.ndarray, int, int]:
    info = sf.info(str(path))
    chunks = []
    step = max(spp, (BLOCK_FRAMES // spp) * spp)  # chunk edges on block edges
    with sf.SoundFile(str(path)) as f:
        while True:
            block = f.read(step, dtype="float32", always_2d=True)
            if not len(block):
                break
            chunks.append(compute(block, spp))
    data = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.int8)
    return data, info.samplerate, info.frames


def get(path: Path, spp: int = DEFAULT_SPP) -> Peaks:
    key = filecache.file_key(path)
    etag = f'"{key[:16]}-{spp}"'
    meta = filecache.read_json(CACHE_KIND, f"{key}-{spp}")
    data = filecache.read_bytes(CACHE_KIND, f"{key}-{spp}", ".bin") if meta else None
    if data is None or meta is None:
        arr, sr, frames = _compute_file(path, spp)
        data = arr.tobytes()
        meta = {"sample_rate": sr, "frames": frames}
        try:
            filecache.write_bytes(CACHE_KIND, f"{key}-{spp}", ".bin", data)
            filecache.write_json(CACHE_KIND, f"{key}-{spp}", meta)
        except OSError:
            pass  # serve uncached
    return Peaks(data, meta["sample_rate"], meta["frames"], spp, etag)
