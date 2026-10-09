from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel

import composer.server.config as _config
from composer.server.services import events, jobs, mlutil, stems
from composer.server.services.paths import safe_join

router = APIRouter(prefix="/api/stems", tags=["stems"])


class StemsRequest(BaseModel):
    filename: str
    preset: str = "4stem"


@router.get("/presets")
def presets():
    """Separation presets and whether their engine is installed."""
    return stems.list_presets()


@router.post("")
def split(req: StemsRequest):
    """Separate a clip into stems.

    Already separated: ``{status: "done", result}``. Otherwise a job (serialised on the
    GPU when CUDA is used) and 202 ``{status: "queued", job}``. Result:
    ``{source, preset, engine, stems: [{name, filename}], cached}``.
    """
    gen_dir = _config.GENERATIONS_DIR
    src = safe_join(gen_dir, req.filename)
    if not src.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    preset = stems.PRESETS.get(req.preset)
    if preset is None:
        raise HTTPException(status_code=422, detail=f"Unknown preset {req.preset!r}; one of {', '.join(stems.PRESETS)}")
    if hit := stems.cached_result(gen_dir, src, preset):
        return {"status": "done", "result": hit}
    if not stems.is_available(preset):
        raise HTTPException(status_code=501, detail=stems.unavailable_reason(preset))
    device = mlutil.resolve_device() if preset.engine == "demucs" else "cpu"

    def run(ctx) -> dict:
        result = stems.separate(gen_dir, src, preset.id, device=device, ctx=ctx)
        events.publish({"type": "clips_changed", "added": [s["filename"] for s in result["stems"]], "removed": []})
        return result

    # audio-separator also uses the GPU (onnxruntime-gpu / torch) in its own process.
    gpu = device == "cuda" or preset.engine == "audio-separator"
    job = jobs.submit("stems", run, gpu=gpu)
    return JSONResponse(status_code=202, content={"status": "queued", "job": job.to_dict()})
