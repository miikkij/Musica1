import mimetypes
from pathlib import Path

import composer.server.config as _config
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel

from composer.server.services import analysis, events
from composer.server.services.library import clip_info, find_generated, list_clips
from composer.server.services.paths import safe_join

router = APIRouter(prefix="/api/clips", tags=["clips"])


@router.get("")
def get_clips():
    """All audio clips under the generations root, recursively (contract 1).
    ``meta`` carries cached analysis (bpm, key, keyConfidence, lufs) or ``{}``."""
    return analysis.with_meta(list_clips(_config.GENERATIONS_DIR), _config.GENERATIONS_DIR)


@router.get("/{path:path}")
def serve_clip(path: str):
    filepath = safe_join(_config.GENERATIONS_DIR, path)
    if not filepath.is_file():
        raise HTTPException(status_code=404, detail="Clip not found")
    suffix = filepath.suffix.lower()
    # Explicit types for what the composer fetches (mimetypes differs per OS: "audio/mid" on Windows).
    media_type = {".wav": "audio/wav", ".mid": "audio/midi", ".midi": "audio/midi"}.get(suffix) or (
        mimetypes.guess_type(filepath.name)[0] or "application/octet-stream")
    return FileResponse(filepath, media_type=media_type)


class NotifyRequest(BaseModel):
    file: str


def _locate(gen_dir: Path, file: str) -> Path | None:
    """Accept a contract-1 relative path, or just a basename (what the Gradio UI
    knows: its output value points at Gradio's cache copy, not our folder)."""
    name = file.replace("\\", "/").rsplit("/", 1)[-1]
    if ":" in name:  # NTFS stream / drive syntax: never a clip, and Windows path calls raise on it
        return None
    try:
        direct = safe_join(gen_dir, file)
        if direct.is_file():
            return direct
    except HTTPException:
        pass  # absolute/cache paths: fall back to matching the basename
    if not name or name in (".", ".."):
        return None
    return find_generated(gen_dir, name)


@router.post("/notify")
def notify_new_clip(req: NotifyRequest):
    """Called by the Gradio "Send to Composer" button; announces the clip to open Composer tabs."""
    gen_dir = _config.GENERATIONS_DIR
    path = _locate(gen_dir, req.file)
    if path is None:
        raise HTTPException(status_code=404, detail=f"Clip not found in generations: {req.file}")
    info = clip_info(gen_dir.resolve(), path.resolve())
    if info is None:
        raise HTTPException(status_code=422, detail="Not a readable audio file")
    events.publish({"type": "clip_added", "filename": info["filename"], "source": "gradio", "clip": info})
    return {"status": "ok", "filename": info["filename"]}
