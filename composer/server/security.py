"""Cross-site request guard for the Composer API (CSRF).

CORS only decides who may *read* a response. A web page on any site can still make the
browser *send* simple requests (form posts, no-cors fetch with a text body) to
http://127.0.0.1:8000, which would import files, queue GPU work or start long exports.
TrustedHostMiddleware stops DNS rebinding, not this.

Rule for state-changing methods (POST, PUT, PATCH, DELETE):
- a browser request must come from this origin: Sec-Fetch-Site "same-origin" or "none"
  (typed into the address bar / opened directly), or an Origin equal to this host;
- the Gradio app's origin may only call POST /api/clips/notify (its "Send to Composer");
- requests without Origin and without Sec-Fetch-Site are not from a browser page
  (curl, scripts, gradio_client, the test client) and pass.
Everything else gets 403. GET/HEAD/OPTIONS are never blocked (they change nothing).
"""
from __future__ import annotations

import json
from urllib.parse import urlsplit

UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
GRADIO_PATHS = {"/api/clips/notify"}


def _origin_of(url: str) -> str | None:
    try:
        parts = urlsplit(url)
    except ValueError:
        return None
    if not parts.scheme or not parts.netloc:
        return None
    return f"{parts.scheme}://{parts.netloc}".lower()


def gradio_origins(gradio_url: str) -> set[str]:
    """The Gradio app's origin, under both loopback names (browsers treat them as different)."""
    origin = _origin_of(gradio_url) or "http://127.0.0.1:7860"
    out = {origin}
    for a, b in (("127.0.0.1", "localhost"), ("localhost", "127.0.0.1")):
        if f"//{a}" in origin:
            out.add(origin.replace(f"//{a}", f"//{b}"))
    return out


def allowed(method: str, path: str, host: str, origin: str | None, fetch_site: str | None,
            gradio: set[str]) -> bool:
    if method.upper() not in UNSAFE_METHODS:
        return True
    if fetch_site in ("same-origin", "none"):
        return True
    if origin is None and fetch_site is None:
        return True  # not a browser page
    own = {f"http://{host}".lower(), f"https://{host}".lower()} if host else set()
    if origin and origin.lower() in own:
        return True
    if origin and origin.lower() in gradio and path in GRADIO_PATHS:
        return True
    return False


class CrossSiteGuard:
    """Pure ASGI middleware (no buffering, SSE and file responses pass untouched)."""

    def __init__(self, app, gradio_url: str):
        self.app = app
        self.gradio = gradio_origins(gradio_url)

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["method"] in UNSAFE_METHODS:
            headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers") or []}
            origin = headers.get("origin")  # "null" (sandboxed/file pages) never matches
            if not allowed(scope["method"], scope.get("path", ""), headers.get("host", ""),
                           origin, headers.get("sec-fetch-site"), self.gradio):
                body = json.dumps({"detail": "Cross-site request refused"}).encode()
                await send({"type": "http.response.start", "status": 403,
                            "headers": [(b"content-type", b"application/json"),
                                        (b"content-length", str(len(body)).encode())]})
                await send({"type": "http.response.body", "body": body})
                return
        await self.app(scope, receive, send)
