"""POST /api/bounce: render a range of a project spec into a new clip (Bounced/<name>.wav)."""
import composer.server.config as _config
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from composer.server.services import bounce as bounce_service
from composer.server.services import events
from composer.server.services.library import clip_info
from composer.server.services.paths import safe_join

router = APIRouter(prefix="/api")


class BounceRequest(BaseModel):
    project: dict
    start: float = Field(ge=0)
    end: float = Field(gt=0)
    name: str = Field("bounce", max_length=120)


@router.post("/bounce")
async def bounce(req: BounceRequest):
    gen_dir = _config.GENERATIONS_DIR
    try:
        result = await run_in_threadpool(bounce_service.bounce, gen_dir, req.project, req.start, req.end, req.name)
    except bounce_service.BounceRejected as e:
        raise HTTPException(status_code=422, detail=str(e)) from None
    info = clip_info(gen_dir.resolve(), safe_join(gen_dir, result["filename"]).resolve())
    events.publish({"type": "clip_added", "filename": result["filename"], "source": "bounce", "clip": info})
    return result
