"""GET /api/effects/reverb-ir: the shared reverb's impulse response (the browser's ConvolverNode
loads the same one export convolves with, services/effects.py)."""
from fastapi import APIRouter
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from composer.server.services import effects

router = APIRouter(prefix="/api/effects")


@router.get("/reverb-ir")
async def reverb_ir():
    data = await run_in_threadpool(effects.reverb_ir_wav)
    return Response(content=data, media_type="audio/wav", headers={"Cache-Control": "max-age=86400"})
