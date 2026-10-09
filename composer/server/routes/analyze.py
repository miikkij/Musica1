import soundfile as sf
from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel

import composer.server.config as _config
from composer.server.services import analysis, jobs
from composer.server.services.paths import normalize_rel_path, safe_join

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
    rel = normalize_rel_path(req.filename)
    if not req.force and (hit := analysis.cached(path)):
        return {"status": "done", "filename": req.filename, "analysis": analysis.apply_override(hit, rel)}
    duration = _duration(path)

    def run(ctx=None) -> dict:
        result = analysis.analyze(path, use_cache=False, progress=ctx.progress if ctx else None)
        analysis.publish_analyzed([req.filename])
        return {"filename": req.filename, "analysis": analysis.apply_override(result, rel)}

    if duration < analysis.SYNC_MAX_SECONDS:
        return {"status": "done", **run()}
    job = jobs.submit("analyze", run)
    return JSONResponse(status_code=202, content={"status": "queued", "filename": req.filename, "job": job.to_dict()})


class KeyOverrideRequest(BaseModel):
    filename: str
    key: str | None = None      # "C".."B" (flats accepted); null clears the override
    scale: str | None = None    # "major" | "minor", required with a key


@router.post("/analyze/override")
def override_key(req: KeyOverrideRequest):
    """Correct a clip's detected key by hand (or clear the correction with ``key: null``).

    Stored in the analysis cache's sidecar (``analysis/overrides.json``), so the clip list
    and ``POST /api/analyze`` report the manual key with ``keySource``/``key_source: "manual"``.
    """
    path = safe_join(_config.GENERATIONS_DIR, req.filename)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    rel = normalize_rel_path(req.filename)
    if req.key is None:
        analysis.set_override(rel, None)
    else:
        key = analysis.normalize_key_name(req.key)
        if key is None:
            raise HTTPException(status_code=422, detail=f"Unknown key {req.key!r}: use one of {', '.join(analysis.NOTE_NAMES)}")
        if req.scale not in analysis.SCALES:
            raise HTTPException(status_code=422, detail="scale must be 'major' or 'minor'")
        analysis.set_override(rel, key, req.scale)
    analysis.publish_analyzed([rel])
    result = analysis.apply_override(analysis.cached(path), rel) or {}
    return {
        "status": "ok",
        "filename": rel,
        "key": result.get("key"),
        "scale": result.get("scale"),
        "key_confidence": result.get("key_confidence"),
        "key_source": result.get("key_source") or ("detected" if result.get("key") else None),
        "meta": analysis.clip_meta(result) if result else {},
    }
