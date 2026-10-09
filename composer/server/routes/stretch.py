from typing import Literal, Optional

import composer.server.config as _config
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, model_validator

from composer.server.services import events, mlutil, stretch
from composer.server.services.paths import safe_join

router = APIRouter(prefix="/api", tags=["stretch"])


class StretchRequest(BaseModel):
    filename: str
    original_bpm: Optional[float] = Field(None, gt=0, le=999)
    target_bpm: Optional[float] = Field(None, gt=0, le=999)
    semitones: float = Field(0.0, ge=-24, le=24)
    engine: Optional[Literal["signalsmith", "librosa"]] = None
    # None = loops join seamlessly, One_Shots/ get silence padding
    seamless: Optional[bool] = None

    @model_validator(mode="after")
    def _bpm_pair(self):
        if (self.original_bpm is None) != (self.target_bpm is None):
            raise ValueError("original_bpm and target_bpm go together")
        if self.original_bpm and not stretch.MIN_RATE <= self.target_bpm / self.original_bpm <= stretch.MAX_RATE:
            raise ValueError(f"target_bpm / original_bpm must be {stretch.MIN_RATE}..{stretch.MAX_RATE}")
        return self


@router.post("/stretch")
def stretch_clip(req: StretchRequest):
    """Time-stretch (original_bpm -> target_bpm) and/or transpose (semitones) into
    ``Stretched/...``. Engine defaults to Signalsmith when installed, else librosa."""
    gen_dir = _config.GENERATIONS_DIR
    filepath = safe_join(gen_dir, req.filename)
    if not filepath.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    try:
        result = stretch.stretch_file(
            gen_dir, filepath, original_bpm=req.original_bpm, target_bpm=req.target_bpm,
            semitones=req.semitones, engine=req.engine, seamless=req.seamless,
        )
    except mlutil.MissingDependency as exc:
        raise mlutil.http_501(exc) from exc
    if not result["cached"]:
        events.publish({"type": "clip_added", "filename": result["output_filename"], "source": "stretch"})
    return {
        **result,
        "original_bpm": req.original_bpm,
        "target_bpm": req.target_bpm,
        "semitones": req.semitones,
    }
