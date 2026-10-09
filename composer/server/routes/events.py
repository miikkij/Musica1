import composer.server.config as _config
from fastapi import APIRouter
from fastapi.responses import StreamingResponse

from composer.server.services import events, library

router = APIRouter(prefix="/api", tags=["events"])


@router.get("/events")
async def event_feed():
    """Server-sent events (contract 4). Each message is ``data: {"type": ..., ...}``."""

    async def stream():
        async with events.subscribe() as queue:
            library.ensure_watcher(lambda: _config.GENERATIONS_DIR)
            async for chunk in events.event_stream(queue):
                yield chunk

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
