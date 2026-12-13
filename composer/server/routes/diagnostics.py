"""GET /api/diagnostics (Help > Copy diagnostics) and POST /api/diagnostics/client-error."""
from fastapi import APIRouter
from pydantic import BaseModel, Field

from composer.server.services import diagnostics

router = APIRouter(prefix="/api/diagnostics")


@router.get("")
def get_diagnostics(lines: int = 200):
    return diagnostics.report(log_lines=max(0, min(lines, 2000)))


class ClientError(BaseModel):
    message: str = Field(max_length=2000)
    source: str = Field("", max_length=500)
    stack: str = Field("", max_length=8000)
    kind: str = Field("error", pattern="^(error|unhandledrejection)$")


@router.post("/client-error", status_code=204)
def post_client_error(body: ClientError):
    diagnostics.client_error(body.message, body.source, body.stack, body.kind)
