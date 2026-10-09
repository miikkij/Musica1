"""Client for the Gradio generation app (RC-stable-audio-tools, upstream v1.4).

Arguments are passed **by name**, never by hand-maintained position. On first
use the proxy reads the live ``/generate`` signature with ``view_api()`` and
maps each input to a canonical Musica1 name, so an upstream reorder can't
silently misalign arguments. The mapping tries these in order:

1. the real Python parameter name, when Gradio exposes one;
2. the component label, e.g. "BPM" or "Sampler type". Upstream v1.4 wraps
   generate_cond in ``*args``, so the API only shows ``param_0..param_24``;
3. the position in a known layout (v1.4 with 25 inputs, legacy with 17). This
   is only for inputs that have neither, such as the two unlabeled prompt
   textboxes.

If an input still can't be identified, generation fails with a clear error
rather than guessing.

Public API:
- ``generate_audio(**params) -> dict``: blocking; used by POST /api/generate.
- ``submit_generation(**params) -> GenerationJob``: non-blocking, built on
  ``Client.submit()``. The job's ``status()`` reports queue position, ETA and
  progress, ``cancel()`` cancels it, and ``result()`` gives the same dict as
  ``generate_audio``. Session 4's job system is built on this.

Both return ``{"status": "ok", "filename": <contract-1 relative path>,
"audio_path": <absolute path>, "midi": <relative .mid path or None>,
"ignored": [canonical params this Gradio version doesn't accept]}``.
"""
from __future__ import annotations

import re
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
from gradio_client import Client, handle_file
from gradio_client.exceptions import AppError

import composer.server.config as _config
from composer.server.services.library import find_generated, find_midi
from composer.server.services.paths import rel_posix

API_NAME = "/generate"


class GenerationError(Exception):
    """Generation failed. ``unavailable`` is True when Gradio could not be reached."""

    def __init__(self, message: str, unavailable: bool = False):
        super().__init__(message)
        self.unavailable = unavailable


class GenerationInputError(GenerationError):
    """The request can't be sent: unknown parameter or value the loaded model rejects."""


# ── Canonical parameter names ────────────────────────────────────────────────

V14_LAYOUT = [
    "prompt", "negative_prompt", "bars", "bpm", "note", "scale",
    "sample_type_loop", "sample_type_oneshot", "oneshot_note_name", "oneshot_octave",
    "wetdry_dry", "wetdry_wet", "cfg_scale", "steps", "preview_every", "seed",
    "sampler_type", "sigma_min", "sigma_max", "cfg_rescale",
    "init_audio_checkbox", "init_audio_input", "init_noise_level",
    "generate_midi", "generate_spectrogram",
]
LEGACY_LAYOUT = [
    "prompt", "negative_prompt", "bars", "bpm", "note", "scale",
    "cfg_scale", "steps", "preview_every", "seed", "sampler_type",
    "sigma_min", "sigma_max", "cfg_rescale",
    "init_audio_checkbox", "init_audio_input", "init_noise_level",
]
KNOWN_LAYOUTS = {len(V14_LAYOUT): V14_LAYOUT, len(LEGACY_LAYOUT): LEGACY_LAYOUT}
CANONICAL_PARAMS = frozenset(V14_LAYOUT)

# generate_cond's own argument names -> canonical (used if Gradio ever exposes them).
PARAM_NAME_ALIASES = {
    "sample_type_loop_checked": "sample_type_loop",
    "sample_type_oneshot_checked": "sample_type_oneshot",
    "wetdry_dry_checked": "wetdry_dry",
    "wetdry_wet_checked": "wetdry_wet",
    "use_init": "init_audio_checkbox",
    "init_audio": "init_audio_input",
    "output_generate_midi": "generate_midi",
    "output_generate_spectrogram": "generate_spectrogram",
}

