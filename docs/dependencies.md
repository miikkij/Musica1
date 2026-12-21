# Dependencies

`pyproject.toml` `[project]` is the source of truth and `uv.lock` pins it (Python 3.11 only; torch/torchaudio/torchvision come from the PyTorch cu128 index on Windows/Linux). Add a package with `uv add <pkg>`; heavy ML extras go in the optional group `audio-ml`, are imported lazily, and features either fall back (analysis, stretch: librosa) or return 501 when they are missing (contract 5). External generators (ACE-Step) are separate services and add no dependencies. `uv sync` removes anything not in the lock; use `uv sync --inexact` to keep manual extras like torchao.

- **Version caps that matter (verified live, Dec 2026):** torch 2.8.0 + CUDA 12.8 (RTX 50-series support, driver 570+; fixes CVE-2025-32434). `torchaudio==2.8.0`: 2.9 drops `torchaudio.load/save` (moved to torchcodec), which the upstream code calls about 28 times. transformers is no longer capped below 5.19 (that cap existed only because 5.19+ calls `torch.accelerator`, missing in torch 2.5.1). Python 3.11: basic-pitch asks for TensorFlow<2.15.1 there (TF 2.15 needs protobuf>=3.20, descript-audiotools pins <3.20), so `[tool.uv] override-dependencies` drops it and basic-pitch runs its ONNX model (`onnxruntime`, as it already did on Windows); MIDI output is the same. The torch 2.5.1 -> 2.8 switch changed a fixed-seed take slightly (correlation 0.9998, difference -46.7 dBFS; a different seed: 0.04), Python 3.10 -> 3.11 with the same torch was bit-identical (`tools/generation_check.py`). `scipy>=1.10,<1.12` and `sentencepiece>=0.2.1` replaced upstream's 1.8.1 / 0.1.99 pins (seeded generation is bit-identical). Still pinned by upstream and accepted: protobuf 3.19 (descript-audiotools), pytorch-lightning 2.1 (`train` extra), setuptools<81 (librosa 0.9 uses pkg_resources). After any dependency change, load a model in `run_gradio.py` and generate once before merging.
- **`audio-ml` extra:** `beat-this`, `python-stretch` and `demucs` (`uv sync --extra audio-ml`). `pyloudnorm` is a base dependency. Before installing anything into the shared venv, dry-run with a constraints file pinning `torch==2.8.0+cu128`, `torchaudio==2.8.0+cu128`, `numpy==1.24.4`, `scipy==1.11.4`, `librosa==0.9.2` and `protobuf==3.19.6`, e.g. `uv pip install --dry-run -c constraints.txt <pkg>`.
- **Config overrides:** `MUSICA1_GENERATIONS_DIR`, `MUSICA1_PROJECTS_DIR`, `MUSICA1_GRADIO_URL`, `MUSICA1_GRADIO_AUTH` (`user:pass`), `MUSICA1_CACHE_DIR`, `MUSICA1_AUDIO_ML_DEVICE` (`auto|cuda|cpu`), `MUSICA1_AUTO_ANALYZE` (`0` turns background analysis off), `MUSICA1_AUDIO_SEPARATOR_CMD`, `MUSICA1_ACE_STEP_URL`, `MUSICA1_ACE_STEP_API_KEY` and `MUSICA1_TRUST_CKPT` (`1` trusts every `.ckpt`. A `.ckpt` is a pickle: it is always loaded with `torch.load(weights_only=True)` first, a real safeguard since torch 2.6; only one that needs more than tensors is unpickled fully, and only from `models/<owner>-<repo>/` of a repo listed in `config.json` `hffs` or with this variable, else it is refused. `.safetensors` always load). A broken `config.json` stops the server with a `ConfigError` naming the line and column; an unknown `audio_ml_device` falls back to `auto` with a warning. The same settings exist in `config.json` as `cache_directory`, `audio_ml_device`, `auto_analyze`, `audio_separator_cmd` and `separator_models_directory`.

## Extras

- `audio-ml`: in-process analysis, stretch and stems (above).
- `train`: training and dataset tools only (`train.py`, `pre_encode.py`, `stable_audio_tools/training`, `stable_audio_tools/data`): aeiou, auraloss, ema-pytorch, pedalboard, prefigure, pytorch_lightning, s3fs, webdataset. The Gradio app uses the vendored `stable_audio_tools/interface/aeiou.py` for its spectrogram. `uv sync --extra train` before training.
- Platforms: Windows, Linux and Apple Silicon macOS (`tool.uv.environments`); PyTorch has no Intel-Mac wheels since 2.3.
- `tools/generation_check.py` renders a fixed-seed Foundation-1.2 take and compares it with an earlier one (bit-identical, or difference figures): run it before and after a dependency change.

## Advisories

The nightly CI `audit` job runs pip-audit on the lock (all extras) and `npm audit`;
`tools/audit_check.py` lists every vulnerable package and fails the (non-blocking) job for one
that is not in `tools/audit-accepted.json`, which names each accepted package and why. Dependabot
(`.github/dependabot.yml`) opens weekly update PRs for GitHub Actions and the frontend's dev
dependencies only: the Python pins need the model-load check above.

## Upstream

`upstream` is RoyalCities/RC-stable-audio-tools. `.github/upstream-main` is the upstream commit
last merged; the weekly `Upstream watch` workflow opens an issue when upstream main moves, with
`tools/upstream_deps.py` comparing upstream's setup.py with `pyproject.toml` (run it locally with
`uv run --no-project --python 3.12 tools/upstream_deps.py [<sha>]`). After merging, update the file.

## External generators

Installed outside this repo with their own environments; none of their dependencies go in
`pyproject.toml`. Versions Musica1 was last checked against (2026-12-13):

| Generator | Version | Where | Notes |
|---|---|---|---|
| Foundation-1 / 1.2 | HF `RoyalCities/Foundation-1` @ `7b10fbbb` | `models/` (upstream downloader) | Runs in the Gradio app (our venv) |
| ACE Music V1 Flash | `acemusic` 0.3.3 (checked live 2026-12-22; weights unchanged since 2026-12-12) | `../ACE-Music/bin/acemusic.exe` or `%USERPROFILE%\.local\bin` | Its own uv-managed Python 3.13 environment (`acemusic setup`; 0.3.3: torch 2.14.0+cu130, vLLM 0.33.0, needs a driver with CUDA 13.0 or newer); update: rerun the install line, then `acemusic setup`. Into `../ACE-Music/bin`: `install.ps1 -Prefix ..\ACE-Music\bin` (the old program stays as `acemusic.previous.exe`) |
| SheetSage2 (for ACE Music covers of any clip) | HF `m-a-p/SheetSage2` + `m-a-p/MERT-v2-FullSong` | any folder, registered with `acemusic sheetsage2 <folder>` | Its own Python 3.11 venv: torch 2.8.0+cu128, transformers 4.45.2 (`SheetSage2/requirements.txt`); weights CC BY-NC 4.0 |
| ACE-Step 1.5 | `ca1e85f` | `../ACE-Step-1.5` (`ace_step_dir`) | Its own Python 3.11 venv, torch 2.7.1+cu128 |

The weekly `Upstream watch` covers only RC Stable Audio Tools; check the others by hand (ACE
Music's GitHub releases, `git fetch` in ACE-Step, the HF repo's commit).
