"""Disk cleanup (command palette): empty the trash, move unused derived files to it."""
from fastapi import APIRouter
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

import composer.server.config as _config
from composer.server.services import cleanup, events

router = APIRouter(prefix="/api/cleanup", tags=["cleanup"])


class Keep(BaseModel):
    keep: list[str] = Field(default_factory=list, max_length=10_000)   # the open project's files


@router.post("/report")
async def report(body: Keep):
    """What cleanup would do: the trash, and the derived files no project uses."""
    def work():
        unused = cleanup.unused_derived(_config.GENERATIONS_DIR, _config.PROJECTS_DIR, set(body.keep))
        return {"trash": cleanup.trash_summary(_config.GENERATIONS_DIR),
                "derived": {"count": len(unused), "bytes": sum(f["bytes"] for f in unused), "files": unused[:50]}}
    return await run_in_threadpool(work)


@router.post("/trash/empty")
async def empty_trash():
    """Remove everything in the trash for good."""
    return await run_in_threadpool(cleanup.empty_trash, _config.GENERATIONS_DIR)


@router.post("/derived")
async def trash_derived(body: Keep):
    """Move the stretched clips and stems no saved project and not the open one use to the trash."""
    result = await run_in_threadpool(cleanup.trash_unused_derived, _config.GENERATIONS_DIR,
                                     _config.PROJECTS_DIR, set(body.keep))
    if result["moved"]:
        events.publish({"type": "clips_changed", "added": [], "removed": result["moved"]})
    return result
