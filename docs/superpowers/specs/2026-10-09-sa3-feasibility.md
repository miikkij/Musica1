# Stable Audio 3 in Musica1: feasibility spike (2026-10-09)

**Verdict: technically feasible on this PC (RTX 4090, 24 GB) in a separate venv, but blocked today by gated model access. Nothing was installed and no generator was added.** The weights need an HF account that has accepted Stability's licence, plus a token. This machine has neither (`huggingface_hub.whoami()` → `LocalTokenNotFoundError`; `GET .../stable-audio-3-small-music/resolve/main/model_config.json` → HTTP 401). A generator I can't run even once would be unverified code, so per the session plan this spike ends with this document. ACE-Step 1.5 already covers repaint, extend and song in Musica1.

## Sources checked

- `Stability-AI/stable-audio-3` at HEAD `3a82c807` (2026-09-29): README, `pyproject.toml`, `uv.lock`, `stable_audio_3/model.py`, `models/transformer.py`, `run_gradio.py`, `docs/workflows/inference.md`, plus issues and PRs #21, #23, #37 and #56.
- HF API for `stabilityai/stable-audio-3-{small-music,small-sfx,medium}`.
- The Stability announcement post.
- Wheel listings: Dao-AILab/flash-attention, mjun0812/flash-attention-prebuild-wheels and kingbri1/flash-attention releases; PyTorch cu126/cu128 indexes.

## Findings

| Question | Answer |
|---|---|
| Python / torch | `requires-python >=3.10`, **`torch==2.7.1`, `torchaudio==2.7.1` (exact pins)**. Musica1's torch 2.5.1+cu121 can't be shared, so SA3 needs its own venv (which the rules require anyway). |
| CUDA on Windows | The lock only uses the cu126 index on Linux x86_64. **On Windows, a plain `uv sync` installs CPU-only torch.** Install CUDA torch first (`uv pip install torch==2.7.1 torchaudio==2.7.1 --index-url https://download.pytorch.org/whl/cu126`), then `uv sync --no-install-package torch --no-install-package torchaudio`. |
| Flash Attention 2 | The README says Medium "requires FA2". In code, `flash_attn` imports are guarded (`models/transformer.py`), and PR #21 (2026-05-14) added an SDPA fallback reported as numerically identical. Small runs without it. A Windows wheel matching cu126 / torch 2.7 / cp310 exists (community-built, untested here): `mjun0812/flash-attention-prebuild-wheels` v0.4.19 `flash_attn-2.8.3+cu126torch2.7-cp310-cp310-win_amd64.whl`. Dao-AILab publishes no Windows wheels. `uv sync` removes flash-attn again unless you use `--inexact`. |
| Gated access | All three repos are `gated: auto`: click "agree" on each model page (approval is automatic), then `hf auth login` or `HF_TOKEN`. The text encoder (T5Gemma) is rehosted inside each SA3 repo. |
| Downloads | Small-Music ≈ 3.5 GB, Small-SFX ≈ 3.5 GB, Medium ≈ 10.4 GB (`model.safetensors` 9.2 GB + T5Gemma 1.2 GB). E: has > 400 GB free. |
| VRAM | Peak per the README: Small 1.7–2.4 GB, Medium 5.1–6.5 GB (with flash). No-flash and Windows numbers are not published. Note that this GPU already holds Gradio (~4.5 GB), ACE-Step and about 10 GB used by other applications. |
| Inference API | `StableAudioModel.from_pretrained("small-music" \| "small-sfx" \| "medium")`, then one `generate(prompt, duration, steps=8, cfg_scale=1.0, seed, init_audio=(sr, tensor), init_noise_level, inpaint_audio=(sr, tensor), inpaint_mask_start_seconds, inpaint_mask_end_seconds, ...)`. Continuation means `duration > len(inpaint_audio)` with `inpaint_mask_start_seconds = len(audio)`. **Gotcha:** audio inputs are `(sample_rate, tensor)`, the opposite order to `torchaudio.load()`. Output is 44.1 kHz stereo float in [-1, 1], up to 120 s (Small) or 380 s (Medium). |
| Server | No HTTP API. The bundled Gradio app hard-codes `launch(share=True)` (a public tunnel), ignores `--username`/`--password` and has no port flag. Don't run it as is. A tiny FastAPI wrapper around `StableAudioModel` would be cleaner. |
| Licence | Stability AI Community License (commercial use above $1M annual revenue needs an Enterprise licence), plus the Gemma terms. |

## What it would take (when you want it)

1. Accept the licence on the three HF model pages and run `hf auth login` (or set `HF_TOKEN`) in the SA3 venv.
2. Install outside the repo, e.g. `E:\dev\GitHub\stable-audio-3`:
   ```powershell
   git clone https://github.com/Stability-AI/stable-audio-3; cd stable-audio-3
   uv venv --python 3.10
   uv pip install torch==2.7.1 torchaudio==2.7.1 --index-url https://download.pytorch.org/whl/cu126
   uv sync --no-install-package torch --no-install-package torchaudio
   # Medium only, optional:
   uv pip install https://github.com/mjun0812/flash-attention-prebuild-wheels/releases/download/v0.4.19/flash_attn-2.8.3%2Bcu126torch2.7-cp310-cp310-win_amd64.whl
   ```
3. Smoke test: `uv run stable-audio -p "warm rhodes chords" --duration 10 -o test.wav` with Small-Music, then with Medium (with and without flash-attn; listen for the "static glitch" the README mentions).
4. Musica1 side, following the ACE-Step pattern (`services/generators/ace_step.py`):
   - A ~80-line FastAPI wrapper next to the SA3 install: `POST /generate {mode: text|inpaint|extend, prompt, duration, region, seed, steps, cfg}` plus a multipart source; it returns a WAV and serialises GPU use.
   - `services/generators/sa3.py`, with capabilities `song`, `repaint` and `extend` (Medium) or `oneshot`/`loop` (Small-SFX/Music).
   - Off by default behind `config.json` `enable_sa3`. Registration order puts ACE-Step first for the shared capabilities.
   - The timeline AI actions and the Generate panel pick it up automatically from `GET /api/generators`.

## Exact blockers today

1. **Gated weights:** needs your HF account to accept the licence and a token on this machine. I can't do that on your behalf.
2. **Medium on Windows is unverified:** the README's FA2 requirement versus the code's SDPA fallback, and a community-built flash-attn wheel. This can only be checked once item 1 is done.
