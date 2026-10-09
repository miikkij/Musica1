"""Helpers shared by the heavy audio-ML services (contract 5).

Heavy packages are imported lazily inside functions. When one is missing the
caller raises :class:`MissingDependency`, which routes turn into HTTP 501 with an
install hint, so the base install keeps working without them.
"""
from __future__ import annotations

import gc
import importlib
import importlib.util

from fastapi import HTTPException

import composer.server.config as _config

INSTALL_HINT = "uv sync --extra audio-ml"


class MissingDependency(Exception):
    def __init__(self, package: str, feature: str):
        super().__init__(f"{feature} needs the optional package '{package}'. Install it with: {INSTALL_HINT}")
        self.package = package
        self.feature = feature


def has_module(name: str) -> bool:
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):
        return False


def require(module: str, package: str, feature: str):
    """Import ``module`` or raise MissingDependency naming ``package``."""
    try:
        return importlib.import_module(module)
    except ImportError as exc:
        raise MissingDependency(package, feature) from exc


def http_501(exc: MissingDependency) -> HTTPException:
    return HTTPException(status_code=501, detail=str(exc))


def cuda_available() -> bool:
    if not has_module("torch"):
        return False
    import torch
    return torch.cuda.is_available()


def resolve_device(preference: str | None = None) -> str:
    """``audio_ml_device`` from config.json: auto | cuda | cpu."""
    pref = (preference or _config.AUDIO_ML_DEVICE or "auto").lower()
    if pref == "cpu":
        return "cpu"
    if pref in ("cuda", "auto") and cuda_available():
        return "cuda"
    return "cpu"


def free_gpu() -> None:
    """Release cached GPU memory after a model is dropped (the GPU is shared with Gradio)."""
    gc.collect()
    if has_module("torch"):
        import torch
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
