import composer.server.config as _config
from composer.server.services.paths import safe_join
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from composer.server.services import analysis

router = APIRouter(prefix="/api", tags=["bpm"])


class BpmRequest(BaseModel):
    filename: str


@router.post("/bpm")
def get_bpm(req: BpmRequest):
    """Thin wrapper over the clip analysis (cached); response shape kept for old callers."""
    filepath = safe_join(_config.GENERATIONS_DIR, req.filename)
    if not filepath.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    try:
        bpm = analysis.analyze(filepath)["bpm"]
    except Exception:
        bpm = None
    return {"filename": req.filename, "bpm": bpm, "status": "unknown" if bpm is None else "detected"}
