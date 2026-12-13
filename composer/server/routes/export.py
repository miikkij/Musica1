import math
import shutil
from typing import Literal, Optional

import composer.server.config as _config
from fastapi import APIRouter, Body, HTTPException, Query
from fastapi.responses import Response

from composer.server.services import loudness, mlutil
from composer.server.services.audio import MissingClipsError, RenderTooLongError, encode_mix, mix_down

router = APIRouter(prefix="/api", tags=["export"])

_TRUE = {"true", "1", "yes", "on"}
_FALSE = {"false", "0", "no", "off", ""}


def _as_bool(value, name: str) -> bool:
    """A JSON bool, 0/1 or a "true"/"false" string; anything else is a 422."""
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    if isinstance(value, str) and value.strip().lower() in _TRUE | _FALSE:
        return value.strip().lower() in _TRUE
    raise HTTPException(status_code=422, detail=f"{name} must be true or false")


@router.post("/export")
def export_mix(
    project: dict = Body(...),
    format: Literal["wav", "mp3"] = Query("wav"),
    normalize: Optional[bool] = Query(None, description="Peak-normalise to -1 dBFS (default off)"),
    start: Optional[float] = Query(None, ge=0, description="Render only from this time (seconds)"),
    end: Optional[float] = Query(None, gt=0, description="Render only up to this time (seconds)"),
    target_lufs: Optional[float] = Query(None, ge=-30, le=-5, description="Integrated loudness target, e.g. -14"),
    true_peak_limit_db: float = Query(-1.0, ge=-6, le=0, description="True-peak ceiling when target_lufs is set"),
    subtype: Literal["PCM_16", "PCM_24", "FLOAT"] = Query("PCM_16", description="WAV sample format"),
    limit: Optional[bool] = Query(None, description="Limit overs to -1 dBFS (default on; off for stems "
                                                    "that must add up to the mix)"),
):
    """Mix the project to one file (contract 2). ``normalize``/``target_lufs`` can also be sent
    in the body. With ``target_lufs`` the (cropped) mix is gained to that loudness and brick-wall
    limited to ``true_peak_limit_db`` dBTP (normalize is then ignored). The measured integrated
    loudness and true peak of the result come back as X-Musica1-LUFS / X-Musica1-True-Peak."""
    if normalize is None:
        normalize = _as_bool(project.get("normalize", False), "normalize")
    if target_lufs is None and project.get("target_lufs") is not None:
        try:
            target_lufs = float(project["target_lufs"])
        except (TypeError, ValueError):
            raise HTTPException(status_code=422, detail="target_lufs must be a number") from None
        if not -30 <= target_lufs <= -5:
            raise HTTPException(status_code=422, detail="target_lufs must be between -30 and -5")
    if format == "mp3" and shutil.which("ffmpeg") is None:
        raise HTTPException(
            status_code=501,
            detail="MP3 export needs FFmpeg on PATH (Windows: winget install Gyan.FFmpeg). WAV export works without it.",
        )
    mastering = target_lufs is not None
    limiting = (limit is not False) and not mastering
    if start is not None and end is not None and end <= start:
        raise HTTPException(status_code=422, detail="end must be after start")
    try:
        # Only the requested range is rendered (clips outside it are skipped).
        result = mix_down(project, _config.GENERATIONS_DIR, normalize=normalize and not mastering,
                          limit=limiting, start=start, end=end)
    except (MissingClipsError, RenderTooLongError) as e:
        # Plain-string detail: api.js shows `detail` verbatim in the error toast.
        raise HTTPException(status_code=422, detail=str(e)) from e
    if (start is not None or end is not None) and len(result.audio) == 0:
        raise HTTPException(status_code=422, detail="The export range is empty (shorter than one sample)")

    report = None
    if mastering:
        try:
            result.audio, report = loudness.master(result.audio, result.sample_rate, target_lufs, true_peak_limit_db)
        except mlutil.MissingDependency as exc:
            raise mlutil.http_501(exc) from exc
    measured = loudness.measure(result.audio, result.sample_rate)

    data, media_type, ext = encode_mix(result, format, subtype)
    headers = {
        "Content-Disposition": f'attachment; filename="mix.{ext}"',
        "X-Musica1-Peak-dBFS": "-inf" if math.isinf(result.peak_dbfs) else f"{result.peak_dbfs:.2f}",
        "X-Musica1-Normalized": "true" if result.normalized else "false",
        "Access-Control-Expose-Headers": "X-Musica1-Peak-dBFS, X-Musica1-Normalized, X-Musica1-Warning, "
                                         "X-Musica1-LUFS, X-Musica1-True-Peak, X-Musica1-Loudness",
    }
    if measured["lufs"] is not None:
        headers["X-Musica1-LUFS"] = f"{measured['lufs']:.1f}"
    if measured["true_peak_db"] is not None:
        headers["X-Musica1-True-Peak"] = f"{measured['true_peak_db']:.1f}"
    if report is not None:
        headers["X-Musica1-Loudness"] = (
            f"target={target_lufs:g};ceiling={true_peak_limit_db:g};gain={report['gain_db']:+.1f};"
            f"limiter={report['limiter_db']:.1f}"
        )
        if report.get("lufs_out") is not None and report["lufs_out"] < target_lufs - loudness.MISS_WARNING_DB:
            headers["X-Musica1-Warning"] = (
                f"Reached {report['lufs_out']:.1f} LUFS instead of {target_lufs:g}: the mix is too peaky to get "
                f"louder without more than {report['limiter_db']:.0f} dB of limiting. Lower the target or compress the mix"
            )
    if not limiting and not mastering and result.peak_dbfs > 0 and (format == "mp3" or subtype != "FLOAT"):
        headers["X-Musica1-Warning"] = (
            f"Peaks reach +{result.peak_dbfs:.1f} dBFS and were clipped in this file (not limited, so stems add "
            "up to the mix). Pick 32-bit float WAV to keep them, or lower the track volumes"
        )
    if result.clipped:
        headers["X-Musica1-Warning"] = (
            f"Mix peaked at +{result.peak_dbfs:.1f} dBFS, so it was limited to -1 dBFS. For a cleaner result "
            "lower the track volumes, or pick a Loudness target in Export"
        )
    return Response(content=data, media_type=media_type, headers=headers)
