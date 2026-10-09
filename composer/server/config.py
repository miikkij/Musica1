"""Shared backend configuration.

Resolution order for each setting: environment variable, then config.json,
then a built-in default. Relative paths resolve against the repo root.
"""
import json
import os
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
CONFIG_PATH = ROOT_DIR / "config.json"

DEFAULT_GRADIO_URL = "http://127.0.0.1:7860"


def load_config() -> dict:
    try:
        with open(CONFIG_PATH) as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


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

PROJECTS_DIR.mkdir(parents=True, exist_ok=True)
