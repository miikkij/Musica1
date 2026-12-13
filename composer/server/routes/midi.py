"""POST /api/midi/render: render a MIDI clip's notes with an instrument (services/synth.py)."""
import composer.server.config as _config
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from composer.server.services import synth

router = APIRouter(prefix="/api/midi")


class RenderRequest(BaseModel):
    notes: list
    instrument: str = Field(max_length=20)
    length: float = Field(gt=0, le=synth.MAX_LENGTH)


@router.get("/instruments")
def instruments():
    return list(synth.INSTRUMENTS)


@router.post("/render")
async def render(req: RenderRequest):
    try:
        return await run_in_threadpool(synth.render_to_file, _config.GENERATIONS_DIR, req.notes, req.instrument, req.length)
    except synth.SynthRejected as e:
        raise HTTPException(status_code=422, detail=str(e)) from None
