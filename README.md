
# 🎵 Musica1

**AI-powered music composition suite** — generate audio clips with text prompts and arrange them into full songs using a built-in multi-track DAW. Everything runs locally on your own computer.

> **🤖 Built with Claude** — This project is an experiment in AI-accelerated development. The entire multi-track composer, Canvas DAW engine, backend APIs, and frontend were designed and implemented in collaboration with [Claude Code](https://claude.ai/claude-code) (Anthropic's coding agent). The idea: explore what it looks like to build a local-first, AI-powered music creation tool at full speed — from concept to working software — using AI models that run on your own hardware, no cloud APIs needed.

Based on [RC Stable Audio Tools](https://github.com/RoyalCities/RC-stable-audio-tools) (fork of Stability AI's Stable Audio Tools) with a custom **multi-track composer** for arranging AI-generated clips into compositions.

---

## 🚀 Get Started in 3 Steps

### 1. Clone the repo

```bash
git clone https://github.com/miikkij/Musica1.git
cd Musica1
```

### 2. Run the setup script

| Platform | Command |
|----------|---------|
| **Windows** | Double-click `setup.bat` |
| **macOS** | `chmod +x setup.sh && ./setup.sh` |
| **Linux** | `chmod +x setup.sh && ./setup.sh` |

The setup script checks your system and installs everything automatically:
- **Python** — any Python 3 runs the setup script; uv installs Python 3.10 for Musica1 itself
- **uv** — a fast package manager that sets up the Python environment
- **Node.js** — needed to build the Composer's browser interface
- **GPU/CUDA** — detects your graphics card for fast audio generation (works without one too, just slower)
- **Python packages** — all the AI/audio libraries (PyTorch, librosa, etc.)
- **Composer frontend** — builds the DAW browser app

If something is missing, the script tells you exactly what to install and where to get it.

### 3. Start Musica1

**Windows:** Double-click `start.bat`

**macOS / Linux:**
```bash
# Terminal 1 — AI Audio Generator
uv run python run_gradio.py

# Terminal 2 — Multi-Track Composer
uv run python -m composer.server.app
```

Then open in your browser:
- **http://localhost:7860** — Audio Generator (create clips from text prompts)
- **http://localhost:8000** — Multi-Track Composer (arrange clips into songs)

> **First time?** The generator will show a model downloader. Download **RoyalCities/Foundation-1** (recommended) and restart the app. After that, you can generate audio from text descriptions like *"Rhodes Piano, Warm, Rich, Chord Progression, Medium Reverb"*.

---

## What's New in Musica1

- **Multi-Track Composer** — browser-based DAW: canvas timeline, multi-clip tracks, undo/redo, live mixer, loop region, metronome
- **Generation hub** — generate loops, one-shots, variations and (with ACE-Step) full songs from the Composer as background jobs
- **Timeline AI** — regenerate a region, extend a clip, add a part over a region, extract an instrument
- **Audio tools** — BPM/key analysis with badges, match tempo, transpose, stem separation
- **Export** — WAV/MP3 with an optional loudness target (LUFS) and true-peak limiter
- See [Multi-Track Composer](#multi-track-composer) for the full list and [CHANGELOG.md](CHANGELOG.md) for the history

## Upstream Features

This repo inherits all features from RC Stable Audio Tools:

- **Dynamic Model Loading**: Enables dynamic model swaps of the base model and any future community finetune releases.

<p align="center">
  <img src="https://i.imgur.com/kB8CQ3J.gif" alt="Model Loader Gif" width="50%">
</p>


- **Random Prompt Button**: A one-click Random Prompt button tied directly onto the loaded models metadata.

<p align="center">
  <img src="https://i.imgur.com/fNEE8cR.gif" alt="Random Prompt Button Gif" width="95%">
</p>


- **BPM & Bar Selector**: BPM & Bar settings tied to the model's timing conditioning, which will auto-fill any prompt with the needed BPM/Bar info. You can also lock or unlock the BPM if you wish to randomize this as well with the Random Prompt button.

<p align="center">
  <img src="https://i.imgur.com/hcedPl5.png" alt="BPM and Bar Example Gif" width="50%">
</p>

- **Key Signature Locking**: Key signature is now tied to UI and can be locked or unlocked with the random prompt button.

<p align="center">
  <img src="https://i.imgur.com/7IXXDSZ.jpeg" alt="Key Signature Image" width="50%">
</p>

- **Automatic Sample to MIDI Converter**: The fork will automatically convert all generated samples to .MID format, enabling users to have an infinite source of MIDI.

<p align="center">
  <img src="https://i.imgur.com/R9ipGiq.gif" alt="Midi Converter Example Gif" width="50%">
</p>

- **Automatic Sample Trimming**: The fork will automatically trim all generated samples to the exact length desired for easier importing into DAWs.

<p align="center">
  <img src="https://i.imgur.com/ApH5SOM.gif" alt="Midi Converter Example Gif" width="75%">
</p>

### Upstream v1.4 features

Synced from RC Stable Audio Tools v1.4 (September 2026):

- **Model-Specific Prompt Builders**: Supported models can expose their own prompt-building controls and vocabularies. Random Prompt generation is synchronized with the builder controls so generated ideas can be adjusted manually afterward.

- **One-Shot Generation**: A dedicated One Shot mode is available for generating individual sounds and samples. One Shot generation works best with models trained for one-shot support.

- **Keybed Generation & Export**: Generate pitch-consistent keybeds across a playable range and export completed instruments to **DecentSampler** or **SFZ**. *Instrument Generation must be used with models trained for keybed support.*

- **Layered Keybeds**: Build multi-layer instruments from up to three generated keybeds, with independent layer controls and shared global effects.

- **Batch Generation**: Generate multiple loops or one-shots in a single run while using the same shared model runtime and prompt-building workflow as the main Generation interface.

New WAVs are saved into subfolders of `generations/` (`Loops/`, `One_Shots/`, `Batch_Generation/`); the Composer's clip library lists them all.

## 🔧 Manual Installation (if you prefer doing it yourself)

### 📥 Clone the Repository

```bash
git clone https://github.com/miikkij/Musica1.git
cd Musica1
```

### 🔧 Setup the Environment

Musica1 runs on **Python 3.10**. Dependencies are declared in `pyproject.toml` and pinned in `uv.lock`, and are installed with [uv](https://docs.astral.sh/uv/):

```bash
uv venv --python 3.10 .venv   # uv downloads Python 3.10 if needed
uv sync                       # installs exactly what uv.lock pins
```

On Windows and Linux the lock uses the **CUDA 12.1** builds of `torch 2.5.1`, `torchaudio` and `torchvision` from the PyTorch index, so no separate CUDA reinstall step is needed. macOS gets the regular PyPI builds (MPS/CPU).

Optional extra: `uv sync --extra audio-ml` adds stem separation (Demucs), neural beat tracking (beat_this) and high-quality stretch (Signalsmith). Without it, BPM/key analysis and stretching fall back to librosa; only stem separation is unavailable. Extra generators such as ACE-Step run as separate services (see *Optional generators*). Dev tools such as pytest are in the default `dev` group.

### 🧪 Optional (Windows / Linux): INT4 / Low-VRAM Mode (TorchAO)

This fork supports **optional** INT4 weight-only inference via TorchAO.  
It can reduce VRAM usage further, but it can be **very slow on Windows** because Triton fast-kernels are usually unavailable (falls back to slower paths). 

To enable the INT4 toggle in the UI:

**Windows (recommended, pinned):**
```bash
uv pip install torchao==0.12.0
```

**Linux:**
```bash
uv pip install torchao
```

⚠️ On Linux, using the unpinned version may require some tweaking depending on your CUDA, PyTorch, and driver versions. 

If TorchAO isn’t installed or compatible with your environment, the INT4 toggle will remain hidden/disabled.

Note: a plain `uv sync` removes packages that aren't in `uv.lock`. After installing TorchAO this way, use `uv sync --inexact` to keep it.

## ⚙️ Configuration

A sample `config.json` is included in the root directory. Customize it to specify directories for custom models and outputs (.wav and .mid files will be stored here):

```json
{
    "model_directory": "models",
    "output_directory": "generations"
}
```

## 🖥️ Usage

### 🎚️ Running the Gradio Interface

Start the Gradio interface using a batch file or directly from the command line:

#### Batch file example

```batch
@echo off
cd /d path-to-Musica1
uv run python run_gradio.py --model-config models/path-to-config/example_config.json --ckpt-path models/path-to-config/example.ckpt
pause
```

#### Basic command line example

You can launch the web UI by simply calling:

```bash
uv run python run_gradio.py
```

This will start the gradio UI. If you're running for the first time, it will launch a model downloader interface, where you can initialize the app by downloading your first model. After downloading, you will need to restart the app to get the full UI.

When you run the app AFTER downloading a model, the full UI will launch.


#### Custom command line example

You can also launch the app with custom flags:

```bash
uv run python run_gradio.py --model-config models/path-to-config/example_config.json --ckpt-path models/path-to-config/example.ckpt
```

### 🎶 Generating Audio and MIDI

Input prompts in the Gradio interface to generate audio and MIDI files, which will be saved as specified in `config.json`.

The interface includes Bar/BPM conditioning, MIDI display + conversion, Dynamic Model Loading, model-specific prompt builders, One Shot generation, Keybed generation/export, Layered Keybeds, and Batch Generation.

Models must be stored inside their own sub folder along with their accompanying config files. i.e. A single finetune could have multiple checkpoints. All related checkpoints could go inside of the same "model1" subfolder but its important their associated config file is included within the same folder as the checkpoint itself.

To switch models simply pick the model you want to load using the drop down and pick "Load Model". 

### 🤗 Downloading models from HuggingFace

![hffs.gif](hffs.gif)

When you launch with `uv run python run_gradio.py`, it will:

1. First check if the `models` folder contains a downloaded model.
2. If a model is available, it will launch the full UI with a checkpoint loaded.
3. If the models folder is empty, it will launch the Hugging Face model downloader, where you can select from the preset models or enter a Hugging Face repo ID manually. After downloading a model, restart the app to launch the full UI.
4. To customize the preset models shown in the downloader dropdown, edit the `config.json` file and add entries to the `hffs[0].options` array.

The downloader keeps the files needed to run the model, such as checkpoints, configuration files, README files, and licenses, while avoiding unnecessary repository assets.

## Multi-Track Composer

A built-in browser-based DAW for arranging AI-generated audio clips into full compositions.

### Quick Start

Double-click `start.bat` to launch both the Gradio generator and the Composer. Or run them separately:

```bash
# Terminal 1: Audio generator
uv run python run_gradio.py

# Terminal 2: Composer
uv run python -m composer.server.app
```

Then open http://localhost:8000 in your browser.

### Setup (first time only)

The composer frontend needs Node.js 22.12+ and is built once (`start.bat` does this for you and rebuilds when the sources change):

```bash
cd composer
npm ci
npm run build
```

The backend dependencies (FastAPI, uvicorn, …) are part of `uv sync`.

### How it works

1. **Generate clips** in the Gradio UI (port 7860, "Send to Composer") or in the Composer's Generate panel
2. **Drag clips** from the clip library onto the timeline (below the last track = new track)
3. **Arrange** — move clips (also between tracks), loop-extend by dragging the right edge, mix with volume/pan/mute/solo
4. **Play** with Space; loop a region drawn in Select mode; metronome with `M`
5. **Right-click** a clip for loop, duplicate, mute, analysis, tempo/key and AI actions
6. **Undo** anything with Ctrl+Z
7. **Export** the mix (WAV/MP3, optional loudness target); **Save/Load** projects (also auto-saved in the browser)

### Features

**Timeline and editing**
- **Canvas timeline** — multi-clip tracks, waveforms (server-side peaks, cached), bar/beat grid, minimap, vertical and horizontal scrolling, zoom
- **Three modes** — Cursor (seek), Move (drag clips), Select (draw the loop region), keys 1/2/3
- **Clip looping** — drag the right edge, or Loop x2 / x4 / Loop to Fill from the clip menu
- **BPM snap** — clips snap to bars when moving (toolbar toggle)
- **Undo/redo** — every document edit, up to 200 steps (Ctrl+Z, Ctrl+Shift+Z / Ctrl+Y, toolbar)
- **Per-clip mute** — mute one clip from its menu; muted clips are dimmed and skipped in playback and export
- **Volume automation** — per-track lanes with draggable points
- **Missing audio** — clips whose file is gone stay as red placeholders and are saved unchanged

**Mixer and transport**
- **Live mixer** — track volume, pan, mute/solo and master, applied during playback
- **Loop region** — draw it in Select mode, drag its edges on the ruler, `L` toggles looping
- **Metronome** — `M`, accented downbeat, optional one-bar count-in, any time signature
- **Auto-stop** at the end of the arrangement

**Generation**
- **Generate panel** — choose the generator and mode (Loop, One-shot, Variations ×N, Full song); the form follows the generator's parameters; progress with queue position, Cancel and a list of recent generations
- **Variations** land as a group in the library; **Audition** plays the takes one after another
- **Match tempo** — Foundation-1 only knows 100/110/120/128/130/140/150 BPM; for other project tempos the panel offers to generate at the nearest one and stretch to yours
- **Timeline AI actions** (ACE-Step) — Regenerate Region, Extend Clip, Add Part Over Region, Extract Instrument, Full Song Draft
- **Sampler options, prompt guide, random prompt, tag autocomplete**
- **Send to Composer** — button in the Gradio UI announces a clip to the open Composer

**Audio tools**
- **Analysis** — BPM (beat_this, librosa fallback), key and loudness per clip, shown as badges that turn amber when they clash with the project tempo or key (the project key is optional)
- **Match Project Tempo / Transpose** — high-quality Signalsmith stretch, always re-rendered from the original file
- **Split to Stems** — Demucs (vocals, 4 or 6 stems) onto new tracks, source muted
- **Export** — WAV or MP3, optional loudness target (-14/-16/-9 LUFS) with a true-peak limiter; mixes over 0 dBFS are limited, never clipped

**Project**
- **Save/Load** as JSON (format v2, older files migrate), autosave in the browser, New Project
- **Dark theme** consistent with the Gradio UI

### Keyboard Shortcuts

| Key | Action |
|-----|--------|
| Space | Play / Stop |
| Home | Seek to the start |
| 1 / 2 / 3 | Cursor / Move / Select mode |
| Ctrl+Z | Undo |
| Ctrl+Shift+Z / Ctrl+Y | Redo |
| Delete / Backspace | Delete the selected automation point, else the selected clip |
| D | Duplicate the selected clip |
| L | Loop on/off |
| M | Metronome on/off |
| + / = | Zoom in |
| - | Zoom out |
| Escape | Clear the automation selection, close menus and dialogs |
| Ctrl+S | Save project |
| H | Help dialog |
| Wheel / Shift+wheel / Ctrl+wheel | Scroll tracks / scroll the timeline / zoom |

### Architecture

```
Browser
├── Gradio UI (port 7860) ── "Send to Composer" ──┐
└── Composer App (port 8000)                       │
    ├── Canvas timeline + Web Audio player         │
    └── FastAPI backend ◄──────────────────────────┘
        ├── /api/events          (server-sent events: clips, job progress)
        ├── /api/jobs            (background jobs: list, status, cancel)
        ├── /api/generators      (available generators + capabilities)
        ├── /api/generate        (start a generation job: Gradio or ACE-Step)
        ├── /api/clips           (list/serve WAVs, Send to Composer notify)
        ├── /api/clips/…/peaks   (waveform peaks)
        ├── /api/analyze         (BPM, beats, key, loudness)
        ├── /api/bpm             (BPM only, older shape)
        ├── /api/stretch         (time-stretch / transpose)
        ├── /api/stems           (stem separation job)
        ├── /api/loop            (render a clip repeated)
        ├── /api/project         (save/load)
        └── /api/export          (mix to WAV/MP3, loudness target)
```

### Syncing with Upstream

This repo tracks [RoyalCities/RC-stable-audio-tools](https://github.com/RoyalCities/RC-stable-audio-tools) as `upstream`:

```bash
git pull upstream main   # fetch latest changes from RC Stable Audio Tools
```

---

## Optional generators

The Composer talks to generation backends over HTTP and shows only what is installed and running. A backend that isn't reachable is listed but disabled, and its tooltip says why. Generators run as **separate services in their own folders and virtual environments**, never inside Musica1's `.venv`.

| Generator | What it adds | Needs |
|---|---|---|
| **RC Gradio** (built in) | Loop, One-shot, Variations ×N, MIDI, style transfer from a clip | `run_gradio.py` running (port 7860) |
| **ACE-Step 1.5** (MIT) | Full songs with lyrics; timeline actions Regenerate Region, Extend, Add Part, Extract Instrument | Separate install, ~15 GB of models, NVIDIA GPU (CUDA 12.8 driver) |
| Stable Audio 3 | Not wired in yet. See `docs/superpowers/specs/2026-10-09-sa3-feasibility.md` | Gated Hugging Face weights |

**Foundation-1.2:** the *Samples* and *Keybeds* checkpoints are in the same `RoyalCities/Foundation-1` repo as Foundation-1 and are picked up from `models/` automatically; *Samples* loads first.

### ACE-Step 1.5

```powershell
# outside the Musica1 folder (it needs Python 3.11 and its own torch)
git clone https://github.com/ACE-Step/ACE-Step-1.5 ..\ACE-Step-1.5
cd ..\ACE-Step-1.5
uv sync
uv run acestep-download --model acestep-v15-base   # turbo + base models, ~15 GB
cd ..\Musica1
start_ace_step.bat                                  # or set "ace_step_autostart": true for start.bat
```

`config.json` settings: `ace_step_url` (default `http://127.0.0.1:8011`), `ace_step_dir` (default `../ACE-Step-1.5`) and `ace_step_autostart`.

- The script loads the turbo model plus the base model, which **Add Part** and **Extract** need. Set `ACE_STEP_NO_BASE=1` to save about 5 GB of VRAM; those two actions are then unavailable.
- It keeps idle models in system RAM (`ACESTEP_OFFLOAD_TO_CPU=true`) so they fit next to the Gradio model on a 24 GB GPU.
- Generated files go to `generations/ACE/`.

**Timeline actions.** Draw a region in Select mode (key `3`), then right-click:
- **Regenerate Region**: a new take of that part of a clip. It goes on a new track; the original track is muted for A/B, not deleted.
- **Extend Clip**: continues a clip by 2, 4, 8 or 16 bars.
- **Add Part Over Region**: a bass, drums or other part generated against the mix of the region.
- **Extract Instrument**: isolates one instrument from a clip.
- **Full Song Draft**: a whole song from a prompt and optional lyrics, at the project tempo and key.

Every action is a single undo step.

## 🛠️ Advanced Usage

For detailed instructions on training and inference commands, flags, and additional options, refer to the main GitHub documentation:
[Stable Audio Tools Detailed Usage](https://github.com/Stability-AI/stable-audio-tools)

---

~~I did my best to make sure the code is OS agnostic but I've only been able to test this with Windows / NVIDIA. Hopefully it works for other operating systems.~~ The project now fully supports macOS and Apple Silicon (M1 and above). Special thanks to [@cocktailpeanut](https://github.com/cocktailpeanut) for their help!

If theres any other features or tooling that you may want let me know on here or by contacting me on [Twitter](https://x.com/RoyalCities). I'm just a hobbyist but if it can be done I'll see what I can do.

Have fun!
