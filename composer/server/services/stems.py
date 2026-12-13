"""Stem separation.

Engines:

* **Demucs** (``demucs`` 4.1, MIT, in-process, ``audio-ml`` extra):
  ``vocals`` = the vocals specialist of the htdemucs_ft bag (instrumental = mix − vocals),
  ``4stem`` = htdemucs_ft (drums, bass, other, vocals), ``6stem`` = htdemucs_6s (+ guitar, piano).
  Weights are downloaded from the Hugging Face hub into ``models/separator/``.
* **audio-separator** CLI (BS-RoFormer, best vocal quality), optional and run as a
  subprocess because it can't share the venv (it needs scipy>=1.13; upstream pins 1.8.1).
  Used for the ``vocals-roformer`` preset when ``audio_separator_cmd`` is configured or
  ``audio-separator`` is on PATH.

Outputs: ``Stems/<clip path slug>/<preset>/<stem>.wav`` (32-bit float, the model's sample
rate, same length as the source), reused while newer than the source.
"""
from __future__ import annotations

import hashlib
import logging
import os
import re
import shutil
import signal
import subprocess
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import soundfile as sf

import composer.server.config as _config
from composer.server.services import filecache, mlutil
from composer.server.services.jobs import JobCancelled
from composer.server.services.paths import rel_posix

log = logging.getLogger(__name__)

OUTPUT_DIR = "Stems"
ROFORMER_MODEL = "model_bs_roformer_ep_317_sdr_12.9755.ckpt"
CLI_TIMEOUT = 30 * 60.0   # seconds; the CLI downloads its model on first use
LOG_TAIL_CHARS = 800


@dataclass(frozen=True)
class Preset:
    id: str
    label: str
    stems: tuple[str, ...]
    engine: str            # "demucs" | "audio-separator"
    model: str = ""
    extra: dict = field(default_factory=dict)


PRESETS: dict[str, Preset] = {p.id: p for p in (
    Preset("vocals", "Vocals + instrumental", ("vocals", "instrumental"), "demucs", "htdemucs_ft"),
    Preset("4stem", "4 stems: drums, bass, other, vocals", ("drums", "bass", "other", "vocals"), "demucs", "htdemucs_ft"),
    Preset("6stem", "6 stems: drums, bass, other, vocals, guitar, piano",
           ("drums", "bass", "other", "vocals", "guitar", "piano"), "demucs", "htdemucs_6s"),
    Preset("vocals-roformer", "Vocals + instrumental (BS-RoFormer, best vocals)",
           ("vocals", "instrumental"), "audio-separator", ROFORMER_MODEL),
)}


def audio_separator_cmd() -> list[str] | None:
    if _config.AUDIO_SEPARATOR_CMD:
        return [_config.AUDIO_SEPARATOR_CMD]
    found = shutil.which("audio-separator")
    return [found] if found else None


def is_available(preset: Preset) -> bool:
    if preset.engine == "demucs":
        return mlutil.has_module("demucs")
    return audio_separator_cmd() is not None


def unavailable_reason(preset: Preset) -> str:
    if preset.engine == "demucs":
        return f"Stem separation needs the optional package 'demucs'. Install it with: {mlutil.INSTALL_HINT}"
    return ('The BS-RoFormer preset needs the audio-separator CLI (isolated install): '
            'uv tool install "audio-separator[gpu]", or set audio_separator_cmd in config.json')


def list_presets() -> list[dict]:
    return [{"id": p.id, "label": p.label, "stems": list(p.stems), "engine": p.engine,
             "available": is_available(p)} for p in PRESETS.values()]


def output_dir(gen_dir: Path, src_rel: str, preset: str) -> Path:
    """Stems/<readable slug>-<hash of the source path>/<preset>. The hash keeps sources whose
    slugs collide (Loops/a.wav vs Loops__a.wav, "a b.wav" vs "a_b.wav") apart."""
    slug = re.sub(r"[^\w\-.]+", "_", Path(src_rel).with_suffix("").as_posix().replace("/", "__"))
    digest = hashlib.sha1(src_rel.encode("utf-8")).hexdigest()[:8]
    return Path(gen_dir) / OUTPUT_DIR / f"{slug[:80]}-{digest}" / preset


