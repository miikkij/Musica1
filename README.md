# 🎵 Musica1

**A local AI music studio.** Generate loops, one-shots and full songs from text prompts, then arrange, mix and export them in a browser-based multi-track DAW. Everything runs on your own computer: no cloud APIs, no accounts.

![Musica1 Composer: a six-track arrangement with Intro/Build/Drop/Outro section markers on a bar ruler, waveforms with fades and BPM/key badges, a volume automation lane, a track with EQ and reverb (FX), two take lanes under the Lead track, and the Generate panel set to ACE Music Flash with its Stop button and ACE Music credit](docs/images/composer.png)

Musica1 builds on [RC Stable Audio Tools](https://github.com/RoyalCities/RC-stable-audio-tools) (RoyalCities' fork of Stability AI's Stable Audio Tools) and adds the **Composer**: a canvas DAW with a generation hub, timeline AI actions and audio analysis tools.

> **🤖 Built with Claude.** Musica1 is an experiment in AI-accelerated development: the Composer, its DAW engine, the backend and the tests were designed and written together with [Claude Code](https://claude.com/claude-code).

---

## ✨ Highlights

- **Multi-track Composer.** Canvas timeline with multi-clip tracks, loop-extend, trim/split/fades and crossfades, multi-select with copy/paste, undo/redo, live mixer (volume, pan, mute/solo, master), volume automation, clip gain, track EQ and reverb, loop region, metronome and count-in. Every edit also works from the keyboard.
- **Record, comp and layer.** Record your microphone onto a track or a take lane, stack takes and comp the best parts with crossfades, play a clip's MIDI with a built-in instrument and edit it in a piano roll, bounce tracks and clips, A/B your mix against a reference song.
- **Fast workflow.** Section markers on a bar ruler (each section can carry its own prompt), level meters with a loudness readout, a position display, a command palette (Ctrl+K), and a clip library with search, filters, favourites and one-click preview. Import your own audio by dropping files on the timeline.
- **Generation hub.** Generate loops, one-shots, variations and full songs from inside the Composer as background jobs with progress and cancel. Generators: [Foundation-1.2](https://huggingface.co/RoyalCities/Foundation-1) via the Gradio app, and optionally [ACE Music](https://acemusic.ai) V1 Flash (whole songs in seconds, at the project's tempo, key and metre) and [ACE-Step 1.5](https://github.com/ACE-Step/ACE-Step-1.5).
- **Timeline AI.** Regenerate a region, extend a clip, add a part over a region, extract an instrument, draft a whole song, generate takes into the loop region or for every section, rewrite a song from the playhead, cover any clip in another style.
- **Audio tools.** BPM, key and loudness analysis shown as badges, Match Project Tempo and Transpose (Signalsmith Stretch), Split to Stems (Demucs).
- **Mastered export.** WAV or MP3 with an optional loudness target (−14 / −16 / −9 LUFS) and a true-peak limiter. Hot mixes are limited, never clipped.
- **Everything from upstream.** Prompt builders, BPM/bar and key conditioning, automatic MIDI conversion, keybed instruments for DecentSampler/SFZ, batch generation.

| Sidebar: generate panel and clip library | Clip menu with AI and audio tools |
|:---:|:---:|
| <img src="docs/images/sidebar.png" alt="Sidebar with the ACE Music Flash full-song form, its running state and Stop button, the Songs by ACE Music credit, library search, filter chips and clips with BPM and key badges" width="240"> | <img src="docs/images/context-menu.png" alt="Clip context menu (Split, Duplicate, Mute, Loop, Show MIDI, Tempo and Key, Gain, Bounce, Move to a Take Lane, MIDI) with the AI submenu open: Regenerate Region, Extend Clip, Cover in Another Style, Add Part Over Region, Extract Instrument and Split to Stems; Rewrite From Playhead is greyed out because it is only for ACE Music Flash songs" width="460"> |
| **Export: format, bit depth, loudness, range, stems** | **Command palette (Ctrl+K)** |
| <img src="docs/images/export-dialog.png" alt="Export dialog with WAV or MP3, WAV bit depth, loudness target, range, one mix or one file per track, and the file name" width="420"> | <img src="docs/images/command-palette.png" alt="Command palette searching for take: take-lane and generation commands, unavailable ones greyed out with the reason" width="420"> |
| **MIDI clip: piano roll** | **Track effects: EQ and reverb send** |
| <img src="docs/images/piano-roll.png" alt="Edit notes dialog: a piano roll of a chord clip's MIDI on a 1/16 grid at 128 BPM, with the instrument picker and Download .mid" width="420"> | <img src="docs/images/track-effects.png" alt="Track effects dialog for the Pluck track: low shelf, mid peak and frequency, high shelf and reverb send sliders" width="420"> |

---

## 🖥️ Requirements

| | Minimum | Notes |
|---|---|---|
| **OS** | Windows 10/11, Linux, macOS | Developed and tested on Windows 11 + NVIDIA. macOS (Apple Silicon) and Linux are supported by upstream; the Composer is not regularly tested there |
| **GPU** | NVIDIA with 8 GB VRAM (driver 570+) | Foundation-1.2 needs about 7 GB. CPU and Apple MPS work, but slowly. ACE Music Flash needs about 9 GB in low-VRAM mode (both fit on a 24 GB GPU); ACE-Step adds roughly 5–10 GB (idle models can be kept in system RAM) |
| **Disk** | ~15 GB | Python environment ~6 GB, a few GB per model. ACE Music adds ~15 GB (environment and models), SheetSage2 ~2.6 GB, ACE-Step ~15 GB |
| **Software** | Node.js 22.12+, Git | Python 3.11 is installed for you by [uv](https://docs.astral.sh/uv/). FFmpeg is needed only for MP3 export |

---

## 🚀 Get started in 3 steps

### 1. Clone the repo

```bash
git clone https://github.com/miikkij/Musica1.git
cd Musica1
```

### 2. Run the setup script

| Platform | Command |
|----------|---------|
| **Windows** | Double-click `setup.bat` |
| **macOS / Linux** | `./setup.sh` |

The script checks your system and installs everything: Python 3.11 (through [uv](https://docs.astral.sh/uv/), the only thing you need beforehand; without it the script says how to get it), the Python packages (with CUDA PyTorch on NVIDIA machines), and the Composer frontend. If something is missing, it tells you exactly what to install and where to get it.

### 3. Start Musica1

**Windows:** double-click `start.bat`. It starts both apps, rebuilds the frontend when its sources changed, and waits until both are up.

**macOS / Linux:**
```bash
uv run python run_gradio.py              # terminal 1: audio generator (port 7860)
uv run python -m composer.server.app     # terminal 2: Composer (port 8000)
```

Then open:
- **http://localhost:8000**: the Composer (start here)
- **http://localhost:7860**: the Gradio generator with the upstream tools (keybeds, batch generation, model downloader)

> **First run?** The Gradio app opens a model downloader. Download **RoyalCities/Foundation-1** and restart it. Then try a prompt like *"Rhodes Piano, Warm, Rich, Chord Progression, Medium Reverb"*.

---

## 🎛️ Using the Composer

1. **Generate** clips in the Composer's Generate panel, or in the Gradio app and press *Send to Composer*.
2. **Drag** clips from the library onto the timeline. Drop below the last track to create a new one.
3. **Arrange.** Move clips (also between tracks), drag a clip's right edge to loop it, mix with the track header's volume, pan knob, **M**ute and **S**olo, open a track's automation lane with **Auto**. Right-click the ruler to add section markers (Intro, Verse, Chorus ...).
4. **Play** with Space. Draw a loop region in Select mode (`3`) and toggle looping with `L`. `M` toggles the metronome.
5. **Right-click** a clip for split, duplicate, mute, Loop ▸, AI ▸, Tempo & Key ▸, Show MIDI and delete. **Ctrl+K** opens the command palette with every command.
6. **Undo** anything with Ctrl+Z.
7. **Export** the mix (WAV or MP3, loudness target, whole song / loop / a section) and **Save/Load** projects. The dot next to the project name means unsaved changes; work is also auto-saved in the browser.

### Features

**Timeline and editing**
- **Canvas timeline**: multi-clip tracks, waveforms (server-side peaks, cached), bar/beat grid, minimap, vertical and horizontal scrolling, zoom, zoom to fit (`F`), follow playhead
- **Musical ruler**: bars and beats (1, 1.2, 1.3 ... when zoomed in) following the tempo and time signature, or minutes and seconds
- **Section markers**: add from the ruler's right-click menu, drag (snapped), rename, recolour; select a section's clips, loop it, or duplicate it (everything after it moves right, one undo step). Saved in the project
- **Empty-project guide**: three first steps on the timeline until the first clip lands
- **Three modes**: Cursor (seek), Move (drag clips), Select (draw the loop region), keys `1` / `2` / `3`
- **Clip looping**: drag the right edge, or Loop x2 / x4 / Loop to Fill from the clip menu
- **Snap grid**: Bar, 1/2, 1/4, 1/8, 1/16 or Off (toolbar); hold Alt while dragging to place freely
- **Trim, split, fades**: drag a clip's left edge to trim its start (also on loops), `S` or Split Here to cut it, drag the top corners for equal-power fades. Every clip edge gets a 5 ms de-click ramp; export renders exactly the same fades
- **Multi-clip editing**: Shift/Ctrl-click or rubber-band (Move mode) to select several clips, then move them as a group, duplicate, delete, or copy/cut/paste them at the playhead
- **Undo/redo**: every document edit, up to 200 steps
- **Track EQ and reverb** (track menu ▸ Track Effects): a 3-band EQ (low shelf, sweepable mid, high shelf) and a send to one shared reverb, live while playing and rendered the same way in exports
- **Recording**: ● Rec (Alt+R) records your microphone while the project plays, latency-compensated, onto the selected track or into a take lane; hum an idea and use it for style transfer (Generate panel ▸ use selected clip)
- **MIDI tracks**: play a clip's MIDI (RC Gradio loops, ACE Music scores) with an instrument on its own track (clip menu ▸ MIDI), edit the notes in a piano roll, change the instrument, download the .mid; renders the same in export
- **Song sections with their own prompts**: give a marker a prompt (marker menu ▸ Section Prompt), then Generate Section Takes, or generate every section with a prompt in one go from the palette
- **Generate into the loop region** (timeline menu): N variations from the Generate panel's generator and prompt, sized for the region, land as take lanes with the first one on the track
- **Take lanes and comping**: stack takes under a track (clip menu ▸ Move to a Take Lane, or Generate into Loop Region), then pick the best take for each part: draw a loop region and double-click a take (or its menu ▸ Use This Take for the Loop Region); the piece goes onto the track with crossfades, one undo step
- **Reference track A/B**: mark an imported song as a reference (track menu); it never goes into the mix or exports, and **A/B** (`R`) switches between your mix and the reference, level-matched to your mix's loudness
- **Bounce**: render a track (as heard), the selected clips or the loop region into one new clip under `Bounced/` on a new track, the originals muted (track and clips); one undo step
- **Clip gain and Match Loudness** (clip menu ▸ Gain): set a clip's level in dB, or bring the selected clips to the loudness of the one you right-clicked (from each file's measured LUFS); AI takes from different generators sit together without riding track faders
- **Per-clip mute**: muted clips (and their waveforms) are dimmed and skipped in playback and export
- **Crossfades**: overlap two clips on the same track and they crossfade (equal-power, drawn in blue), in playback and export; a split is seamless
- **Volume automation**: per-track lanes with draggable points
- **Missing audio**: clips whose file is gone stay as red placeholders and are saved unchanged

**Mixer and transport**
- **Live mixer**: track volume (dB readout), pan knob, mute (amber) / solo (green) and master, applied while playing; track colours and resizable track heights
- **Level meters**: post-fader peak meter per track; master peak with hold, a clip light and an approximate short-term loudness readout (≈ LUFS)
- **Position readout**: bar.beat.tick and mm:ss.mmm of the playhead in the transport bar
- **Loop region**: draw it in Select mode, drag its edges on the ruler, `L` toggles looping
- **Metronome**: accented downbeat, optional one-bar count-in, any time signature
- **Auto-stop** at the end of the arrangement

**Generation**
- **Generate panel**: pick the generator and mode (Loop, One-shot, Variations ×N, Full song). The form follows the generator's parameters. Progress shows the queue position, with Cancel and a list of recent generations
- **Variations** land as a group in the library; **Audition** plays the takes one after another
- **Match tempo**: Foundation-1 only generates at 100/110/120/128/130/140/150 BPM. For other project tempos the panel offers to generate at the nearest one and stretch the result to yours
- **Timeline AI actions** (ACE-Step): Regenerate Region, Extend Clip, Add Part Over Region, Extract Instrument; Full Song Draft (ACE-Step or ACE Music). Each is a single undo step
- **ACE Music V1 Flash** (optional): full songs and variations at the project tempo and key, Rewrite From Playhead, Edit Part of Song (rewrite, insert or cut out one part), Cover in Another Style (of any clip with SheetSage2), the song's score as MIDI, and listening while it writes; Start/Stop it from the Generate panel
- **Sampler options, prompt guide, random prompt, tag autocomplete** (the autocomplete works with screen readers; Enter accepts a suggestion)

**Audio tools**
- **Analysis**: BPM (beat_this, librosa fallback), key and loudness per clip, shown as badges that turn amber when they clash with the project tempo or key. The project key is optional
- **Match Project Tempo / Transpose**: Signalsmith Stretch, always re-rendered from the original file
- **Split to Stems**: Demucs (vocals, 4 or 6 stems) onto new aligned tracks, with the source track muted
- **Export**: one dialog for WAV (16-bit, 24-bit or 32-bit float) or MP3, an optional loudness target with a true-peak limiter at −1 dBTP, the range (whole song, loop region or a marker section) and the file name; shows the measured LUFS and true peak. "One file per track" exports stems that add up to the mix
- **MIDI viewer**: Show MIDI... draws the piano roll of a clip's basic-pitch MIDI on its bar grid, with Download .mid

**Library**
- **Search and filters**: name, folder, ★ Favorites, Fits tempo, Fits key; preview with one click
- **Your own audio**: drop WAV/FLAC/OGG/AIFF/MP3 files on the timeline or use "Import audio files..." (stored under `Imported/`)
- **Culling takes**: star (☆ or `F`) and delete (✕ or `Delete`) into a recoverable trash with Undo; "Empty the trash..." and "Clean up unused stretched clips and stems..." in the command palette
- **Insert without dragging**: double-click or `Shift+Enter` on a row puts the clip at the playhead; the list is one Tab stop with arrow keys inside

**Project**
- **Save/Load** as JSON (format v2; older files are migrated), with dates in the list, Delete a saved project..., browser autosave, New Project
- **Project name and save state** in the header: click the name to rename, a dot while there are unsaved changes, "Saved 12:04" after a save; New/Load warn only when something would be lost
- **Command palette** (`Ctrl+K`): search and run every command, with its shortcut
- **Keyboard-only timeline**: Tab to the timeline, then arrows select clips, Alt+arrows move them (snap grid or track), Shift/Ctrl+Shift+arrows trim, I/O set fades; a screen reader hears the selected clip
- **Keyboard and screen readers**: the context menu, palette and dialogs work from the keyboard, dialogs keep focus inside, text is at least 11 px, reduced motion is respected

### Keyboard shortcuts

| Key | Action |
|-----|--------|
| Space | Play / Stop |
| Home | Seek to the start |
| 1 / 2 / 3 | Cursor / Move / Select mode |
| Ctrl+Z | Undo |
| Ctrl+Shift+Z / Ctrl+Y | Redo |
| Click / Shift+click / Ctrl+click | Select a clip / add or remove it from the selection |
| Drag on empty timeline (Move mode) | Rubber-band select clips |
| Ctrl+A / Escape | Select all clips / clear the selection (Escape also closes menus and dialogs) |
| Delete / Backspace | Delete the selected automation point, else the selected clips |
| D | Duplicate the selected clips (placed right after them) |
| S | Split the selected clips at the playhead |
| Ctrl+C / Ctrl+X / Ctrl+V | Copy / cut / paste clips at the playhead (same tracks, or the track whose header you clicked) |
| Alt + drag | Move, trim or loop without snapping |
| L | Loop on/off |
| M | Metronome on/off |
| + / = and - | Zoom in / out |
| F | Zoom to fit the whole arrangement |
| Ctrl+S | Save project (asks for a name only while the project is Untitled) |
| Ctrl+K | Command palette |
| Ctrl+B | Show / hide the sidebar |
| H | Help dialog |
| Right-click the ruler / a marker | Add a marker / marker and section actions; drag a marker to move it, double-click to rename |
| Arrow keys, Enter, Esc in menus | Navigate the context menu and its submenus |
| Wheel / Shift+wheel / Ctrl+wheel | Scroll tracks / scroll the timeline / zoom |

---

## 🤖 Generators

The Composer talks to generation backends over HTTP and lists only what is reachable. An unavailable backend is shown disabled, and its tooltip says why. Extra generators run as **separate services in their own folders and virtual environments**, never inside Musica1's `.venv`.

| Generator | What it adds | Needs |
|---|---|---|
| **RC Gradio** (built in) | Loop, One-shot, Variations ×N, MIDI, style transfer from a timeline clip | `run_gradio.py` running (port 7860) |
| **[ACE Music](https://acemusic.ai) V1 Flash** (code Apache-2.0, weights: community licence) | Full songs and song variations with lyrics, at the project tempo, key and metre; the timeline's Full Song Draft, Rewrite From Playhead, Edit Part of Song and Cover in Another Style (any clip with the optional, non-commercial SheetSage2); the song's score as MIDI | Separate install (acemusic 0.4.1), ~10 GB of models, a GPU with 10 GB or more |
| **ACE-Step 1.5** (MIT) | Full songs with lyrics; timeline actions Regenerate Region, Extend, Add Part, Extract Instrument | Separate install, ~15 GB of models, NVIDIA GPU (CUDA 12.8 driver) |
| Stable Audio 3 | Not wired in yet; see [the feasibility notes](docs/superpowers/specs/2026-10-09-sa3-feasibility.md) | Gated Hugging Face weights |

### RC Gradio (Foundation-1.2)

![The Gradio generation app with Foundation-1.2 loaded](docs/images/gradio.png)

The Gradio app is RoyalCities' generator with all of its tools: model-specific prompt builders, BPM/bar and key conditioning, One Shot mode, keybed instruments exported to **DecentSampler** or **SFZ** (up to three layers), batch generation, and automatic MIDI conversion of every sample. Musica1 adds the **Send to Composer** button.

**Models.** The *Foundation-1.2 Samples* and *Keybeds* checkpoints live in the `RoyalCities/Foundation-1` repo and are picked up from `models/` automatically. Each model goes in its own subfolder next to its config file. Switch models with the dropdown and **Load Model**. New WAVs are saved under `generations/` (`Loops/`, `One_Shots/`, `Batch_Generation/`), and the Composer's library lists them all.

<details>
<summary><b>Upstream feature tour (GIFs)</b></summary>

- **Dynamic model loading**: swap the base model and community finetunes at runtime.

  <img src="https://i.imgur.com/kB8CQ3J.gif" alt="Model loader" width="50%">

- **Random prompt**: one click, driven by the loaded model's metadata.

  <img src="https://i.imgur.com/fNEE8cR.gif" alt="Random prompt button" width="95%">

- **BPM and bar selector** tied to the model's timing conditioning, lockable for random prompts.

  <img src="https://i.imgur.com/hcedPl5.png" alt="BPM and bar settings" width="50%">

- **Key signature locking.**

  <img src="https://i.imgur.com/7IXXDSZ.jpeg" alt="Key signature" width="50%">

- **Automatic sample-to-MIDI conversion.**

  <img src="https://i.imgur.com/R9ipGiq.gif" alt="MIDI converter" width="50%">

- **Automatic trimming** to the exact length for easy import into other DAWs.

  <img src="https://i.imgur.com/ApH5SOM.gif" alt="Sample trimming" width="75%">

- **Hugging Face model downloader** on first run. Edit `hffs[0].options` in `config.json` to change the preset list.

  <img src="hffs.gif" alt="Model downloader" width="75%">

</details>

### ACE Music V1 Flash (optional)

Songs by [ACE Music](https://acemusic.ai). A whole song with lyrics from a prompt: the model plans the tempo, key and form, writes a score, then the audio. Once the service is warm, a song of up to about 30 seconds takes about 15 s on an RTX 4090. Musica1 sends the project's tempo, key and time signature with every request.

```powershell
# installs the acemusic command into %USERPROFILE%\.local\bin (checksum-verified); outside Musica1
irm https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/latest/download/install.ps1 | iex
acemusic setup                 # its own Python environment (~4.5 GB)
acemusic download              # the models (~10 GB)
$env:ACEMUSIC_LOW_VRAM = "1"   # ~9 GB of VRAM instead of ~15 GB, as fast; leaves room for the Gradio model
acemusic service start         # loads the models (1-4 min)
```

- **ACE Music without Gradio.** Double-click `start_ace_music_only.bat` (same as `start.bat --ace-music`): the Composer and ACE Music start, the Gradio app and its Foundation model don't, so the whole GPU is ACE Music's. The Generate panel then opens on ACE Music Flash; loops and one-shots come back when you start Gradio. `start.bat --no-gradio` (or `"gradio_autostart": false`) starts the Composer alone.
- **Start / Stop in the Composer.** With ACE Music Flash selected, the Generate panel shows its state with **Start** (launches `acemusic service start` in low-VRAM mode; the models load in about 1.5 min) or **Stop** (shuts the service down, which frees its ~9 GB of GPU memory in a few seconds). `start_ace_music.bat` does the same from the command line, and `"ace_music_autostart": true` makes `start.bat` run it. The shipped `config.json` looks for `..\ACE-Music\bin\acemusic.exe` (a folder next to Musica1) first, then PATH and `%USERPROFILE%\.local\bin`; set `ace_music_cmd` for another place.
- Pick **ACE Music Flash** in the Generate panel: **Full song**, or **Variations** for 2–8 takes with consecutive seeds. **Full Song Draft** on the timeline uses it too. *Score first* (under More) writes an ABC score before the audio.
- **Prompts that give full songs.** With ACE Music selected, **?** in the Generate panel opens a guide with 20 example prompts (instrumentals, songs, two in Finnish): **Use** fills the form, and an empty project takes the example's tempo, key and metre. The full guide with measurements and sources is [docs/ace-music-prompting.md](docs/ace-music-prompting.md); `uv run python tools/songs.py make lofi-beat jazz-trio --takes 2` makes a batch of MP3s from the terminal (needs ffmpeg).
- **Listen** next to Cancel plays the song while ACE Music is still writing it (the audio starts once the score is done: for a 90 s song after about 20 s instead of 40 s).
- Songs go to `generations/ACE-Music/Songs/` (48 kHz, 24-bit, −16 LUFS), with the score the model wrote as `.abc` and `.mid` (melody per voice plus a chord track, cut to the song's length): **Show MIDI** in the clip menu opens it. Their library badges show the tempo and key the model planned (tooltip "from the generator"), because beat tracking misreads whole songs.
- Musica1 finds the service on port 23765 or the next ones up to 23784; set `ace_music_url` in `config.json` for another address.
- **Next to the Gradio model on one 24 GB GPU** (RTX 4090, measured 2026-12-13, with ~6.7 GB already used by desktop apps): both fit in low-VRAM mode (19.1 GB idle, 21.9 GB at the peak of a song), but each runs slower while the other is loaded: an 8-bar Foundation loop 17 s instead of 10–13 s, a 30 s Flash song about 29 s instead of 15 s. Without low-VRAM mode Flash needs ~15 GB and doesn't fit next to Gradio. Stop ACE Music when you work with loops for a while.
- The Composer shows the **ACE Music** link in the Generate panel while the generator is available, as the model licence requires.
- **Updating ACE Music.** Run the install line again (it replaces `acemusic` with the latest release), then `acemusic setup` (a new release can bring a new Python environment; the models stay). Musica1 is checked against acemusic 0.4.1 (its requests are the ones 0.1.2 documents too).

#### Covers of any clip (SheetSage2, optional, non-commercial)

**Cover in Another Style** follows a score. Flash songs have their own; any other clip (a Foundation loop, an imported recording, a stem) can be covered once ACE Music has [SheetSage2](https://huggingface.co/m-a-p/SheetSage2), which transcribes the clip's melody and chords first (ACE Music 0.1.2 or newer). Its weights are **CC BY-NC 4.0: non-commercial use only**, so covers made through it are for non-commercial use too. Set it up once, outside Musica1 (about 2.6 GB, a CUDA GPU recommended):

```powershell
mkdir ..\ACE-Music\sheetsage2; cd ..\ACE-Music\sheetsage2
uvx --from "huggingface_hub[cli]" hf download m-a-p/SheetSage2 --local-dir SheetSage2
uvx --from "huggingface_hub[cli]" hf download m-a-p/MERT-v2-FullSong --local-dir MERT-v2-FullSong
uv venv --python 3.11 .venv
uv pip install --python .venv\Scripts\python.exe torch==2.8.0 torchaudio==2.8.0 --index-url https://download.pytorch.org/whl/cu128
uv pip install --python .venv\Scripts\python.exe -r SheetSage2\requirements.txt --extra-index-url https://download.pytorch.org/whl/cu128 --index-strategy unsafe-best-match
acemusic sheetsage2 "$PWD"     # registers the folder with ACE Music; acemusic sheetsage2 (no folder) shows the state
```

Then **Cover in Another Style** is enabled for every clip (its tooltip says SheetSage2 writes the score first). The cover is made from the clip's whole file (up to 10 minutes) and lasts as long as it (at least 10 s). Measured on an RTX 4090: an 8 s loop transcribed in 9 s, the whole cover in 14 s. The transcription is cached per file version (`.musica1_cache/scores/`), so the next cover of the same clip skips it; the file is uploaded to ACE Music only for the transcription and deleted from its library right after.

**Licence (summary; the [full text](https://github.com/ACE-Music/ACE-Music-V1-Flash) is binding).** The code is Apache-2.0. The weights are under the *ACE Music v1 Flash Community License*: commercial use is free up to USD 500,000 annual revenue (above that, a separate licence); offering the model to others as a service mainly for generating music (a site, app or API) needs a separate licence whatever your revenue; outputs must not be used to train other AI models; the acceptable-use policy forbids, among other things, imitating a real singer's voice without consent. ACE Music claims no rights in outputs; you are responsible for them and how you use them. Musica1 does not ship the weights; you download them under that licence. The optional SheetSage2 transcriber that ACE Music uses for covers of any clip is CC BY-NC 4.0 (non-commercial).

### ACE-Step 1.5 (optional)

```powershell
# outside the Musica1 folder (it needs Python 3.11 and its own torch)
git clone https://github.com/ACE-Step/ACE-Step-1.5 ..\ACE-Step-1.5
cd ..\ACE-Step-1.5
uv sync
uv run acestep-download --model acestep-v15-base   # turbo + base models, ~15 GB
cd ..\Musica1
start_ace_step.bat                                  # or set "ace_step_autostart": true for start.bat
```

- The script loads the turbo model plus the base model, which **Add Part** and **Extract** need. Set `ACE_STEP_NO_BASE=1` to save about 5 GB of VRAM; those two actions are then unavailable.
- Idle models are kept in system RAM (`ACESTEP_OFFLOAD_TO_CPU=true`) so they fit next to the Gradio model on a 24 GB GPU.
- Generated files go to `generations/ACE/`.

**Timeline actions.** Draw a region in Select mode (`3`), then right-click:
- **Regenerate Region**: a new take of that part of a clip, on a new track. Only the original clip is muted, for A/B; nothing is deleted.
- **Extend Clip**: continues a clip by 2, 4, 8 or 16 bars.
- **Rewrite From Playhead** (ACE Music Flash songs): keeps the song up to the playhead and writes the rest again, as a new take on its own track (the original is muted for A/B).
- **Edit Part of Song...** (ACE Music Flash songs, ACE Music 0.4.1 or later): draw a region over the part first (Select mode, `3`), or put the playhead where new music should go. Then write the part again, cut it out, or insert music. A rewritten part can have new lyrics, another style and another length. To change a line, start the region where the line starts and change only that line in the lyrics. Everything else stays as it was, except up to 0.6 s next to each join. The edited song goes on its own track and the original is muted. It has no score (MIDI) when its length, lyrics or style changed.
- **Cover in Another Style** (ACE Music Flash songs; any clip with SheetSage2, see above): the same melody, chords and lyrics as a new song in the style you describe, on its own track.
- **Add Part Over Region**: a bass, drums or other part generated against the mix of the region.
- **Extract Instrument**: isolates one instrument from a clip.
- **Full Song Draft**: a whole song from a prompt and optional lyrics, at the project tempo and key.

---

## ⚙️ Configuration

`config.json` in the repo root. All keys are optional except the two directories:

| Key | Default | Purpose |
|---|---|---|
| `models_directory` | `models` | Where models are stored and downloaded |
| `generations_directory` | `generations` | Where WAV and MIDI output goes (shared by both apps) |
| `projects_directory` | `projects` | Saved Composer projects |
| `hffs` | preset list | Models offered by the Gradio downloader |
| `gradio_url` / `gradio_auth` | `http://127.0.0.1:7860` / none | How the Composer reaches the Gradio app; auth as `["user", "pass"]` |
| `trash_keep_days` | `0` | Remove trash entries older than this many days at startup (0: keep them until "Empty the trash..." in the command palette) |
| `ace_music_url` | `http://127.0.0.1:23765` (then 23766–23784) | ACE Music V1 Flash service |
| `gradio_autostart` | `true` | `false`: `start.bat` starts the Composer without the Gradio app (also `start.bat --no-gradio`) |
| `ace_music_cmd` / `ace_music_models` / `ace_music_out` | `../ACE-Music/bin/acemusic.exe`, then PATH, then `%USERPROFILE%\.local\bin` / acemusic's own / acemusic's own | Starting ACE Music from the Composer or `start_ace_music.bat` |
| `ace_music_low_vram` / `ace_music_autostart` | `true` / `false` | ~9 GB instead of ~15 GB of VRAM (same speed); start it with `start.bat` |
| `ace_step_url` / `ace_step_dir` / `ace_step_autostart` | `http://127.0.0.1:8011` / `../ACE-Step-1.5` / `false` | ACE-Step service |
| `ace_step_base_model` / `ace_step_api_key` | `acestep-v15-base` / none | ACE-Step base model slot and optional API key |
| `audio_ml_device` | `auto` | `auto`, `cuda` or `cpu` for stem separation (beat tracking runs on the CPU) |
| `auto_analyze` | `true` | Analyse new clips in the background for the BPM/key badges |
| `cache_directory` | `.musica1_cache` | Analysis and waveform-peak caches |
| `separator_models_directory` | `models/separator` | Demucs model cache |
| `audio_separator_cmd` | none | Optional external audio-separator CLI for the BS-RoFormer vocals preset |

Most keys can also be set with `MUSICA1_*` environment variables, for example `MUSICA1_GENERATIONS_DIR` or `MUSICA1_GRADIO_URL`.

---

## 🔧 Manual installation

Musica1 runs on **Python 3.11**. Dependencies are declared in `pyproject.toml` and pinned in `uv.lock`:

```bash
uv venv --python 3.11 .venv   # uv downloads Python 3.11 if needed
uv sync                       # installs exactly what uv.lock pins
cd composer && npm ci && npm run build
```

On Windows and Linux the lock uses the **CUDA 12.8** builds of `torch 2.8`, `torchaudio` and `torchvision` from the PyTorch index (RTX 50-series cards need CUDA 12.8; the NVIDIA driver must be 570 or newer). macOS (Apple Silicon) gets the regular PyPI builds (MPS/CPU).

**Optional extra:** `uv sync --extra audio-ml` adds stem separation (Demucs), neural beat tracking (beat_this) and high-quality stretch (Signalsmith). Without it, BPM/key analysis and stretching fall back to librosa, and only stem separation is unavailable.

<details>
<summary><b>Optional: INT4 / low-VRAM mode (TorchAO)</b></summary>

The Gradio app supports optional INT4 weight-only inference via TorchAO. It reduces VRAM further, but can be **very slow on Windows** because Triton fast kernels are usually unavailable.

```bash
uv pip install torchao==0.12.0   # Windows (pinned)
uv pip install torchao           # Linux (may need tweaking for your CUDA/PyTorch/driver)
```

If TorchAO isn't installed or compatible, the INT4 toggle stays hidden. A plain `uv sync` removes packages that aren't in `uv.lock`, so use `uv sync --inexact` afterwards to keep it.

</details>

<details>
<summary><b>Gradio command-line options</b></summary>

```bash
uv run python run_gradio.py                                   # first run opens the model downloader
uv run python run_gradio.py --model-config models/<model>/model_config.json --ckpt-path models/<model>/model.safetensors
uv run python run_gradio.py --username me --password secret   # password-protect the UI
```

Set `gradio_auth` in `config.json` when you password-protect the UI so the Composer can still reach it.

</details>

---

## 🩺 Troubleshooting

| Symptom | Fix |
|---|---|
| A generator is greyed out in the Composer | Hover it: the tooltip says why. Usually the Gradio app (port 7860) or ACE-Step (port 8011) isn't running |
| "95 BPM isn't supported by …" when generating | Foundation-1 only knows 100–150 BPM steps. Use the panel's *generate at nearest BPM and match tempo* option |
| MP3 export fails | Install FFmpeg and make sure `ffmpeg` is on your PATH, or export WAV |
| Split to Stems returns "not installed" | Run `uv sync --extra audio-ml` |
| Generation is very slow | Check that the CUDA build of PyTorch is installed: `uv run python -c "import torch; print(torch.cuda.is_available())"` |
| `npm ci` fails with EPERM on Windows | A Vite dev server is running from `composer/` and locks a file. Stop it first |
| The Composer shows old UI after an update | The page warns when it is from another version than the server. Run `start.bat` (it rebuilds when sources changed) or `cd composer && npm run build`, then reload with Ctrl+F5 |
| Something went wrong and you want to report it | Help (`H`) > **Copy diagnostics** copies versions, paths, generator states, recent errors and the end of the log (`.musica1_cache/logs/composer.log`) |
| ACE Music and Gradio slow each other down | Both fit on a 24 GB GPU in low-VRAM mode, but each runs slower while the other is loaded: press **Stop** next to ACE Music Flash in the Generate panel to free its memory |
| Out of VRAM with ACE-Step and Gradio together | Keep `ACESTEP_OFFLOAD_TO_CPU=true`, set `ACE_STEP_NO_BASE=1`, or close other GPU apps |

Known limitations are listed in [docs/known-limitations.md](docs/known-limitations.md).

---

## 🧑‍💻 Development

```bash
uv run python run_gradio.py                 # terminal 1: Gradio (7860)
uv run python -m composer.server.app        # terminal 2: Composer backend (8000)
cd composer && npx vite                     # terminal 3: dev server with hot reload, proxies /api to 8000
```

**Tests**

```bash
uv run pytest composer/tests                # backend (slow real-model tests: --run-slow)
cd composer && npm test                     # Vitest unit tests
cd composer && npm run e2e                  # Playwright end-to-end (mocked API, no GPU needed)
cd composer && npm run e2e:integration      # the built page against the real backend
cd composer && npm run gate                 # everything CI runs, in order
```

**README screenshots.** With the backend and `npx vite` running (start ACE Music too, to show it in the Generate panel), `cd composer && node scripts/screenshots.mjs` builds a demo project from the default Foundation loops in a throwaway browser profile and writes `docs/images/*.png` (your own autosave and projects are never touched).

**Architecture**

```
Browser
├── Gradio UI (port 7860) ── "Send to Composer" ──┐
└── Composer (port 8000)                           │
    ├── Canvas timeline + Web Audio player         │
    └── FastAPI backend ◄──────────────────────────┘
        ├── /api/events          server-sent events: clips, job progress
        ├── /api/jobs            background jobs: list, status, cancel
        ├── /api/generators      available generators and capabilities
        ├── /api/generate        start a generation job (Gradio, ACE Music or ACE-Step)
        ├── /api/clips           list/serve WAVs, Send to Composer notify
        ├── /api/clips/…/peaks   waveform peaks
        ├── /api/analyze         BPM, beats, key, loudness
        ├── /api/stretch         time-stretch / transpose
        ├── /api/stems           stem separation job
        ├── /api/project         save/load/list/delete projects
        ├── /api/export          mix to WAV/MP3, loudness target, per-track stems
        ├── /api/bounce          render a range into a new clip; /api/loudness measures one
        ├── /api/midi            render MIDI clip notes with the built-in instruments
        ├── /api/effects         the shared reverb's impulse response
        ├── /api/cleanup         trash and unused derived files
        ├── /api/health          status and version
        └── /api/diagnostics     versions, paths, generators, log tail (Help > Copy diagnostics)
```

[CLAUDE.md](CLAUDE.md) is the technical guide (layout, rules, commands); it points to [composer/src/CLAUDE.md](composer/src/CLAUDE.md) (frontend), [composer/server/CLAUDE.md](composer/server/CLAUDE.md) (backend), [docs/contracts.md](docs/contracts.md) (what both sides share) and [docs/dependencies.md](docs/dependencies.md). Design specs and implementation plans live in [docs/superpowers](docs/superpowers). The history is in [CHANGELOG.md](CHANGELOG.md).

**Syncing with upstream.** This repo tracks [RoyalCities/RC-stable-audio-tools](https://github.com/RoyalCities/RC-stable-audio-tools) as `upstream`: `git pull upstream main`. For training and other Stable Audio Tools commands, see the [Stable Audio Tools documentation](https://github.com/Stability-AI/stable-audio-tools); their packages are an extra here: `uv sync --extra train` (generation and the Composer don't need them).

---

## 📜 License and credits

- **Code:** MIT ([LICENSE](LICENSE)), inherited from Stability AI's Stable Audio Tools. Third-party licenses are in [LICENSES/](LICENSES).
- **Models** have their own licenses. Foundation-1 and Stable Audio Open use the [Stability AI Community License](https://huggingface.co/RoyalCities/Foundation-1) (free commercial use under USD 1M annual revenue). ACE-Step 1.5 and Demucs are MIT. ACE Music V1 Flash weights use the ACE Music v1 Flash Community License (see [ACE Music V1 Flash](#ace-music-v1-flash-optional)).
- **Thanks to** [RoyalCities](https://github.com/RoyalCities) for RC Stable Audio Tools and the Foundation models, [Stability AI](https://github.com/Stability-AI/stable-audio-tools) for Stable Audio Tools, [@cocktailpeanut](https://github.com/cocktailpeanut) for macOS support upstream, and the [ACE Music](https://acemusic.ai), [ACE-Step](https://github.com/ACE-Step/ACE-Step-1.5), [beat_this](https://github.com/CPJKU/beat_this), [Demucs](https://github.com/adefossez/demucs) and [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch) projects.
