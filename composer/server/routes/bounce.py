"""POST /api/bounce: render a range of a project spec into a new clip (Bounced/<name>.wav).
POST /api/loudness: integrated LUFS and true peak of a project spec as heard (unlimited)."""
import composer.server.config as _config
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from composer.server.services import bounce as bounce_service
from composer.server.services import loudness
from composer.server.services.audio import MissingClipsError, RenderTooLongError, mix_down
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


class LoudnessRequest(BaseModel):
    project: dict
    start: float | None = Field(None, ge=0)
    end: float | None = Field(None, gt=0)


@router.post("/loudness")
async def measure_loudness(req: LoudnessRequest):
    """What the A/B reference level matching needs: the unlimited render's loudness."""
    if req.start is not None and req.end is not None and req.end <= req.start:
        raise HTTPException(status_code=422, detail="end must be after start")

    def run():
        mix = mix_down(req.project, _config.GENERATIONS_DIR, start=req.start, end=req.end, limit=False)
        return {**loudness.measure(mix.audio, mix.sample_rate), "seconds": round(len(mix.audio) / mix.sample_rate, 3)}
    try:
        return await run_in_threadpool(run)
    except (MissingClipsError, RenderTooLongError) as e:
        raise HTTPException(status_code=422, detail=str(e)) from None