def cached_result(gen_dir: Path, src: Path, preset: Preset) -> dict | None:
    src_rel = rel_posix(gen_dir, src)
    out = output_dir(gen_dir, src_rel, preset.id)
    files = [out / f"{s}.wav" for s in preset.stems]
    if all(filecache.derived_fresh(f, src) for f in files):
        return _result(gen_dir, src_rel, preset, files, cached=True)
    return None


def _result(gen_dir: Path, src_rel: str, preset: Preset, files: list[Path], cached: bool) -> dict:
    return {
        "source": src_rel,
        "preset": preset.id,
        "engine": f"{preset.engine}:{preset.model}",
        "stems": [{"name": s, "filename": rel_posix(gen_dir, f)} for s, f in zip(preset.stems, files)],
        "cached": cached,
    }


# ── Demucs ──────────────────────────────────────────────────────────────────

def _load_demucs(name: str):
    """Bag of models from the HF hub with our cache dir; legacy repo as fallback."""
    from demucs.apply import BagOfModels
    try:
        import yaml
        from demucs.hf import DEFAULT_NAMESPACE, hf_repo_name, load_safetensors_model
        from huggingface_hub import hf_hub_download
        cache = Path(_config.SEPARATOR_MODELS_DIR)
        cache.mkdir(parents=True, exist_ok=True)
        repo = f"{DEFAULT_NAMESPACE}/{hf_repo_name(name)}"
        with open(hf_hub_download(repo, f"{name}.yaml", cache_dir=str(cache))) as f:
            bag = yaml.safe_load(f)
        models = [load_safetensors_model(hf_hub_download(repo, f"{sig}.safetensors", cache_dir=str(cache)))
                  for sig in bag["models"]]
        model = BagOfModels(models, bag.get("weights"), bag.get("segment"))
    except Exception:
        log.warning("loading %s from the HF hub failed; trying demucs' own repo", name, exc_info=True)
        from demucs.pretrained import get_model
        model = get_model(name)
    model.eval()
    return model


def _vocals_specialist(bag):
    """The sub-model of a bag that carries the vocals weight (htdemucs_ft has one per source)."""
    vi = bag.sources.index("vocals")
    weights = np.asarray(bag.weights, dtype=float)
    return bag.models[int(np.argmax(weights[:, vi]))]


def _separate_demucs(src: Path, preset: Preset, device: str, ctx) -> tuple[dict[str, np.ndarray], int]:
    mlutil.require("demucs", "demucs", "Stem separation")
    import torch
    from demucs.apply import apply_model
    from demucs.audio import convert_audio

    report = ctx.progress if ctx else (lambda p, m="": None)
    report(0.02, f"Loading {preset.model}")
    model = _load_demucs(preset.model)
    try:
        if preset.id == "vocals":
            model = _vocals_specialist(model)
        data, sr = sf.read(str(src), dtype="float32", always_2d=True)
        wav = convert_audio(torch.from_numpy(data.T.copy()), sr, model.samplerate, model.audio_channels)
        ref = wav.mean(0)
        mean, std = ref.mean(), ref.std() + 1e-8

        def callback(info: dict) -> None:
            if ctx and ctx.cancelled():
                raise KeyboardInterrupt  # demucs' documented way to abort
            models = max(1, info.get("models", 1))
            length = max(1, info.get("audio_length", 1))
            done = (info.get("model_idx_in_bag", 0) + min(1.0, info.get("segment_offset", 0) / length)) / models
            report(0.05 + 0.9 * done, "Separating")

        report(0.05, "Separating")
        try:
            with torch.inference_mode():
                out = apply_model(model, ((wav - mean) / std)[None], device=device, shifts=1, split=True,
                                  overlap=0.25, progress=False, callback=callback)
        except KeyboardInterrupt as exc:
            raise JobCancelled() from exc
        out = (out * std + mean)[0].cpu().numpy()  # (sources, channels, frames)
        by_name = dict(zip(model.sources, out))
        if preset.id == "vocals":
            mix = wav.numpy()
            stems = {"vocals": by_name["vocals"], "instrumental": mix - by_name["vocals"]}
        else:
            stems = {name: by_name[name] for name in preset.stems}
        return {k: v.T.astype(np.float32) for k, v in stems.items()}, model.samplerate
    finally:
        del model
        mlutil.free_gpu()


