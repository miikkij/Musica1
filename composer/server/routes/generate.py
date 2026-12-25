"""Generation endpoints: list generators, start a generation job.

``POST /api/generate`` validates synchronously (422 bad request, 502 backend
down), then runs the generator as a background job and answers 202 with the
job (``job_id``). Progress, the result and errors arrive as ``job_progress`` /
``job_done`` / ``job_error`` events on ``/api/events``; ``GET /api/jobs/{id}``
and ``POST /api/jobs/{id}/cancel`` work as for any job.

The pre-job flat body (``{"prompt": ..., "bars": ..., "key": ...}``) is still
accepted: unknown top-level keys are treated as ``params`` for ``rc_gradio``.
"""
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field

from composer.server.services import generators, jobs
from composer.server.services.generators.common import as_int
from composer.server.services.generators import (
    GenerationCancelled,
    GenerationRequest,
    GeneratorBusy,
    GeneratorInputError,
    GeneratorUnavailable,
)

router = APIRouter(prefix="/api", tags=["generate"])

DEFAULT_GENERATOR = "rc_gradio"


class GenerateRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    generator: str = DEFAULT_GENERATOR
    mode: str = "loop"
    params: dict[str, Any] = Field(default_factory=dict)
    count: Optional[int] = None


@router.get("/generators")
def list_generators(fresh: bool = Query(False, description="Skip the 5 s health-check cache")):
    """Every generator with its capabilities, availability (and why not) and parameter schema."""
    return generators.describe_all(fresh=fresh)


MAX_LIVE_FRAMES = 32 * 48_000   # ACE Music's own /pcm limit


@router.get("/generators/{gen_id}/live")
def generator_live(gen_id: str):
    """The take a generator is writing now (ACE Music), for listening while it is made."""
    gen = generators.get(gen_id)
    if gen is None or not callable(getattr(gen, "live", None)):
        raise HTTPException(status_code=404, detail=f"'{gen_id}' can't be heard while it writes")
    return gen.live()


@router.get("/generators/{gen_id}/live/pcm")
def generator_live_pcm(gen_id: str, start: int = Query(..., ge=0), end: int = Query(..., ge=1),
                       session: Optional[str] = Query(None, max_length=64)):
    """Raw samples start..end of the take being written: float32, stereo interleaved."""
    gen = generators.get(gen_id)
    if gen is None or not callable(getattr(gen, "live_pcm", None)):
        raise HTTPException(status_code=404, detail=f"'{gen_id}' can't be heard while it writes")
    if end <= start or end - start > MAX_LIVE_FRAMES:
        raise HTTPException(status_code=422, detail=f"end must be after start, at most {MAX_LIVE_FRAMES} frames")
    try:
        data = gen.live_pcm(start, end, session)
    except GeneratorBusy as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except GeneratorUnavailable as e:
        raise HTTPException(status_code=502, detail=str(e)) from e
    return Response(content=data, media_type="application/octet-stream",
                    headers={"X-Sample-Rate": "48000", "X-Channels": "2", "Cache-Control": "no-store"})


@router.get("/generators/{gen_id}/song/{session}")
def generator_song(gen_id: str, session: str):
    """The words of a song the generator made ({session, status, prompt, lyrics}), for editing
    a part of it. 404 unknown generator, 422 a song it no longer has, 502 not running."""
    gen = generators.get(gen_id)
    if gen is None or not callable(getattr(gen, "song_info", None)):
        raise HTTPException(status_code=404, detail=f"'{gen_id}' keeps no songs")
    try:
        return gen.song_info(session)
    except GeneratorInputError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    except GeneratorUnavailable as e:
        raise HTTPException(status_code=502, detail=str(e)) from e


@router.post("/generators/{gen_id}/{action}")
def control_generator(gen_id: str, action: str):
    """Start or stop a generator's own service (``controls`` in the listing), e.g. stop
    ACE Music to free its GPU memory. 404 unknown generator or action it doesn't offer,
    409 busy (generating), 502 the backend refused or can't be started."""
    gen = generators.get(gen_id)
    if gen is None or action not in ("start", "stop") or not callable(getattr(gen, action, None)):
        raise HTTPException(status_code=404, detail=f"'{gen_id}' has no '{action}' control")
    try:
        message = getattr(gen, action)()
    except GeneratorBusy as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except GeneratorUnavailable as e:
        raise HTTPException(status_code=502, detail=str(e)) from e
    finally:
        generators.invalidate_health(gen.id)
    return {"status": "ok", "message": message, **generators.describe(gen, fresh=True)}


@router.post("/generate", status_code=202)
def generate(req: GenerateRequest):
    gen = generators.get(req.generator)
    if gen is None:
        known = ", ".join(g.id for g in generators.all_generators())
        raise HTTPException(status_code=422, detail=f"Unknown generator '{req.generator}' (known: {known})")

    params = {**(req.model_extra or {}), **req.params}
    count = req.count if req.count is not None else params.pop("count", None)
    params.pop("count", None)
    try:
        count = None if count is None else as_int(count, "count")
    except GeneratorInputError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    request = GenerationRequest(mode=req.mode, params=params, count=count)

    try:
        request = gen.prepare(request)
    except GeneratorInputError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    except GeneratorUnavailable as e:
        generators.invalidate_health(gen.id)
        raise HTTPException(status_code=502, detail=str(e)) from e

    def work(ctx: jobs.JobContext) -> dict:
        try:
            return gen.run(request, ctx)
        except GenerationCancelled as e:
            raise jobs.JobCancelled() from e

    # gpu=True: external backends share this GPU with Musica1's own GPU jobs (stems,
    # analysis), so generations run one at a time instead of fighting over VRAM.
    job = jobs.submit("generate", work, gpu=True)
    return {"job_id": job.id, **job.to_dict(), "generator": gen.id, "mode": request.mode,
            "count": request.count}
