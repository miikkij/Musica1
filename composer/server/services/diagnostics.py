"""Logging and diagnostics.

- ``configure_logging()`` (server start only, not in tests): console + a rotating log file
  under ``<cache>/logs/composer.log`` (2 MB x 5), so a crash survives the closed console.
- ``startup_banner()``: version, paths, Python, key packages, ffmpeg; generator availability
  is logged from a background thread (health checks can take seconds).
- ``report()``: the same facts as JSON for GET /api/diagnostics (Help > Copy diagnostics),
  plus the last lines of the log.
- ``client_error()``: errors the page caught (window.onerror / unhandledrejection).
"""
from __future__ import annotations

import importlib.metadata
import logging
import logging.handlers
import platform
import shutil
import sys
import threading
from collections import deque
from pathlib import Path

from composer.server import config, version

log = logging.getLogger("musica1")

LOG_NAME = "composer.log"
LOG_BYTES = 2 * 1024 * 1024
LOG_BACKUPS = 5
PACKAGES = ("fastapi", "uvicorn", "numpy", "soundfile", "librosa", "pyloudnorm", "gradio_client",
            "torch", "torchaudio", "transformers", "beat-this", "python-stretch", "demucs")
FORMAT = "%(asctime)s %(levelname)-7s %(name)s: %(message)s"


def log_path() -> Path:
    return Path(config.CACHE_DIR) / "logs" / LOG_NAME


def configure_logging(level: int = logging.INFO) -> Path | None:
    """Root logger -> console + rotating file. Idempotent. Returns the log file (None if unwritable)."""
    root = logging.getLogger()
    if getattr(root, "_musica1_configured", False):
        return log_path()
    root.setLevel(level)
    fmt = logging.Formatter(FORMAT)
    console = logging.StreamHandler()
    console.setFormatter(fmt)
    root.addHandler(console)
    path: Path | None = log_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        fh = logging.handlers.RotatingFileHandler(path, maxBytes=LOG_BYTES, backupCount=LOG_BACKUPS, encoding="utf-8")
        fh.setFormatter(fmt)
        root.addHandler(fh)
    except OSError as e:
        log.warning("no log file (%s): logging to the console only", e)
        path = None
    # Every poll (jobs, peaks, clips) would flood the file: access lines only for problems.
    logging.getLogger("uvicorn.access").setLevel(logging.WARNING)
    root._musica1_configured = True
    return path


def package_versions() -> dict[str, str | None]:
    out: dict[str, str | None] = {}
    for name in PACKAGES:
        try:
            out[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            out[name] = None
    return out


def _torch_facts() -> dict:
    """CUDA facts only when torch is already loaded (importing it costs seconds)."""
    torch = sys.modules.get("torch")
    if torch is None:
        return {"loaded": False}
    try:
        cuda = bool(torch.cuda.is_available())
        return {"loaded": True, "cuda": cuda, "device": torch.cuda.get_device_name(0) if cuda else None,
                "cuda_version": getattr(torch.version, "cuda", None)}
    except Exception as e:  # a broken CUDA install must not break diagnostics
        return {"loaded": True, "error": str(e)}


def facts() -> dict:
    return {
        "version": version.version(),
        "build": version.build(),
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "paths": {
            "generations": str(config.GENERATIONS_DIR),
            "projects": str(config.PROJECTS_DIR),
            "cache": str(config.CACHE_DIR),
            "log": str(log_path()),
        },
        "ffmpeg": shutil.which("ffmpeg"),
        "packages": package_versions(),
        "torch": _torch_facts(),
        "settings": {
            "gradio_url": config.GRADIO_URL,
            "audio_ml_device": config.AUDIO_ML_DEVICE,
            "auto_analyze": config.AUTO_ANALYZE,
            "trash_keep_days": getattr(config, "TRASH_KEEP_DAYS", None),
        },
    }


def startup_banner() -> None:
    f = facts()
    pk = f["packages"]
    log.info("Musica1 Composer %s%s, Python %s, %s", f["version"], f" (build {f['build']})" if f["build"] else "",
             f["python"], f["platform"])
    log.info("generations=%s projects=%s cache=%s log=%s", *f["paths"].values())
    log.info("torch=%s transformers=%s librosa=%s numpy=%s ffmpeg=%s", pk.get("torch"), pk.get("transformers"),
             pk.get("librosa"), pk.get("numpy"), f["ffmpeg"] or "not found")

    def generators():
        try:
            from composer.server.services import generators as gens
            for g in gens.describe_all():
                log.info("generator %s: %s", g.get("id"), "available" if g.get("available") else f"unavailable ({g.get('reason')})")
        except Exception:
            log.exception("generator health check failed")
    threading.Thread(target=generators, name="startup-generators", daemon=True).start()


def tail(lines: int = 200) -> list[str]:
    path = log_path()
    try:
        with path.open(encoding="utf-8", errors="replace") as f:
            return [ln.rstrip("\n") for ln in deque(f, maxlen=lines)]
    except OSError:
        return []


def report(log_lines: int = 200) -> dict:
    from composer.server.services import generators as gens
    from composer.server.services import jobs
    out = facts()
    try:
        out["generators"] = [{"id": g.get("id"), "available": g.get("available"), "reason": g.get("reason"),
                              "state": g.get("state")} for g in gens.describe_all()]
    except Exception as e:
        out["generators"] = {"error": str(e)}
    out["jobs"] = [{"id": j.id, "kind": j.kind, "state": j.state}
                   for j in jobs.list_jobs()[-20:]]
    out["log_tail"] = tail(log_lines)
    return out


_client_log = logging.getLogger("musica1.page")


def client_error(message: str, source: str = "", stack: str = "", kind: str = "error") -> None:
    _client_log.error("%s: %s%s%s", kind, message, f" ({source})" if source else "", f"\n{stack}" if stack else "")
