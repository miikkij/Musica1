"""Fixed-seed generation check for dependency changes (CLAUDE.md: "after any dependency
change, load a model and generate once").

    uv run python tools/generation_check.py --out take.wav [--ref other.wav]

Loads Foundation-1.2 (Samples) from models/RoyalCities-Foundation-1, renders an 8-bar loop at
120 BPM with seed 42 (100 steps, CFG 7, dpmpp-3m-sde, fp16 on CUDA), writes a 16-bit WAV and
prints its SHA-256 and level. With --ref it compares against an earlier take: bit-identical,
or max/RMS difference, correlation and log-spectral distance, so a run on another torch build
(different kernels) can be judged by ear and by number.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

MODEL_DIR = ROOT / "models" / "RoyalCities-Foundation-1"
PROMPT = "Rhodes Piano, Warm, Rich, Vintage, Medium Reverb, Chord Progression, Slow Speed, 8 Bars, 120 BPM, A minor"


def render(out: Path, ckpt: str, steps: int, seed: int) -> None:
    import numpy as np
    import soundfile as sf
    import torch

    from stable_audio_tools.inference.generation import generate_diffusion_cond
    from stable_audio_tools.models.factory import create_model_from_config
    from stable_audio_tools.models.utils import load_ckpt_state_dict

    device = "cuda" if torch.cuda.is_available() else "cpu"
    cfg = json.loads((MODEL_DIR / "model_config.json").read_text(encoding="utf-8"))
    t0 = time.time()
    model = create_model_from_config(cfg)
    state = load_ckpt_state_dict(str(MODEL_DIR / ckpt))
    model.load_state_dict(state)
    model = model.to(device).eval()
    if device == "cuda":
        model = model.to(torch.float16)
    print(f"torch {torch.__version__}, cuda {torch.version.cuda}, device {device}, model loaded in {time.time() - t0:.1f} s")

    sr = cfg["sample_rate"]
    seconds = 16.0  # 8 bars at 120 BPM
    t0 = time.time()
    with torch.no_grad():
        audio = generate_diffusion_cond(
            model, steps=steps, cfg_scale=7.0, seed=seed, device=device,
            conditioning=[{"prompt": PROMPT, "seconds_start": 0, "seconds_total": seconds}],
            sample_size=cfg["sample_size"], sample_rate=sr, sampler_type="dpmpp-3m-sde",
            sigma_min=0.03, sigma_max=500, batch_size=1,
        )
    print(f"generated in {time.time() - t0:.1f} s")
    audio = audio[0, :, : int(seconds * sr)].float().clamp(-1, 1).cpu().numpy().T
    pcm = (audio * 32767).round().astype(np.int16)
    sf.write(out, pcm, sr, subtype="PCM_16")


def describe(path: Path, ref: Path | None) -> None:
    import numpy as np
    import soundfile as sf

    a, sr = sf.read(path, dtype="int16", always_2d=True)
    print(f"{path.name}: sha256 {hashlib.sha256(a.tobytes()).hexdigest()[:16]}, "
          f"{len(a) / sr:.2f} s, rms {20 * np.log10(np.sqrt(np.mean((a / 32768.0) ** 2)) + 1e-12):.1f} dBFS")
    if ref is None:
        return
    b, _ = sf.read(ref, dtype="int16", always_2d=True)
    n = min(len(a), len(b))
    x, y = a[:n].astype(np.float64) / 32768, b[:n].astype(np.float64) / 32768
    if np.array_equal(a[:n], b[:n]) and len(a) == len(b):
        print("vs ref: bit-identical")
        return
    d = x - y
    corr = float(np.corrcoef(x.ravel(), y.ravel())[0, 1])

    def logspec(z):
        frames = np.lib.stride_tricks.sliding_window_view(z.mean(axis=1), 2048)[::512] * np.hanning(2048)
        return np.log10(np.abs(np.fft.rfft(frames, axis=1)) ** 2 + 1e-10)
    lsd = float(np.mean(np.sqrt(np.mean((10 * (logspec(x) - logspec(y))) ** 2, axis=1))))
    print(f"vs ref: NOT bit-identical; max diff {np.abs(d).max():.4f}, rms diff "
          f"{20 * np.log10(np.sqrt(np.mean(d ** 2)) + 1e-12):.1f} dBFS, correlation {corr:.4f}, log-spectral distance {lsd:.2f} dB")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--ref", type=Path)
    ap.add_argument("--ckpt", default="Foundation-1.2-Samples.safetensors")
    ap.add_argument("--steps", type=int, default=100)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--compare-only", action="store_true", help="only compare --out with --ref")
    args = ap.parse_args()
    if not args.compare_only:
        render(args.out, args.ckpt, args.steps, args.seed)
    describe(args.out, args.ref)


if __name__ == "__main__":
    main()
