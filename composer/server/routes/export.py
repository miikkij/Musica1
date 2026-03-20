import io

import composer.server.config as _config
from fastapi import APIRouter, Body, Query
from fastapi.responses import StreamingResponse

from composer.server.services.audio import mix_down

router = APIRouter(prefix="/api", tags=["export"])


@router.post("/export")
def export_mix(project: dict = Body(...), format: str = Query("wav")):
    tracks = project.get("tracks", [])
    bpm = project.get("bpm", 120)
    mix = mix_down(tracks, _config.GENERATIONS_DIR, bpm)

    buf = io.BytesIO()
    fmt = format.lower()
    if fmt == "mp3":
        mix.export(buf, format="mp3", bitrate="320k")
        media_type = "audio/mpeg"
        ext = "mp3"
    else:
        mix.export(buf, format="wav")
        media_type = "audio/wav"
        ext = "wav"

    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="mix.{ext}"'},
    )
