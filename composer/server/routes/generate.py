from typing import Literal, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict

from composer.server.services import events
from composer.server.services.gradio_proxy import GenerationError, GenerationInputError, generate_audio

router = APIRouter(prefix="/api", tags=["generate"])


class GenerateRequest(BaseModel):
    """Generation parameters. Optional fields left as null use the proxy defaults
    (see gradio_proxy.DEFAULTS) and are skipped if the Gradio version lacks them."""

    model_config = ConfigDict(extra="forbid")

    prompt: str
    negative_prompt: str = ""
    bars: int = 4
    bpm: int = 120
    key: str = "C minor"                 # shorthand for note + scale
    note: Optional[str] = None           # overrides the note part of `key`
    scale: Optional[Literal["major", "minor"]] = None
    seed: int = -1
    steps: int = 100
    cfg_scale: float = 7.0
    sampler_type: str = "dpmpp-3m-sde"
    sigma_min: float = 0.03
    sigma_max: float = 500.0
    cfg_rescale: float = 0.0
    preview_every: Optional[int] = None
    # Upstream v1.4 additions
    sample_type_loop: Optional[bool] = None
    sample_type_oneshot: Optional[bool] = None
    oneshot_note_name: Optional[str] = None
    oneshot_octave: Optional[str] = None
    wetdry_dry: Optional[bool] = None
    wetdry_wet: Optional[bool] = None
    init_noise_level: Optional[float] = None
    generate_midi: Optional[bool] = None
    generate_spectrogram: Optional[bool] = None


@router.post("/generate")
def generate(req: GenerateRequest):
    try:
        result = generate_audio(**req.model_dump(exclude_none=True))
    except GenerationInputError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    except GenerationError as e:
        detail = str(e)
        if e.unavailable:
            detail = f"Generation service not available — start the Gradio app on port 7860 ({e})"
        raise HTTPException(status_code=502, detail=detail) from e

    events.publish({"type": "clip_added", "filename": result["filename"], "source": "composer", "midi": result["midi"]})
    return result
