import json

import composer.server.config as _config
from fastapi import APIRouter, HTTPException, Request

from composer.server.services.paths import safe_join, validate_project_name

router = APIRouter(prefix="/api/project", tags=["project"])

MAX_PROJECT_BYTES = 5 * 1024 * 1024


def _project_path(name: str):
    validate_project_name(name)
    return safe_join(_config.PROJECTS_DIR, f"{name}.json")


@router.get("")
def list_projects():
    projects_dir = _config.PROJECTS_DIR
    if not projects_dir.exists():
        return []
    return [f.stem for f in sorted(projects_dir.glob("*.json"))]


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
    raw = await request.body()
    if len(raw) > MAX_PROJECT_BYTES:
        raise HTTPException(status_code=413, detail="Project too large (max 5 MB)")
    try:
        project = json.loads(raw)
    except (ValueError, UnicodeDecodeError):
        raise HTTPException(status_code=422, detail="Body must be valid JSON") from None
    if not isinstance(project, dict):
        raise HTTPException(status_code=422, detail="Project must be a JSON object")

    filepath.parent.mkdir(parents=True, exist_ok=True)
    tmp = filepath.with_suffix(".json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(project, f, indent=2, ensure_ascii=False)
    tmp.replace(filepath)
    return {"status": "saved", "name": name}
