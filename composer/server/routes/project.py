import json

import composer.server.config as _config
from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from composer.server.services.filecache import atomic_write_bytes
from composer.server.services.paths import safe_join, validate_project_name

router = APIRouter(prefix="/api/project", tags=["project"])

MAX_PROJECT_BYTES = 5 * 1024 * 1024


def _project_path(name: str):
    validate_project_name(name)
    return safe_join(_config.PROJECTS_DIR, f"{name}.json")


@router.get("")
def list_projects(details: bool = False):
    """Saved project names (sorted). With ``?details=true``: [{name, modified, size}], newest first."""
    projects_dir = _config.PROJECTS_DIR
    if not projects_dir.exists():
        return []
    files = [f for f in projects_dir.glob("*.json") if f.is_file()]
    if not details:
        return [f.stem for f in sorted(files)]
    rows = []
    for f in files:
        try:
            st = f.stat()
        except OSError:
            continue
        rows.append({"name": f.stem, "modified": st.st_mtime, "size": st.st_size})
    rows.sort(key=lambda r: r["modified"], reverse=True)
    return rows


@router.delete("/{name}")
def delete_project(name: str):
    """Delete a saved project file (the audio it uses stays in the library)."""
    filepath = _project_path(name)
    if not filepath.is_file():
        raise HTTPException(status_code=404, detail="Project not found")
    filepath.unlink()
    return {"status": "deleted", "name": name}


@router.get("/{name}")
def load_project(name: str):
    filepath = _project_path(name)
    if not filepath.is_file():
        raise HTTPException(status_code=404, detail="Project not found")
    with open(filepath, encoding="utf-8") as f:
        return json.load(f)


@router.put("/{name}")
async def save_project(name: str, request: Request):
    """Store the project body verbatim. The schema is owned by the frontend
    (contract 3); the backend only requires a JSON object under the size limit."""
    filepath = _project_path(name)
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_PROJECT_BYTES:
        raise HTTPException(status_code=413, detail="Project too large (max 5 MB)")
    # Read in chunks so a chunked upload without Content-Length stops at the limit too.
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_PROJECT_BYTES:
            raise HTTPException(status_code=413, detail="Project too large (max 5 MB)")
        chunks.append(chunk)
    raw = b"".join(chunks)
    try:
        project = json.loads(raw)
    except (ValueError, UnicodeDecodeError):
        raise HTTPException(status_code=422, detail="Body must be valid JSON") from None
    if not isinstance(project, dict):
        raise HTTPException(status_code=422, detail="Project must be a JSON object")

    # Serialising and writing up to 5 MB is blocking work: keep it off the event loop.
    # A unique temp file per save, so two saves of one name can't trip over each other.
    def write() -> None:
        data = json.dumps(project, indent=2, ensure_ascii=False).encode("utf-8")
        atomic_write_bytes(filepath, data)

    await run_in_threadpool(write)
    return {"status": "saved", "name": name}
