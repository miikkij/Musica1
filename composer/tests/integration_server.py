"""The real Composer backend on throwaway folders, for the Playwright integration suite.

    uv run python -m composer.tests.integration_server --port 8765

Creates a temp root with generations (three small generated clips), projects and cache,
points every external service (Gradio, ACE-Step, ACE Music) at a closed port so nothing
is probed or started, turns background analysis off, and serves the built frontend
(composer/dist: build it first). The folders are removed on exit.
"""
from __future__ import annotations

import argparse
import atexit
import os
import shutil
import tempfile
from pathlib import Path

CLOSED = "http://127.0.0.1:9"  # discard port: nothing listens there


def make_clips(gen: Path) -> list[str]:
    import numpy as np
    import soundfile as sf

    sr = 44100
    t2 = np.arange(2 * sr) / sr
    clips = {
        "Loops/integration_pad_120bpm.wav": np.stack([0.4 * np.sin(2 * np.pi * 220 * t2)] * 2, axis=1),
        "Loops/integration_pulse_120bpm.wav": (0.5 * np.sin(2 * np.pi * 110 * t2) * (np.sin(2 * np.pi * 2 * t2) > 0))[:, None],
        "One_Shots/integration_bell.wav": (0.6 * np.sin(2 * np.pi * 880 * t2[:sr]) * np.exp(-4 * t2[:sr]))[:, None],
    }
    for rel, data in clips.items():
        path = gen / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        sf.write(path, data.astype("float32"), sr, subtype="PCM_16")
    return list(clips)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    args = ap.parse_args()

    root = Path(tempfile.mkdtemp(prefix="musica1-integration-"))
    atexit.register(shutil.rmtree, root, True)
    gen, projects, cache = root / "generations", root / "projects", root / "cache"
    for d in (gen, projects, cache):
        d.mkdir()
    make_clips(gen)
    os.environ.update({
        "MUSICA1_GENERATIONS_DIR": str(gen),
        "MUSICA1_PROJECTS_DIR": str(projects),
        "MUSICA1_CACHE_DIR": str(cache),
        "MUSICA1_GRADIO_URL": CLOSED,
        "MUSICA1_ACE_STEP_URL": CLOSED,
        "MUSICA1_ACE_MUSIC_URL": CLOSED,
        "MUSICA1_AUTO_ANALYZE": "0",
    })

    # Config reads the environment on import: only now.
    import uvicorn

    from composer.server import app as app_module

    if not (Path(app_module.__file__).parent.parent / "dist" / "index.html").exists():
        raise SystemExit("composer/dist is missing: run `npm run build` in composer/ first")
    print(f"integration backend on http://127.0.0.1:{args.port} (data in {root})", flush=True)
    uvicorn.run(app_module.app, host="127.0.0.1", port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