# Component label (lower-case) -> canonical. "note" is the one-shot note in
# v1.4; the musical key's dropdown is labelled "Key".
LABEL_ALIASES = {
    "prompt": "prompt",
    "negative prompt": "negative_prompt",
    "bars": "bars",
    "bpm": "bpm",
    "key": "note",
    "scale": "scale",
    "loop": "sample_type_loop",
    "one shot": "sample_type_oneshot",
    "note": "oneshot_note_name",
    "octave": "oneshot_octave",
    "dry": "wetdry_dry",
    "wet": "wetdry_wet",
    "cfg scale": "cfg_scale",
    "steps": "steps",
    "preview every": "preview_every",
    "seed": "seed",
    "seed (set to -1 for random)": "seed",
    "sampler type": "sampler_type",
    "sigma min": "sigma_min",
    "sigma max": "sigma_max",
    "cfg rescale amount": "cfg_rescale",
    "use for style transfer": "init_audio_checkbox",
    "use init audio": "init_audio_checkbox",
    "input audio": "init_audio_input",
    "init audio": "init_audio_input",
    "init noise level": "init_noise_level",
    "midi output": "generate_midi",
    "spectrogram output": "generate_spectrogram",
}

# Musica1's defaults; they win over the Gradio UI's own defaults.
DEFAULTS: dict[str, Any] = {
    "negative_prompt": "",
    "bars": 4,
    "bpm": 120,
    "note": "C",
    "scale": "minor",
    "sample_type_loop": True,
    "sample_type_oneshot": False,
    "wetdry_dry": False,
    "wetdry_wet": True,
    "cfg_scale": 7.0,
    "steps": 100,
    "preview_every": 0,
    "seed": -1,
    "sampler_type": "dpmpp-3m-sde",
    "sigma_min": 0.03,
    "sigma_max": 500.0,
    "cfg_rescale": 0.0,
    "init_audio_checkbox": False,
    "init_audio_input": None,
    "init_noise_level": 0.9,
    "generate_midi": True,
    "generate_spectrogram": False,
}


# ── Schema introspection ────────────────────────────────────────────────────

@dataclass(frozen=True)
class ParamSpec:
    name: str            # canonical name
    index: int
    python_type: str     # e.g. "str", "float", "bool", "filepath", "Literal['4', '8']"
    has_default: bool
    default: Any

    @property
    def choices(self) -> list[str] | None:
        if self.python_type.startswith("Literal["):
            return re.findall(r"'((?:[^'\\]|\\.)*)'", self.python_type)
        return None


_GENERIC_PARAM_RE = re.compile(r"^param_\d+$")


def parse_schema(api_info: dict, api_name: str = API_NAME) -> list[ParamSpec]:
    """Map the endpoint's inputs from ``view_api(return_format="dict")`` to canonical names."""
    endpoint = (api_info.get("named_endpoints") or {}).get(api_name)
    if endpoint is None:
        raise GenerationError(f"Gradio app has no {api_name} endpoint — is it RC-stable-audio-tools?")
    params = endpoint.get("parameters") or []
    layout = KNOWN_LAYOUTS.get(len(params))

    specs: list[ParamSpec] = []
    unresolved: list[str] = []
    for i, p in enumerate(params):
        pname = p.get("parameter_name") or ""
        label = str(p.get("label") or "").strip().lower()
        name = None
        if pname and not _GENERIC_PARAM_RE.match(pname):
            name = PARAM_NAME_ALIASES.get(pname, pname)
        elif label in LABEL_ALIASES:
            name = LABEL_ALIASES[label]
        elif label.startswith("seed"):
            name = "seed"
        elif layout is not None:
            name = layout[i]
        if name is None or name not in CANONICAL_PARAMS:
            unresolved.append(f"#{i} {pname or '?'} ({p.get('label')!r})")
            continue
        py_type = (p.get("python_type") or {}).get("type", "")
        specs.append(ParamSpec(name, i, py_type, bool(p.get("parameter_has_default")), p.get("parameter_default")))

    names = [s.name for s in specs]
    dupes = sorted({n for n in names if names.count(n) > 1})
    if unresolved or dupes or "prompt" not in names:
        raise GenerationError(
            f"Unrecognised Gradio {api_name} signature ({len(params)} inputs). "
            f"Unresolved: {unresolved or '-'}; duplicates: {dupes or '-'}. "
            "Update composer/server/services/gradio_proxy.py for this upstream version."
        )
    return specs


