import composer.server.config as _config
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from composer.server.services.audio import time_stretch_clip
from composer.server.services.paths import rel_posix, safe_join

router = APIRouter(prefix="/api", tags=["stretch"])


class StretchRequest(BaseModel):
    filename: str
    original_bpm: float = Field(gt=0, le=999)
    target_bpm: float = Field(gt=0, le=999)


@router.post("/stretch")
def stretch_clip(req: StretchRequest):
    filepath = safe_join(_config.GENERATIONS_DIR, req.filename)
    if not filepath.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    output_path = time_stretch_clip(filepath, req.original_bpm, req.target_bpm, filepath.parent)
    return {"output_filename": rel_posix(_config.GENERATIONS_DIR, output_path), "target_bpm": req.target_bpm}
