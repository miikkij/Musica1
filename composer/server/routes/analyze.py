import soundfile as sf
from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel

import composer.server.config as _config
from composer.server.services import analysis, jobs
from composer.server.services.paths import safe_join

router = APIRouter(prefix="/api", tags=["analysis"])


class AnalyzeRequest(BaseModel):
    filename: str
    force: bool = False


def _duration(path) -> float:
    try:
        info = sf.info(str(path))
    except Exception as exc:
        raise HTTPException(status_code=422, detail="Not a readable audio file") from exc
    return info.frames / info.samplerate


@router.post("/analyze")
def analyze_clip(req: AnalyzeRequest):
    """BPM, beats/downbeats, key and loudness of one clip.

    Cached or short (< 30 s) clips answer at once with ``{status: "done", analysis}``.
    Longer ones start a job and answer 202 ``{status: "queued", job}``; the job's
    result is ``{filename, analysis}``.
    """
    path = safe_join(_config.GENERATIONS_DIR, req.filename)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    if not req.force and (hit := analysis.cached(path)):
        return {"status": "done", "filename": req.filename, "analysis": hit}
    duration = _duration(path)

    def run(ctx=None) -> dict:
        result = analysis.analyze(path, use_cache=False, progress=ctx.progress if ctx else None)
        analysis.publish_analyzed([req.filename])
        return {"filename": req.filename, "analysis": result}

    if duration < analysis.SYNC_MAX_SECONDS:
        return {"status": "done", **run()}
    job = jobs.submit("analyze", run)
    return JSONResponse(status_code=202, content={"status": "queued", "filename": req.filename, "job": job.to_dict()})