def _coerce(spec: ParamSpec, value: Any) -> Any:
    if value is None:
        return None
    t = spec.python_type
    choices = spec.choices
    if choices is not None:
        # Gradio reports every dropdown choice as a string, but bars/BPM are
        # validated as ints while the one-shot octave really uses "0".."7". The
        # default's type shows which kind it is.
        int_choices = all(re.fullmatch(r"-?\d+", c) for c in choices) and not isinstance(spec.default, str)
        if int_choices:
            try:
                as_int = int(float(value))
            except (TypeError, ValueError):
                as_int = None
            if as_int is None or str(as_int) not in choices or float(value) != as_int:
                raise GenerationInputError(
                    f"{spec.name}={value!r} is not supported by the loaded Gradio app; allowed: {', '.join(choices)}"
                )
            return as_int
        if str(value) not in choices:
            raise GenerationInputError(
                f"{spec.name}={value!r} is not supported by the loaded Gradio app; allowed: {', '.join(choices)}"
            )
        return str(value)
    if t == "bool":
        return bool(value)
    if t in ("float", "int"):
        # Sliders report "float" but pass values through untouched, and
        # generate_cond needs an int for steps, so never turn an int into a float.
        try:
            if t == "int" or (isinstance(value, int) and not isinstance(value, bool)):
                return int(value)
            return float(value)
        except (TypeError, ValueError):
            raise GenerationInputError(f"{spec.name}={value!r} is not a number") from None
    if t == "str":
        if spec.name == "seed" and isinstance(value, float) and value.is_integer():
            value = int(value)
        return str(value)
    if t == "filepath" and isinstance(value, (str, Path)):
        return handle_file(str(value))
    return value


def build_args(schema: list[ParamSpec], params: dict[str, Any]) -> tuple[list[Any], list[str]]:
    """Return (positional args in server order, canonical params the server doesn't accept)."""
    unknown = sorted(set(params) - CANONICAL_PARAMS)
    if unknown:
        raise GenerationInputError(f"Unknown generation parameter(s): {', '.join(unknown)}")
    if not params.get("prompt"):
        raise GenerationInputError("prompt is required")

    accepted = {s.name for s in schema}
    ignored = sorted(k for k, v in params.items() if k not in accepted and v is not None)

    args: list[Any] = [None] * (max(s.index for s in schema) + 1)
    for spec in schema:
        value = params.get(spec.name)
        if value is None:
            value = DEFAULTS.get(spec.name, spec.default if spec.has_default else None)
        args[spec.index] = _coerce(spec, value)
    return args, ignored


# ── Client cache ────────────────────────────────────────────────────────────

_lock = threading.Lock()
_client: Client | None = None
_schema: list[ParamSpec] | None = None

_CONNECTION_ERRORS = (ConnectionError, httpx.ConnectError, httpx.ConnectTimeout, httpx.RemoteProtocolError)


def reset_client() -> None:
    """Drop the cached client and schema; the next call reconnects."""
    global _client, _schema
    with _lock:
        _client = None
        _schema = None


def _get_client() -> tuple[Client, list[ParamSpec]]:
    global _client, _schema
    with _lock:
        if _client is None or _schema is None:
            url = _config.GRADIO_URL
            try:
                client = Client(url, auth=_config.GRADIO_AUTH, verbose=False, download_files=False)
                api_info = client.view_api(return_format="dict", print_info=False)
            except Exception as e:
                raise GenerationError(f"Cannot connect to Gradio at {url}: {e}", unavailable=True) from e
            _schema = parse_schema(api_info)
            _client = client
        return _client, _schema


def _with_reconnect(fn):
    """Run fn(client, schema); on a connection failure re-create the client once."""
    try:
        client, schema = _get_client()
        return fn(client, schema)
    except _CONNECTION_ERRORS:
        reset_client()
    try:
        client, schema = _get_client()
        return fn(client, schema)
    except _CONNECTION_ERRORS as e:
        reset_client()
        raise GenerationError(f"Lost connection to Gradio at {_config.GRADIO_URL}: {e}", unavailable=True) from e


# ── Output resolution ───────────────────────────────────────────────────────

def _output_name(value: Any) -> str | None:
    if not value:
        return None
    if isinstance(value, dict):
        name = value.get("orig_name") or value.get("path")
        return Path(str(name)).name if name else None
    return Path(str(value)).name


