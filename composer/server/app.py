from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.staticfiles import StaticFiles

app = FastAPI(title="Composer API")

from composer.server.routes.peaks import router as peaks_router  # noqa: E402
from composer.server.routes.clips import router as clips_router  # noqa: E402
from composer.server.routes.project import router as project_router  # noqa: E402
from composer.server.routes.export import router as export_router  # noqa: E402
from composer.server.routes.stretch import router as stretch_router  # noqa: E402
from composer.server.routes.generate import router as generate_router  # noqa: E402
from composer.server.routes.events import router as events_router  # noqa: E402
from composer.server.routes.jobs import router as jobs_router  # noqa: E402
from composer.server.routes.analyze import router as analyze_router  # noqa: E402
from composer.server.routes.stems import router as stems_router  # noqa: E402
from composer.server.routes.cleanup import router as cleanup_router  # noqa: E402
from composer.server.routes.diagnostics import router as diagnostics_router  # noqa: E402
from composer.server.routes.bounce import router as bounce_router  # noqa: E402
from composer.server.routes.effects import router as effects_router  # noqa: E402
from composer.server.routes.midi import router as midi_router  # noqa: E402
app.include_router(peaks_router)  # before clips: /api/clips/{path:path} would match .../peaks
app.include_router(clips_router)
app.include_router(project_router)
app.include_router(export_router)
app.include_router(stretch_router)
app.include_router(generate_router)
app.include_router(events_router)
app.include_router(jobs_router)
app.include_router(analyze_router)
app.include_router(stems_router)
app.include_router(diagnostics_router)
app.include_router(bounce_router)
app.include_router(effects_router)
app.include_router(midi_router)
app.include_router(cleanup_router)

# Analyse clips announced via events (clip_added / clips_changed) in the background.
from composer.server.services.analysis import install_listener as _install_analysis_listener  # noqa: E402
_install_analysis_listener()

# Gradio's "Send to Composer" button posts from port 7860; browsers may open it
# as either localhost or 127.0.0.1, which are different origins.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        # Gradio's "Send to Composer" button. The Vite dev server (port 3000) proxies /api,
        # so its requests are same-origin and need no CORS entry.
        "http://localhost:7860", "http://127.0.0.1:7860",
    ],
    allow_methods=["*"],
    allow_headers=["*"],
)


# State-changing requests from other web sites are refused (CSRF): CORS only limits reading.
from composer.server.config import GRADIO_URL as _GRADIO_URL  # noqa: E402
from composer.server.security import CrossSiteGuard  # noqa: E402
app.add_middleware(CrossSiteGuard, gradio_url=_GRADIO_URL)

# Only answer requests addressed to this machine by name: a web page on another
# host name that resolves to 127.0.0.1 (DNS rebinding) gets a 400.
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])


@app.get("/api/health")
def health():
    from composer.server import version
    return {"status": "ok", "version": version.version(), "build": version.build()}


# Serve built frontend — MUST be last so API routes take precedence
dist_dir = Path(__file__).parent.parent / "dist"
if dist_dir.exists():
    app.mount("/", StaticFiles(directory=str(dist_dir), html=True), name="frontend")


if __name__ == "__main__":
    import uvicorn

    from composer.server.services import cleanup, diagnostics
    diagnostics.configure_logging()   # console + <cache>/logs/composer.log (rotating)
    diagnostics.startup_banner()
    cleanup.startup()   # background: cache sweep (+ old trash entries when trash_keep_days is set)
    # log_config=None: uvicorn's loggers go through the handlers above (file included).
    uvicorn.run("composer.server.app:app", host="127.0.0.1", port=8000, log_config=None)
