import math
import shutil
from typing import Literal, Optional

import composer.server.config as _config
from fastapi import APIRouter, Body, HTTPException, Query
from fastapi.responses import Response

from composer.server.services.audio import MissingClipsError, crop_mix, encode_mix, mix_down

router = APIRouter(prefix="/api", tags=["export"])


@router.post("/export")
def export_mix(
    project: dict = Body(...),
    format: Literal["wav", "mp3"] = Query("wav"),
    normalize: Optional[bool] = Query(None, description="Peak-normalise to -1 dBFS (default off)"),
    start: Optional[float] = Query(None, ge=0, description="Render only from this time (seconds)"),
    end: Optional[float] = Query(None, gt=0, description="Render only up to this time (seconds)"),
):
    """Mix the project to one file (contract 2). ``normalize`` can also be sent in the body."""
    if normalize is None:
        normalize = bool(project.get("normalize", False))
    if format == "mp3" and shutil.which("ffmpeg") is None:
        raise HTTPException(
            status_code=501,
            detail="MP3 export needs FFmpeg on PATH (Windows: winget install Gyan.FFmpeg). WAV export works without it.",
        )
    try:
        result = mix_down(project, _config.GENERATIONS_DIR, normalize=normalize)
    except MissingClipsError as e:
        # Plain-string detail: api.js shows `detail` verbatim in the error toast.
        raise HTTPException(status_code=422, detail=str(e)) from e
    if start is not None or end is not None:
        if start is not None and end is not None and end <= start:
            raise HTTPException(status_code=422, detail="end must be after start")
        result = crop_mix(result, start, end)

    data, media_type, ext = encode_mix(result, format)
    headers = {
        "Content-Disposition": f'attachment; filename="mix.{ext}"',
        "X-Musica1-Peak-dBFS": "-inf" if math.isinf(result.peak_dbfs) else f"{result.peak_dbfs:.2f}",
        "X-Musica1-Normalized": "true" if result.normalized else "false",
        "Access-Control-Expose-Headers": "X-Musica1-Peak-dBFS, X-Musica1-Normalized, X-Musica1-Warning",
    }
    if result.clipped:
        headers["X-Musica1-Warning"] = (
            f"Mix peaked at +{result.peak_dbfs:.1f} dBFS and was clipped; lower volumes or export with normalize=true"
        )
    return Response(content=data, media_type=media_type, headers=headers)