def resolve_result(result: Any, ignored: list[str] | None = None) -> dict:
    """Turn a /generate result tuple into contract-1 paths under GENERATIONS_DIR."""
    gen_dir = _config.GENERATIONS_DIR
    outputs = result if isinstance(result, (list, tuple)) else (result,)
    name = _output_name(outputs[0] if outputs else None)
    if not name:
        raise GenerationError("Gradio returned no audio file")
    wav = find_generated(gen_dir, name)
    if wav is None:
        raise GenerationError(
            f"Generated file {name} not found under {gen_dir}. "
            "Gradio and Composer must share the same generations_directory."
        )
    midi = None
    midi_name = _output_name(outputs[3]) if len(outputs) > 3 else None
    if midi_name:
        midi = find_generated(gen_dir, midi_name)
    midi = midi or find_midi(wav)
    return {
        "status": "ok",
        "filename": rel_posix(gen_dir, wav),
        "audio_path": str(wav),
        "midi": rel_posix(gen_dir, midi) if midi else None,
        "ignored": ignored or [],
    }


# ── Public API ──────────────────────────────────────────────────────────────

def _split_key(params: dict[str, Any]) -> dict[str, Any]:
    """Accept the Composer's ``key="C minor"`` shorthand alongside note/scale."""
    params = dict(params)
    key = params.pop("key", None)
    if key:
        note, _, scale = str(key).partition(" ")
        if params.get("note") is None:
            params["note"] = note or None
        if params.get("scale") is None:
            params["scale"] = scale or None
    return params


def cached_schema() -> list[ParamSpec] | None:
    """The live /generate schema if already fetched (never connects)."""
    with _lock:
        return list(_schema) if _schema is not None else None


def check_params(**params: Any) -> list[str]:
    """Connect if needed and validate ``params`` against the live schema without generating.

    Returns the canonical params this Gradio version ignores. Raises
    GenerationInputError for bad values and GenerationError when unreachable.
    """
    params = _split_key(params)
    return _with_reconnect(lambda client, schema: build_args(schema, params)[1])


def generate_audio(**params: Any) -> dict:
    """Generate one clip and block until done. Raises GenerationError."""
    params = _split_key(params)

    def run(client: Client, schema: list[ParamSpec]):
        args, ignored = build_args(schema, params)
        try:
            result = client.predict(*args, api_name=API_NAME)
        except AppError as e:
            raise GenerationError(f"Gradio generation failed: {e}") from e
        return resolve_result(result, ignored)

    try:
        return _with_reconnect(run)
    except GenerationError:
        raise
    except Exception as e:
        raise GenerationError(f"Generation failed: {e}") from e


class GenerationJob:
    """Handle for a queued generation (wraps ``gradio_client.Job``)."""

    def __init__(self, job: Any, ignored: list[str]):
        self._job = job
        self.ignored = ignored

    def status(self) -> dict:
        s = self._job.status()
        progress = None
        if getattr(s, "progress_data", None):
            p = s.progress_data[-1]
            progress = {"index": getattr(p, "index", None), "length": getattr(p, "length", None),
                        "desc": getattr(p, "desc", None)}
        return {
            "code": getattr(s.code, "name", str(s.code)).lower(),
            "rank": getattr(s, "rank", None),
            "queue_size": getattr(s, "queue_size", None),
            "eta": getattr(s, "eta", None),
            "success": getattr(s, "success", None),
            "progress": progress,
        }

    def done(self) -> bool:
        return self._job.done()

    def cancel(self) -> bool:
        return self._job.cancel()

    def result(self, timeout: float | None = None) -> dict:
        try:
            return resolve_result(self._job.result(timeout=timeout), self.ignored)
        except GenerationError:
            raise
        except AppError as e:
            raise GenerationError(f"Gradio generation failed: {e}") from e
        except _CONNECTION_ERRORS as e:
            reset_client()
            raise GenerationError(f"Lost connection to Gradio: {e}", unavailable=True) from e
        except Exception as e:
            raise GenerationError(f"Generation failed: {e}") from e


def submit_generation(**params: Any) -> GenerationJob:
    """Queue a generation without blocking. Raises GenerationError if it can't be submitted."""
    params = _split_key(params)

    def run(client: Client, schema: list[ParamSpec]):
        args, ignored = build_args(schema, params)
        return GenerationJob(client.submit(*args, api_name=API_NAME), ignored)

    return _with_reconnect(run)
