"""Shared backend configuration.

Resolution order for each setting: environment variable, then config.json,
then a built-in default. Relative paths resolve against the repo root.
"""
import json
import logging
import os
from pathlib import Path

log = logging.getLogger(__name__)

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
CONFIG_PATH = ROOT_DIR / "config.json"

DEFAULT_GRADIO_URL = "http://127.0.0.1:7860"


class ConfigError(RuntimeError):
    """config.json can't be used; the message says where and why."""


def load_config(path: Path = CONFIG_PATH) -> dict:
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except FileNotFoundError:
        return {}
    except json.JSONDecodeError as e:
        raise ConfigError(f"{path} is not valid JSON (line {e.lineno}, column {e.colno}): {e.msg}") from None
    except UnicodeDecodeError as e:
        raise ConfigError(f"{path} is not UTF-8 text: {e}") from None
    if not isinstance(data, dict):
        raise ConfigError(f"{path} must contain a JSON object ({{...}}), not {type(data).__name__}")
    return data


def _choice(value: str, allowed: tuple[str, ...], name: str) -> str:
    """A setting with fixed values: an unknown one falls back to the first, with a warning."""
    if value in allowed:
        return value
    log.warning("%s=%r is not one of %s; using %r", name, value, "/".join(allowed), allowed[0])
    return allowed[0]


def _resolve_dir(value: str) -> Path:
    path = Path(value)
    return path if path.is_absolute() else ROOT_DIR / path


def _parse_auth(value) -> tuple[str, str] | None:
    """Accept ["user", "pass"] from config.json or "user:pass" from env."""
    if not value:
        return None
    if isinstance(value, str):
        user, sep, password = value.partition(":")
        return (user, password) if sep else None
    if isinstance(value, (list, tuple)) and len(value) == 2:
        return (str(value[0]), str(value[1]))
    return None


config = load_config()

GENERATIONS_DIR = _resolve_dir(
    os.environ.get("MUSICA1_GENERATIONS_DIR") or config.get("generations_directory", "generations")
)
PROJECTS_DIR = _resolve_dir(
    os.environ.get("MUSICA1_PROJECTS_DIR") or config.get("projects_directory", "projects")
)
GRADIO_URL = os.environ.get("MUSICA1_GRADIO_URL") or config.get("gradio_url") or DEFAULT_GRADIO_URL
GRADIO_AUTH = _parse_auth(os.environ.get("MUSICA1_GRADIO_AUTH") or config.get("gradio_auth"))

# Optional external generators (Session 4). They run as separate services in
# their own folders/venvs; Musica1 only talks HTTP to them. Stable Audio 3 is not
# wired in yet: see docs/superpowers/specs/2026-10-09-sa3-feasibility.md.
DEFAULT_ACE_STEP_URL = "http://127.0.0.1:8011"
ACE_STEP_URL = os.environ.get("MUSICA1_ACE_STEP_URL") or config.get("ace_step_url") or DEFAULT_ACE_STEP_URL
ACE_STEP_API_KEY = os.environ.get("MUSICA1_ACE_STEP_API_KEY") or config.get("ace_step_api_key") or None
ACE_STEP_BASE_MODEL = config.get("ace_step_base_model") or "acestep-v15-base"
# ACE Music V1 Flash (github.com/ACE-Music/ACE-Music-V1-Flash): its own install and service.
# Without an explicit URL the generator looks on 23765 and the next ports up to 23784,
# where the service moves when another program holds its port.
DEFAULT_ACE_MUSIC_URL = "http://127.0.0.1:23765"
ACE_MUSIC_URL_SET = bool(os.environ.get("MUSICA1_ACE_MUSIC_URL") or config.get("ace_music_url"))
ACE_MUSIC_URL = os.environ.get("MUSICA1_ACE_MUSIC_URL") or config.get("ace_music_url") or DEFAULT_ACE_MUSIC_URL
# Starting it from the Composer (and start_ace_music.bat): the `acemusic` command (empty =
# PATH, then %USERPROFILE%\.local\bin where its installer puts it), optional model and song
# folders, and low-VRAM mode (~9 GB instead of ~15 GB, as fast; on by default so it fits
# next to the Gradio model).
ACE_MUSIC_CMD = os.environ.get("MUSICA1_ACE_MUSIC_CMD") or config.get("ace_music_cmd") or ""
ACE_MUSIC_MODELS = str(_resolve_dir(config["ace_music_models"])) if config.get("ace_music_models") else ""
ACE_MUSIC_OUT = str(_resolve_dir(config["ace_music_out"])) if config.get("ace_music_out") else ""
ACE_MUSIC_LOW_VRAM = str(os.environ.get("MUSICA1_ACE_MUSIC_LOW_VRAM", config.get("ace_music_low_vram", "1"))).lower() \
    not in ("0", "false", "no", "off")

PROJECTS_DIR.mkdir(parents=True, exist_ok=True)

# ── Audio tools (Session 3) ─────────────────────────────────────────────────
# Analysis/peaks caches (gitignored). Models for stem separation live under models/.
CACHE_DIR = _resolve_dir(os.environ.get("MUSICA1_CACHE_DIR") or config.get("cache_directory", ".musica1_cache"))
SEPARATOR_MODELS_DIR = _resolve_dir(config.get("separator_models_directory", "models/separator"))
# Trash entries older than this many days are removed at startup; 0 (the default) keeps
# the trash until it is emptied from the command palette.
try:
    TRASH_KEEP_DAYS = max(0.0, float(os.environ.get("MUSICA1_TRASH_KEEP_DAYS") or config.get("trash_keep_days") or 0))
except (TypeError, ValueError):
    log.warning("trash_keep_days must be a number of days; keeping the trash")
    TRASH_KEEP_DAYS = 0.0
# auto | cuda | cpu: where Demucs stem separation runs. Beat tracking (beat_this) always
# runs on the CPU so it never competes with the generator for the GPU.
AUDIO_ML_DEVICE = _choice(str(os.environ.get("MUSICA1_AUDIO_ML_DEVICE") or config.get("audio_ml_device") or "auto").lower(),
                          ("auto", "cuda", "cpu"), "audio_ml_device")
# Analyse new and listed clips in the background (BPM/key badges).
AUTO_ANALYZE = str(os.environ.get("MUSICA1_AUTO_ANALYZE", config.get("auto_analyze", "1"))).lower() not in ("0", "false", "no", "off")
# Optional external audio-separator CLI (isolated install, e.g. `uv tool install "audio-separator[gpu]"`)
# used for the BS-RoFormer vocal preset. Empty = look for `audio-separator` on PATH.
AUDIO_SEPARATOR_CMD = os.environ.get("MUSICA1_AUDIO_SEPARATOR_CMD") or config.get("audio_separator_cmd") or ""
