from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
import composer.server.config as _config
from composer.server.services.paths import rel_posix, safe_join
from composer.server.services.audio import loop_clip

router = APIRouter(prefix="/api", tags=["loop"])

class LoopRequest(BaseModel):
    filename: str
    repeat_count: int = Field(2, ge=1, le=64)

@router.post("/loop")
def loop(req: LoopRequest):
    filepath = safe_join(_config.GENERATIONS_DIR, req.filename)
    if not filepath.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    output_path = loop_clip(filepath, req.repeat_count, filepath.parent)
    return {"output_filename": rel_posix(_config.GENERATIONS_DIR, output_path), "repeat_count": req.repeat_count}