# ── audio-separator CLI ─────────────────────────────────────────────────────

def _tail(path: Path, chars: int = LOG_TAIL_CHARS) -> str:
    """Last ``chars`` characters of a log file (reads only the end of it)."""
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - chars * 4))
            return f.read().decode("utf-8", errors="replace")[-chars:].strip()
    except OSError:
        return ""


def _stop(proc: subprocess.Popen) -> None:
    """Kill the CLI and everything it started (model workers would otherwise keep the
    GPU and files in the temp dir)."""
    if proc.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True, timeout=30)
    else:
        try:
            os.killpg(proc.pid, signal.SIGTERM)  # started with start_new_session: its own group
        except ProcessLookupError:
            pass
    try:
        proc.wait(10)
    except subprocess.TimeoutExpired:
        if os.name != "nt":
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        proc.kill()
        proc.wait(10)


def _separate_cli(src: Path, preset: Preset, ctx) -> tuple[dict[str, np.ndarray], int]:
    cmd = audio_separator_cmd()
    if not cmd:
        raise mlutil.MissingDependency("audio-separator", "BS-RoFormer separation")
    report = ctx.progress if ctx else (lambda p, m="": None)
    # ignore_cleanup_errors: a file still held open must not turn JobCancelled into an error.
    with tempfile.TemporaryDirectory(prefix="musica1-sep-", ignore_cleanup_errors=True) as tmp:
        args = [*cmd, str(src), "--model_filename", preset.model, "--output_dir", tmp,
                "--output_format", "WAV", "--model_file_dir", str(_config.SEPARATOR_MODELS_DIR)]
        report(0.05, "Separating (audio-separator)")
        # Output goes to a file, never a pipe: a chatty CLI would fill an undrained pipe,
        # block forever and keep the GPU lock.
        log_path = Path(tmp) / "audio-separator.log"
        with open(log_path, "wb") as log:
            proc = subprocess.Popen(args, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                    start_new_session=os.name != "nt")
            deadline = time.monotonic() + CLI_TIMEOUT
            while proc.poll() is None:
                if ctx and ctx.cancelled():
                    _stop(proc)
                    raise JobCancelled()
                if time.monotonic() > deadline:
                    _stop(proc)
                    raise RuntimeError(f"audio-separator timed out after {CLI_TIMEOUT:.0f} s: {_tail(log_path)}")
                time.sleep(0.25)
        log_tail = _tail(log_path)
        if proc.returncode != 0:
            raise RuntimeError(f"audio-separator failed ({proc.returncode}): {log_tail}")
        found = {}
        for name, tag in (("vocals", "(Vocals)"), ("instrumental", "(Instrumental)")):
            match = next((p for p in Path(tmp).glob("*.wav") if tag.lower() in p.name.lower()), None)
            if match is None:
                raise RuntimeError(f"audio-separator wrote no {tag} file: {log_tail}")
            found[name] = match
        stems, sr = {}, None
        for name, path in found.items():
            stems[name], sr = sf.read(str(path), dtype="float32", always_2d=True)
        return stems, sr


# ── Entry point ─────────────────────────────────────────────────────────────

def separate(gen_dir: Path, src: Path, preset_id: str, *, device: str | None = None, ctx=None) -> dict:
    """Separate ``src`` (inside ``gen_dir``) with ``preset_id``; returns the result dict."""
    preset = PRESETS[preset_id]
    if hit := cached_result(gen_dir, src, preset):
        return hit
    if preset.engine == "demucs":
        stems, sr = _separate_demucs(src, preset, device or mlutil.resolve_device(), ctx)
    else:
        stems, sr = _separate_cli(src, preset, ctx)
    if ctx:
        ctx.raise_if_cancelled()
        ctx.progress(0.97, "Writing stems")
    src_rel = rel_posix(gen_dir, src)
    out = output_dir(gen_dir, src_rel, preset.id)
    out.mkdir(parents=True, exist_ok=True)
    files = []
    for name in preset.stems:
        path = out / f"{name}.wav"
        filecache.write_audio_atomic(path, stems[name], sr)
        filecache.record_derived(path, src)
        files.append(path)
    return _result(gen_dir, src_rel, preset, files, cached=False)
