import composer.server.config as _config
from composer.server.services.paths import safe_join
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from composer.server.services.audio import detect_bpm

router = APIRouter(prefix="/api", tags=["bpm"])


class BpmRequest(BaseModel):
    filename: str


@router.post("/bpm")
def get_bpm(req: BpmRequest):
    filepath = safe_join(_config.GENERATIONS_DIR, req.filename)
    if not filepath.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    bpm = detect_bpm(filepath)
    return {"filename": req.filename, "bpm": bpm, "status": "unknown" if bpm is None else "detected"}
