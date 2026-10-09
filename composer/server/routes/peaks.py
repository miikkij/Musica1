from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import Response

import composer.server.config as _config
from composer.server.services import peaks
from composer.server.services.paths import safe_join

# Mounted before the clips router: /api/clips/{path:path} would otherwise swallow ".../peaks".
router = APIRouter(prefix="/api/clips", tags=["peaks"])


@router.get("/{path:path}/peaks")
def clip_peaks(path: str, request: Request, spp: int = Query(peaks.DEFAULT_SPP, description="samples per peak (power of two)")):
    """Waveform peaks as int8 [min, max] pairs (see services/peaks.py). Revalidate with ETag."""
    if not peaks.valid_spp(spp):
        raise HTTPException(status_code=422, detail=f"spp must be a power of two in {peaks.MIN_SPP}..{peaks.MAX_SPP}")
    filepath = safe_join(_config.GENERATIONS_DIR, path)
    if not filepath.is_file():
        raise HTTPException(status_code=404, detail="Clip not found")
    try:
        result = peaks.get(filepath, spp)
    except RuntimeError as exc:  # libsndfile: not an audio file
        raise HTTPException(status_code=422, detail="Not a readable audio file") from exc
    headers = {
        "ETag": result.etag,
        "Cache-Control": "no-cache",
        "X-Peaks-Format": peaks.FORMAT,
        "X-Peaks-Sample-Rate": str(result.sample_rate),
        "X-Peaks-Samples-Per-Peak": str(result.samples_per_peak),
        "X-Peaks-Frames": str(result.frames),
        "Access-Control-Expose-Headers": "ETag, X-Peaks-Format, X-Peaks-Sample-Rate, X-Peaks-Samples-Per-Peak, X-Peaks-Frames",
    }
    if request.headers.get("if-none-match") == result.etag:
        return Response(status_code=304, headers=headers)
    return Response(content=result.data, media_type="application/octet-stream", headers=headers)
