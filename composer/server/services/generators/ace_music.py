"""ACE Music V1 Flash (separate local service) as a generator: songs and song variations.

Verified against ACE Music V1 Flash 0.1.1 (github.com/ACE-Music/ACE-Music-V1-Flash,
docs/API.md) and a live run on an RTX 4090 (2026-12-12). Code Apache-2.0; the weights
are under the ACE Music v1 Flash Community License, which requires the text
"ACE Music" linked to https://acemusic.ai where users create music: ``attribution``
below, shown by the Generate panel.

Protocol (JSON over HTTP, no key, 127.0.0.1 only):
- ``GET /api/identity`` -> ``{"service": "acemusic", "version"}``. The service listens on
  23765, or the next free port up to 23784, so without a configured URL we look there.
- ``GET /api/info`` -> ``readiness``: ``warming`` | ``ready`` | ``failed`` | ``cold``.
- ``POST /api/sessions {caption, lyrics, duration, seed, bpm, keyscale, timesignature,
  abc}`` -> ``{id, status, options, batch: [ids]}``. Variations are submitted one take
  at a time (seed, seed+1, ...) rather than as one ``batch``: ``/stop`` on a queued song
  of a batch does not take it off the queue (seen live on 0.1.1), so a cancelled batch
  would go on generating on the GPU.
- ``GET /api/sessions/{id}/events?since=N`` -> at most 256 events and the status
  (``queued``, ``running``, ``paused``, ``stopped``, ``complete``, ``failed``). Events:
  ``status`` (the first carries ``seed``), ``metadata`` (the plan: bpm, keyscale,
  timesignature, duration), ``lm_progress``, ``audio`` (``end`` samples at 48 kHz),
  ``abc_final`` (the score), ``error``.
- ``GET /api/sessions/{id}/wav`` -> 48 kHz stereo 24-bit WAV, -16 LUFS.
- ``POST /api/sessions/{id}/stop`` ends a song early (used for cancel).

The plan's tempo and key are what the model wrote, so they are recorded for the clip
(``analysis.set_generated``): the loop-length prior would read a 124 BPM song as 128.
"""
from __future__ import annotations

import os
import random
import re
import shutil
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable

import logging

import httpx

import composer.server.config as _config
from composer.server.services import abc, analysis, filecache
from composer.server.services.generators.ace_step import time_signature_numerator
from composer.server.services.generators.base import (
    GenerationCancelled,
    GenerationFailed,
    GenerationRequest,
    GenerationResult,
    GeneratorBusy,
    GeneratorInputError,
    GeneratorUnavailable,
    check_mode,
    make_result,
)
from composer.server.services.generators.common import (
    ProgressReporter,
    as_float,
    as_int,
    output_dir,
    publish_clip,
    rel,
    resolve_clip,
    slug,
    unique_path,
)

log = logging.getLogger(__name__)

SERVICE_NAME = "acemusic"
PORT_RANGE = range(23765, 23785)
SAMPLE_RATE = 48000
MAX_VARIATIONS = 8
SCAN_RETRY = 30.0               # after a port scan found nothing, scan again this much later
PAGE = 256                       # events per page; a full page means more are waiting

POLL_SECONDS = 1.0
POLL_ERROR_GRACE = 60.0          # a busy service may miss a few polls
TASK_TIMEOUT = 30 * 60.0         # one song (a 10 min song takes about 2 min on a 4090)
LIVE_KEEP = 120.0                # a finished job's takes stay listenable this long
STOP_GRACE = 20.0                # after Stop, a service that still answers is "stopping"
START_GRACE = 90.0               # after Start, "starting" until the service answers (it binds late)
STOP_DRAIN_TIMEOUT = 60.0        # after stop, wait until the song really ended (the GPU is free)
TERMINAL = {"complete", "stopped", "failed"}

ATTRIBUTION = {"text": "ACE Music", "url": "https://acemusic.ai", "prefix": "Songs by"}

PARAMS = {"prompt", "lyrics", "duration", "bpm", "key", "time_signature", "seed", "write_score", "count",
          "source_session", "keep_seconds", "source_clip", "part_start", "part_end", "part_length"}
EDIT_VERSION = (0, 4, 1)     # the first ACE Music whose retake takes `until` (older ones ignore it)
EDIT_AUDIO = {"pytorch", "torch", "mlx"}   # audio backends that can write one part again
MIN_PART = 0.5               # s of new music, and of music before it
SESSION_ID = re.compile(r"[0-9a-f]{32}")
COVER_STATUS_TTL = 15.0      # "not ready" is asked again after this; "ready" after COVER_READY_TTL
COVER_READY_TTL = 120.0
COVER_STATUS_TIMEOUT = 5.0   # s, for the listing: GET /api/cover checks the SheetSage2 environment (~1.8 s,
COVER_CHECK_TIMEOUT = 25.0   # 10-22 s on a busy computer); a cover request waits longer for the real answer
TRANSCRIBE_TIMEOUT = 600.0   # s: SheetSage2 on a long song, with model loading
STAGES = {"plan": "Planning the song", "abc": "Writing the score", "music": "Composing"}


class AceMusicGenerator:
    id = "ace_music"
    name = "ACE Music Flash"
    capabilities = frozenset({"song", "variations", "retake", "cover", "edit_part"})
    attribution = ATTRIBUTION

    def __init__(self, *, transport: httpx.BaseTransport | None = None, poll_seconds: float = POLL_SECONDS,
                 clock: Callable[[], float] = time.monotonic):
        self.transport = transport
        self.poll_seconds = poll_seconds
        self.clock = clock
        self._found_url: str | None = None   # where the port scan found the service
        self._scan_failed_at: float | None = None
        self._version = ""                   # of the service that answered last
        self._audio_backend = ""
        # Service state from the last health check: stopped | warming | ready | cold | failed | foreign.
        self.state = "stopped"
        self._active = 0                     # generations running now (stop refuses meanwhile)
        self._active_lock = threading.Lock()
        self._started_at: float | None = None
        self._stopped_at: float | None = None
        # The take being written now, for listening while it is generated (GET .../live).
        self._live: dict | None = None
        self._live_lock = threading.Lock()

    # ── HTTP ───────────────────────────────────────────────────────────────
    @property
    def url(self) -> str:
        if _config.ACE_MUSIC_URL_SET:
            return _config.ACE_MUSIC_URL.rstrip("/")
        return self._found_url or _config.ACE_MUSIC_URL.rstrip("/")

    def _client(self, timeout: float = 30.0, base: str | None = None) -> httpx.Client:
        return httpx.Client(base_url=base or self.url, timeout=timeout, transport=self.transport)

    @staticmethod
    def _json(resp: httpx.Response) -> Any:
        try:
            body = resp.json()
        except ValueError:
            body = None
        if resp.status_code >= 400:
            detail = body.get("error") if isinstance(body, dict) else resp.text[:300]
            error = GenerationFailed(f"ACE Music HTTP {resp.status_code}: {detail}")
            error.status = resp.status_code
            raise error
        if body is None:
            raise GenerationFailed(f"Unexpected ACE Music response: {resp.text[:300]}")
        return body

    def _identity_at(self, base: str, timeout: float) -> dict:
        with self._client(timeout, base) as c:
            data = self._json(c.get("/api/identity"))
        if not isinstance(data, dict) or data.get("service") != SERVICE_NAME:
            raise GeneratorUnavailable(f"{base} answers but is not ACE Music (set ace_music_url in config.json)")
        self._version = str(data.get("version") or "")
        return data

    def _identity(self, timeout: float = 1.5) -> dict:
        """Identify the service; without a configured URL, look on the ports it moves to.

        On Windows a connect to a closed localhost port takes about 2 s, so the other ports
        are tried in parallel, and after a scan that found nothing only the usual port is
        tried for SCAN_RETRY seconds."""
        try:
            return self._identity_at(self.url, timeout)
        except (httpx.HTTPError, GenerationFailed, GeneratorUnavailable):
            if _config.ACE_MUSIC_URL_SET:
                raise
        tried = self.url
        self._found_url = None
        now = self.clock()
        if self._scan_failed_at is not None and now - self._scan_failed_at < SCAN_RETRY:
            raise GeneratorUnavailable("ACE Music not running")
        host = httpx.URL(_config.DEFAULT_ACE_MUSIC_URL).host
        bases = [f"http://{host}:{port}" for port in PORT_RANGE if f"http://{host}:{port}" != tried]

        def probe(base: str) -> dict | None:
            try:
                return self._identity_at(base, 1.0)
            except (httpx.HTTPError, GenerationFailed, GeneratorUnavailable):
                return None

        with ThreadPoolExecutor(max_workers=len(bases)) as pool:
            answers = list(pool.map(probe, bases))
        for base, data in zip(bases, answers):   # the lowest port that answers
            if data is not None:
                self._found_url = base
                self._scan_failed_at = None
                return data
        self._scan_failed_at = now
        raise GeneratorUnavailable(f"ACE Music not running on ports {PORT_RANGE.start}-{PORT_RANGE.stop - 1}")

    def _readiness(self) -> str:
        with self._client(3.0) as c:
            info = self._json(c.get("/api/info"))
        if isinstance(info, dict):
            self._audio_backend = str(info.get("audio_backend") or "").lower()
        return str(info.get("readiness") or "") if isinstance(info, dict) else ""

    def _check_ready(self) -> None:
        """Raise GeneratorUnavailable with a readable reason unless the models are loaded."""
        try:
            self._identity()
            state = self._readiness()
        except GeneratorUnavailable as e:
            if "not ACE Music" in str(e):
                self.state = "foreign"
                raise
            self.state = "starting" if self._starting() else "stopped"
            raise GeneratorUnavailable(self._not_running()) from e
        except (httpx.HTTPError, GenerationFailed) as e:
            self.state = "starting" if self._starting() else "stopped"
            raise GeneratorUnavailable(self._not_running()) from e
        if self._stopped_at is not None and self.clock() - self._stopped_at < STOP_GRACE:
            self.state = "stopping"            # still answering while it shuts down
            raise GeneratorUnavailable("ACE Music is stopping")
        self._stopped_at = None
        self.state = state if state in ("ready", "warming", "cold", "failed") else "failed"
        if state == "ready":
            self._started_at = None
            return
        if state == "warming":
            raise GeneratorUnavailable("ACE Music is loading its models (1-4 min)")
        if state == "cold":
            raise GeneratorUnavailable("ACE Music is running but its models are not loaded (Start loads them)")
        if state == "failed":
            raise GeneratorUnavailable("ACE Music failed to load its models (see its log)")
        raise GeneratorUnavailable(f"ACE Music is not ready ({state or 'unknown state'})")

    def _not_running(self) -> str:
        if self._starting():
            return "ACE Music is starting (1-4 min)"
        where = self.url if _config.ACE_MUSIC_URL_SET else f"ports {PORT_RANGE.start}-{PORT_RANGE.stop - 1}"
        how = "press Start" if self.command() else "install it outside Musica1 (README: Generators)"
        return f"ACE Music not running ({where}): {how}, or run 'acemusic service start'"

    def _starting(self) -> bool:
        """Start was pressed and the service hasn't answered yet (it takes a while to bind)."""
        return self._started_at is not None and self.clock() - self._started_at < START_GRACE

    # ── Starting and stopping (GET /api/generators "controls") ──────────────
    @staticmethod
    def command() -> str | None:
        """The `acemusic` program: ace_music_cmd (a relative path is from the repo root), else
        PATH, else where its installer puts it. A configured program that isn't there falls
        through to the others, so a shared config.json can name the usual sibling folder."""
        configured = _config.ACE_MUSIC_CMD
        if configured:
            path = Path(configured)
            if not path.is_absolute() and ("/" in configured or "\\" in configured):
                # Lexical, like Windows and start_ace_music.bat: POSIX would resolve ".." physically.
                path = Path(os.path.normpath(_config.ROOT_DIR / path))
            if path.is_file():
                return str(path.resolve())
            found = shutil.which(configured)
            if found:
                return found
        found = shutil.which("acemusic")
        if found:
            return found
        home = Path(os.environ.get("USERPROFILE") or Path.home())
        for name in ("acemusic.exe", "acemusic"):
            candidate = home / ".local" / "bin" / name
            if candidate.is_file():
                return str(candidate)
        return None

    def controls(self) -> list[str]:
        """What the Generate panel may offer now: start (the program is installed, or the
        service waits for its models) and stop (it answers)."""
        out = []
        if self.state == "cold" or (self.state == "stopped" and self.command()):
            out.append("start")
        if self.state in ("ready", "warming", "cold", "failed"):
            out.append("stop")
        return out

    def start_command(self) -> list[str]:
        cmd = self.command()
        if not cmd:
            raise GeneratorUnavailable("The acemusic program was not found: install ACE Music "
                                       "(README: Generators) or set ace_music_cmd in config.json")
        args = [cmd, "service", "start"]
        if _config.ACE_MUSIC_MODELS:
            args += ["--models", _config.ACE_MUSIC_MODELS]
        if _config.ACE_MUSIC_OUT:
            args += ["--out", _config.ACE_MUSIC_OUT]
        if _config.ACE_MUSIC_URL_SET:
            port = httpx.URL(_config.ACE_MUSIC_URL).port
            if port:
                args += ["--port", str(port)]
        return args

    def start(self) -> str:
        """Load the models: wake a cold service, or launch `acemusic service start` in the
        background (it returns before the models are loaded; health then says warming)."""
        try:
            self._check_ready()
            return "ACE Music is already running"
        except GeneratorUnavailable:
            pass
        if self.state == "foreign":
            raise GeneratorUnavailable(f"{self.url} is another program, not ACE Music")
        if self.state == "cold":
            with self._client(10.0) as c:
                self._json(c.post("/api/model/wake", json={}))
            return "ACE Music is loading its models"
        if self.state in ("warming", "starting"):
            return "ACE Music is already starting"
        if self.state == "stopping":
            raise GeneratorBusy("ACE Music is still stopping: start it again in a few seconds")
        if self.state == "failed":
            raise GeneratorUnavailable("ACE Music failed to load its models: stop it, check its log, then start it")
        args = self.start_command()
        env = dict(os.environ)
        env.pop("VIRTUAL_ENV", None)            # never let Musica1's venv leak into ACE Music's Python
        if _config.ACE_MUSIC_LOW_VRAM:
            env.setdefault("ACEMUSIC_LOW_VRAM", "1")
        log_path = Path(_config.CACHE_DIR) / "ace_music_start.log"
        log_path.parent.mkdir(parents=True, exist_ok=True)
        flags = {}
        if sys.platform == "win32":
            flags["creationflags"] = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
        else:
            flags["start_new_session"] = True
        with open(log_path, "ab") as log:
            self._popen(args, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, env=env, **flags)
        self._started_at = self.clock()
        self._stopped_at = None
        self._scan_failed_at = None
        self.state = "starting"
        return "Starting ACE Music (1-4 min)"

    _popen = staticmethod(subprocess.Popen)   # tests replace it

    # ── Listening while it writes (GET /api/generators/ace_music/live[/pcm]) ─
    def _live_take(self, sid: str, **changes) -> None:
        with self._live_lock:
            for take in (self._live or {}).get("takes", []):
                if take["session"] == sid:
                    take.update(changes)

    def _live_now(self) -> dict | None:
        with self._live_lock:
            live = self._live
            if live and live["ended_at"] is not None and self.clock() - live["ended_at"] > LIVE_KEEP:
                self._live = live = None
            return {**live, "takes": [dict(t) for t in live["takes"]]} if live else None

    def live(self) -> dict:
        """The takes of the job running now, or that ended less than LIVE_KEEP s ago:
        {active, job_id, running, takes: [{session, take, end (samples so far), done}],
        count, sample_rate, channels}, or {active: false}."""
        live = self._live_now()
        if not live:
            return {"active": False}
        live.pop("ended_at", None)
        return {"active": True, **live}

    def live_pcm(self, start: int, end: int, session: str | None = None) -> bytes:
        """Samples start..end of one take of that job (default: the latest): 32-bit float,
        stereo interleaved, 48 kHz, as ACE Music's /pcm gives them (never past what exists)."""
        live = self._live_now()
        if not live or not live["takes"]:
            raise GeneratorBusy("Nothing is being written now")
        take = next((t for t in live["takes"] if t["session"] == session), None) if session else live["takes"][-1]
        if take is None:
            raise GeneratorBusy("That take isn't part of the job being written")
        end = min(end, take["end"])
        if not 0 <= start < end:
            return b""
        try:
            with self._client(15.0) as c:
                resp = c.get(f"/api/sessions/{take['session']}/pcm", params={"start": start, "end": end})
        except httpx.HTTPError as e:
            raise GeneratorUnavailable(f"ACE Music not reachable: {e}") from e
        if resp.status_code != 200:
            raise GeneratorUnavailable(f"ACE Music /pcm answered HTTP {resp.status_code}")
        return resp.content

    def stop(self) -> str:
        """Shut the service down, which frees all of its GPU memory."""
        with self._active_lock:
            if self._active:
                raise GeneratorBusy("ACE Music is generating: cancel the job first")
        try:
            self._identity()
        except (httpx.HTTPError, GenerationFailed, GeneratorUnavailable):
            self.state = "stopped"
            return "ACE Music is not running"
        try:
            with self._client(10.0) as c:
                self._json(c.post("/api/shutdown", json={}))
        except (httpx.HTTPError, GenerationFailed) as e:
            raise GeneratorUnavailable(f"ACE Music did not stop: {e}") from e
        self.state = "stopping"
        self._started_at = None
        self._stopped_at = self.clock()
        return "ACE Music is stopping; its GPU memory is free in a few seconds"

    # ── Discovery ──────────────────────────────────────────────────────────
    def available(self) -> tuple[bool, str]:
        try:
            self._check_ready()
        except GeneratorUnavailable as e:
            return False, str(e)
        return True, ""

    def params_schema(self) -> dict:
        return {
            "type": "object",
            "required": ["prompt"],
            "properties": {
                "prompt": {"type": "string", "title": "Prompt", "x-widget": "prompt",
                           "description": "Style, instruments, mood, voice, e.g. 'synth pop, bright female vocal'"},
                "lyrics": {"type": "string", "title": "Lyrics", "x-widget": "textarea",
                           "description": "Leave empty for an instrumental (section tags alone count as empty). "
                                          "Sections like [Verse 1 - Piano Only], [Chorus - Full Band]."},
                "duration": {"type": "number", "title": "Length (s)", "minimum": 10, "maximum": 600, "default": 60},
                "count": {"type": "integer", "title": "Takes", "minimum": 2, "maximum": MAX_VARIATIONS, "default": 2,
                          "x-modes": ["variations"]},
                "bpm": {"type": "integer", "title": "BPM", "minimum": 30, "maximum": 300, "x-project": "bpm"},
                "key": {"type": "string", "title": "Key", "x-project": "key"},
                "time_signature": {"type": "string", "title": "Time signature", "x-project": "timeSignature"},
                "seed": {"type": "integer", "title": "Seed (-1 random)", "default": -1, "x-advanced": True},
                "source_session": {"type": "string", "x-widget": "hidden", "x-modes": ["retake", "edit_part"],
                                   "description": "The ACE Music song to rewrite (a take's aceMusicSession)"},
                "keep_seconds": {"type": "number", "minimum": 1, "x-widget": "hidden", "x-modes": ["retake"],
                                 "description": "Seconds of the song kept; the rest is written again"},
                "part_start": {"type": "number", "minimum": 0, "x-widget": "hidden", "x-modes": ["edit_part"],
                               "description": "Where the edited part of the song starts (s)"},
                "part_end": {"type": "number", "minimum": 0, "x-widget": "hidden", "x-modes": ["edit_part"],
                             "description": "Where it ends (s); the same as part_start inserts music there"},
                "part_length": {"type": "number", "minimum": 0, "x-widget": "hidden", "x-modes": ["edit_part"],
                                "description": "Seconds of new music in its place: left out keeps the length, "
                                               "0 cuts the part out"},
                "source_clip": {"type": "string", "x-widget": "hidden", "x-modes": ["cover"],
                                "description": "Clip whose score the cover follows: its own (<stem>.abc), else "
                                               "SheetSage2's transcription (when set up in ACE Music)"},
                "write_score": {"type": "boolean", "title": "Score first", "default": True, "x-advanced": True,
                                "description": "Write an ABC score before the audio (keeps the song on its key "
                                               "and form; about 1 s slower)"},
            },
        }

    # ── Request handling ──────────────────────────────────────────────────
    def prepare(self, request: GenerationRequest) -> GenerationRequest:
        mode = request.mode
        check_mode(self, mode)
        p = dict(request.params)
        p.pop("count", None)
        unknown = sorted(set(p) - PARAMS)
        if unknown:
            raise GeneratorInputError(f"Unknown parameter(s) for {self.name}: {', '.join(unknown)}")
        if mode == "retake":
            return self._prepare_retake(request, p)
        if mode == "edit_part":
            return self._prepare_edit(request, p)
        prompt = str(p.get("prompt") or "").strip()
        if not prompt:
            raise GeneratorInputError("prompt is required")
        cover = self._cover_source(p) if mode == "cover" else None
        if cover:
            p.setdefault("duration", cover["duration"])

        duration = 60.0 if p.get("duration") in (None, "") else as_float(p["duration"], "duration")
        if not 10 <= duration <= 600:
            raise GeneratorInputError("duration must be 10..600 s")
        body: dict[str, Any] = {"caption": prompt, "duration": duration,
                                "abc": p.get("write_score") is not False}
        lyrics = str(p.get("lyrics") or "").strip()
        if lyrics:
            body["lyrics"] = lyrics
        if p.get("bpm") is not None:
            bpm = int(round(as_float(p["bpm"], "bpm")))
            if not 30 <= bpm <= 300:
                raise GeneratorInputError("bpm must be 30..300")
            body["bpm"] = bpm
        if p.get("key"):
            if analysis.parse_keyscale(str(p["key"])) is None:
                raise GeneratorInputError(f"key {p['key']!r} must look like 'A minor' or 'Eb major'")
            body["keyscale"] = str(p["key"])
        ts = time_signature_numerator(p.get("time_signature"))
        if ts:
            body["timesignature"] = int(ts)

        count = 1
        if mode == "variations":
            count = 2 if request.count is None else as_int(request.count, "count")
            if not 1 <= count <= MAX_VARIATIONS:
                raise GeneratorInputError(f"count must be 1..{MAX_VARIATIONS}")
        seed = -1 if p.get("seed") is None else as_int(p["seed"], "seed")   # 0 is a real seed
        if seed < 0 and count > 1:
            seed = random.randrange(0, 2**31 - count)   # takes are seed, seed+1, ...: known up front
        if seed >= 0:
            body["seed"] = seed
        if cover:
            # The model follows the score (tempo, key, metre, melody, chords) in a new style.
            if cover["score"] is not None:
                body["score"] = cover["score"]
            body.pop("bpm", None)
            body.pop("keyscale", None)
            body.pop("timesignature", None)
            if cover.get("lyrics") and "lyrics" not in body:
                body["lyrics"] = cover["lyrics"]

        self._check_ready()
        request.count = count
        meta = {"prompt": prompt}
        if cover:
            meta.update(coverOf=cover["clip"], coverScore="sheetsage2" if cover["source"] != "score" else "own")
        request.prepared = {"body": body, "meta": meta,
                            **({"transcribe": cover["wav"]} if cover and cover["source"] == "transcribe" else {})}
        return request

    # ── Covers of any clip (SheetSage2 in ACE Music) ──────────────────────────
    def sheetsage_ready(self, fresh: bool = False) -> bool:
        """Whether ACE Music has SheetSage2 set up (GET /api/cover). Cached: the answer
        takes ~1.8 s (ACE Music checks the SheetSage2 environment), and the listing asks often.
        No answer in time means a busy computer, not a missing SheetSage2: the cover stays on
        offer, and the cover request (`fresh`) or its transcription gives the real answer."""
        now = self.clock()
        cached = getattr(self, "_cover_status", None)
        if cached and not fresh and now - cached[0] < (COVER_READY_TTL if cached[1] else COVER_STATUS_TTL):
            return cached[1]
        ready = False
        try:
            with self._client(COVER_CHECK_TIMEOUT if fresh else COVER_STATUS_TIMEOUT) as c:
                data = self._json(c.get("/api/cover"))
            ready = bool(isinstance(data, dict) and data.get("ready"))
        except httpx.ReadTimeout:
            ready = True
        except (httpx.HTTPError, GenerationFailed):
            ready = False
        self._cover_status = (now, ready)
        return ready

    def features(self) -> dict:
        """coverAny: a cover can follow any clip (SheetSage2 transcribes it), not only a Flash song.
        editPart: this ACE Music can write one part of a song again."""
        ok, _ = self.available()
        return {"coverAny": bool(ok and self.sheetsage_ready()), "editPart": bool(ok and not self._no_edit())}

    def _no_edit(self) -> str:
        """Why the running ACE Music can't edit a part of a song, or ""."""
        if version_tuple(self._version) < EDIT_VERSION:
            return (f"Editing a part of a song needs ACE Music {'.'.join(map(str, EDIT_VERSION))} or later "
                    f"(this is {self._version or 'an unknown version'})")
        if self._audio_backend and self._audio_backend not in EDIT_AUDIO:
            return f"Editing a part of a song needs ACE Music's PyTorch or MLX audio (this is {self._audio_backend})"
        return ""

    def _transcribe(self, wav: Path, report: Any = None) -> str:
        """SheetSage2's score of a file, through ACE Music: upload it as a song, ask for its
        score, delete the upload again. Cached per file version under <cache>/scores/."""
        key = filecache.file_key(wav)
        cached = filecache.read_bytes("scores", key, ".abc")
        if cached:
            return cached.decode("utf-8", errors="replace")
        if report:
            report(0.0, "Transcribing the score (SheetSage2)")
        from urllib.parse import quote
        try:
            with self._client(120.0) as c:
                up = self._json(c.post("/api/library/upload", content=wav.read_bytes(),
                                       headers={"X-Filename": quote(wav.name)}))
            sid = up.get("id") if isinstance(up, dict) else None
            if not isinstance(sid, str) or not SESSION_ID.fullmatch(sid):
                raise GenerationFailed(f"ACE Music returned no song id for the upload: {str(up)[:200]}")
            try:
                with self._client(TRANSCRIBE_TIMEOUT) as c:
                    data = self._json(c.post(f"/api/sessions/{sid}/score", json={}))
            finally:
                try:  # the upload was only a vehicle for the score: keep ACE Music's library clean
                    with self._client(10.0) as c:
                        c.post("/api/library", json={"action": "delete_song", "id": sid})
                except httpx.HTTPError:
                    log.warning("could not delete the uploaded song %s from ACE Music", sid)
        except httpx.HTTPError as e:
            raise GenerationFailed(f"ACE Music not reachable while transcribing: {e}") from e
        except GenerationFailed as e:
            if getattr(e, "status", None) == 409:
                raise GenerationFailed("SheetSage2 is not set up in ACE Music (acemusic sheetsage2 <folder>; README)") from e
            raise
        abc_text = data.get("abc") if isinstance(data, dict) else None
        if not isinstance(abc_text, str) or "K:" not in abc_text:
            raise GenerationFailed("SheetSage2 returned no score")
        filecache.write_bytes("scores", key, ".abc", abc_text.encode("utf-8"))
        return abc_text

    def _cover_source(self, p: dict) -> dict:
        """The song a cover follows: the clip's file, with its own score next to it (<stem>.abc,
        a Flash take), else a SheetSage2 transcription (cached, or made when the job runs), its
        length, and its lyrics when ACE Music still has the song."""
        clip = str(p.get("source_clip") or "")
        if not clip:
            raise GeneratorInputError("A cover needs source_clip (the clip to cover)")
        wav = resolve_clip(clip)
        import soundfile as sf
        try:
            info = sf.info(str(wav))
        except Exception as e:  # noqa: BLE001
            raise GeneratorInputError(f"Can't read {clip}: {e}") from e
        seconds = info.frames / info.samplerate
        if seconds > 600:
            raise GeneratorInputError("A cover follows at most 10 minutes of audio")
        score_path = wav.with_suffix(".abc")
        score, source = None, "score"
        if score_path.is_file():
            score = score_path.read_text(encoding="utf-8", errors="replace")
        else:
            cached = filecache.read_bytes("scores", filecache.file_key(wav), ".abc")
            if cached:
                score, source = cached.decode("utf-8", errors="replace"), "sheetsage2"
            elif not self.sheetsage_ready(fresh=True):
                raise GeneratorInputError(
                    "This clip has no score of its own. To cover any clip, set up SheetSage2 in ACE Music "
                    "(acemusic sheetsage2 <folder>; README: Covers of any clip). Its weights are non-commercial "
                    "(CC BY-NC 4.0).")
            else:
                source = "transcribe"  # SheetSage2 runs in the job (it takes a while)
        if score is not None and len(score.encode("utf-8")) > 48_000:
            raise GeneratorInputError("The score is too long to send (ACE Music takes 64 kB requests)")
        out = {"clip": clip, "score": score, "source": source, "wav": str(wav),
               "duration": round(min(600.0, max(10.0, seconds)), 2)}
        sid = str(p.get("source_session") or "")
        if SESSION_ID.fullmatch(sid):
            try:
                with self._client(5.0) as c:
                    src = self._json(c.get(f"/api/sessions/{sid}"))
                lyrics = ((src or {}).get("options") or {}).get("lyrics")
                if isinstance(lyrics, str) and lyrics.strip():
                    out["lyrics"] = lyrics
            except (httpx.HTTPError, GenerationFailed):
                pass        # no lyrics then: the cover is an instrumental
        return out

    def _source_song(self, sid: str) -> dict:
        """A song of ACE Music's own library (GET /api/sessions/{id})."""
        if not SESSION_ID.fullmatch(sid):
            raise GeneratorInputError("source_session must be the id of a song ACE Music made")
        try:
            with self._client(10.0) as c:
                src = self._json(c.get(f"/api/sessions/{sid}"))
        except GenerationFailed as e:
            if getattr(e, "status", 0) in (400, 404):
                raise GeneratorInputError("ACE Music no longer has this song (deleted from its library?), "
                                          "so it can't rewrite it") from e
            raise GeneratorUnavailable(str(e)) from e
        except httpx.HTTPError as e:
            raise GeneratorUnavailable(f"ACE Music not reachable: {e}") from e
        return src if isinstance(src, dict) else {}

    def song_info(self, sid: str) -> dict:
        """The words of a song ACE Music made, for editing a part of it (GET .../song/{id})."""
        self._check_ready()
        src = self._source_song(sid)
        options = src.get("options") if isinstance(src.get("options"), dict) else {}
        text = {k: options.get(k) if isinstance(options.get(k), str) else "" for k in ("caption", "lyrics")}
        return {"session": sid, "status": str(src.get("status") or ""), "prompt": text["caption"],
                "lyrics": text["lyrics"]}

    def _prepare_edit(self, request: GenerationRequest, p: dict) -> GenerationRequest:
        """Write one part of a Flash song again, insert music or cut a part out; everything else
        stays the original's audio (ACE Music renders up to 0.64 s next to each join again)."""
        sid = str(p.get("source_session") or "")
        if not SESSION_ID.fullmatch(sid):
            raise GeneratorInputError("source_session must be the id of a song ACE Music made")
        if p.get("part_start") is None or p.get("part_end") is None:
            raise GeneratorInputError("part_start and part_end are required (the part to edit)")
        start, end = as_float(p["part_start"], "part_start"), as_float(p["part_end"], "part_end")
        length = None if p.get("part_length") is None else as_float(p["part_length"], "part_length")
        if start < 0 or end < start:
            raise GeneratorInputError("part_end must be after part_start")
        new = end - start if length is None else length
        cut = new == 0
        if cut and end - start < MIN_PART:
            raise GeneratorInputError(f"Cut out at least {MIN_PART:g} s, or give the length of the music to insert")
        if not cut and not MIN_PART <= new <= 300:
            raise GeneratorInputError(f"The new part must be {MIN_PART:g}..300 s long")
        if not cut and start < MIN_PART:
            raise GeneratorInputError("ACE Music needs music before a new part: start it later in the song "
                                      "(only cutting out works from the beginning)")
        seed = -1 if p.get("seed") is None else as_int(p["seed"], "seed")
        self._check_ready()
        reason = self._no_edit()
        if reason:
            raise GeneratorInputError(reason)
        src = self._source_song(sid)
        if src.get("status") != "complete":
            raise GeneratorInputError("Only a finished song can be edited (it was stopped, or is still being written)")
        options = src.get("options") if isinstance(src.get("options"), dict) else {}
        body: dict[str, Any] = {"seconds": round(start, 3), "until": round(end, 3),
                                "seed": seed if seed >= 0 else random.randrange(0, 2**31)}
        if length is not None:
            body["length"] = round(length, 3)
        # New words go to ACE Music only when they differ: any new text drops the song's score.
        lyrics, caption = str(p.get("lyrics") or "").strip(), str(p.get("prompt") or "").strip()
        if not cut and lyrics and lyrics != str(options.get("lyrics") or "").strip():
            body["lyrics"] = lyrics
        if not cut and caption and caption != str(options.get("caption") or "").strip():
            body["caption"] = caption
        request.count = 1
        prompt = body.get("caption") or str(options.get("caption") or "")
        request.prepared = {"retake": sid, "body": body, "source": options, "meta": {"prompt": prompt},
                            "edit": {"kind": "cut" if cut else "insert" if end == start else "rewrite",
                                     "start": start, "end": end, "length": new}}
        return request

    def _prepare_retake(self, request: GenerationRequest, p: dict) -> GenerationRequest:
        """Rewrite a Flash song from ``keep_seconds`` on: ACE Music keeps the beginning of its
        own song (``source_session``, recorded as the take's ``aceMusicSession``)."""
        sid = str(p.get("source_session") or "")
        if not SESSION_ID.fullmatch(sid):
            raise GeneratorInputError("source_session must be the id of a song ACE Music made")
        if p.get("keep_seconds") is None:
            raise GeneratorInputError("keep_seconds is required (where the rewrite starts)")
        keep = as_float(p["keep_seconds"], "keep_seconds")
        seed = -1 if p.get("seed") is None else as_int(p["seed"], "seed")
        self._check_ready()
        src = self._source_song(sid)
        status = src.get("status") if isinstance(src, dict) else None
        if status not in ("complete", "stopped", "paused"):
            raise GeneratorInputError("ACE Music is still writing that song: wait until it is finished")
        options = src.get("options") if isinstance(src.get("options"), dict) else {}
        duration = options.get("duration")
        duration = float(duration) if isinstance(duration, (int, float)) and not isinstance(duration, bool) else None
        if keep < 1 or (duration and keep > duration - 1):
            raise GeneratorInputError(f"keep_seconds must leave at least 1 s at each end"
                                      f"{f' of the {duration:.0f} s song' if duration else ''}")
        # ACE Music 0.3 requires a seed here (0.1 chose one itself): a random seed is drawn up front.
        body: dict[str, Any] = {"seconds": round(keep, 3), "seed": seed if seed >= 0 else random.randrange(0, 2**31)}
        request.count = 1
        request.prepared = {"retake": sid, "body": body, "source": options,
                            "meta": {"prompt": str(options.get("caption") or "")}}
        return request

    def run(self, request: GenerationRequest, ctx: Any) -> GenerationResult:
        with self._active_lock:
            self._active += 1
        try:
            if "retake" in request.prepared:
                return self._run_retake(request, ctx)
            return self._run(request, ctx)
        finally:
            with self._live_lock:   # kept for LIVE_KEEP s so a listener can fetch the rest
                if self._live and self._live.get("job_id") == getattr(ctx, "job_id", None):
                    self._live.update(running=False, ended_at=self.clock())
            with self._active_lock:
                self._active -= 1

    def _run(self, request: GenerationRequest, ctx: Any) -> GenerationResult:
        prep = request.prepared
        body = prep["body"]
        count = request.count
        report = ProgressReporter(ctx)
        if prep.get("transcribe"):   # a cover of a clip without a score: SheetSage2 first
            body = {**body, "score": self._transcribe(Path(prep["transcribe"]), report)}
            report.check_cancel()
        group = f"acemusic_{int(time.time())}_{body.get('seed', 0)}" if count > 1 else None
        items = []
        for i in range(count):
            take = f"Take {i + 1}/{count}: " if count > 1 else ""
            report(i / count, take + "Submitting")
            report.check_cancel()
            take_body = dict(body)
            if "seed" in body:
                take_body["seed"] = body["seed"] + i
            sid = self._submit(take_body)
            try:
                song = self._wait(sid, report, i, count, take, body["duration"])
            except GenerationCancelled:
                self._stop(sid)
                self._drain(sid, report)
                raise
            path = self._download(sid, prep["meta"]["prompt"])
            filename = rel(path)
            meta = self._meta(request.mode, prep["meta"]["prompt"], song, sid, take_body)
            if prep["meta"].get("coverOf"):
                meta["coverOf"] = prep["meta"]["coverOf"]
                meta["coverScore"] = prep["meta"].get("coverScore", "own")
            if group:
                meta.update(group=group, take=i + 1)
            midi = self._write_score(path, song, meta)
            analysis.set_generated(filename, generator=self.id, bpm=meta.get("bpm"), key=meta.get("key"))
            items.append({"filename": filename, "midi": midi, "meta": meta})
            publish_clip(filename, generator=self.id, midi=midi, group=group)
        report(1.0, "Done")
        return make_result(items, generator=self.id, mode=request.mode, group=group)

    def _run_retake(self, request: GenerationRequest, ctx: Any) -> GenerationResult:
        prep = request.prepared
        source_sid, source = prep["retake"], prep["source"]
        prompt = prep["meta"]["prompt"]
        edit = prep.get("edit")
        report = ProgressReporter(ctx)
        report(0.0, "Submitting")
        report.check_cancel()
        try:
            with self._client(60.0) as c:
                data = self._json(c.post(f"/api/sessions/{source_sid}/retake", json=prep["body"]))
        except httpx.HTTPError as e:
            raise GenerationFailed(f"ACE Music not reachable: {e}") from e
        sid = data.get("id") if isinstance(data, dict) else None
        if not isinstance(sid, str) or not sid:
            raise GenerationFailed(f"ACE Music returned no song id: {data!r}")
        duration = source.get("duration")
        duration = float(duration) if isinstance(duration, (int, float)) and not isinstance(duration, bool) else 60.0
        try:
            song = self._wait(sid, report, 0, 1, "Editing: " if edit else "Rewriting: ", duration)
        except GenerationCancelled:
            self._stop(sid)
            self._drain(sid, report)
            raise
        path = self._download(sid, f"edit {prompt or 'song'}" if edit else f"{prompt or 'song'} rewrite")
        filename = rel(path)
        planned = {k: source[k] for k in ("bpm", "keyscale", "timesignature") if source.get(k)}
        meta = self._meta(request.mode, prompt, song, sid, planned)
        if edit:
            real = {**edit, **song.get("fork_part", {})}   # rounded to 0.08 s by ACE Music
            meta.update(editOf=source_sid, editKind=edit["kind"],
                        editPart=[round(real["start"], 3), round(real["end"], 3)], editLength=round(real["length"], 3))
            if abs(edit["length"] - (edit["end"] - edit["start"])) > 0.01:
                song["abc"] = None   # it is still the original's score: later bars no longer match the audio
        else:
            meta.update(retakeOf=source_sid, keptSeconds=song.get("fork_cut") or prep["body"]["seconds"])
        midi = self._write_score(path, song, meta)
        analysis.set_generated(filename, generator=self.id, bpm=meta.get("bpm"), key=meta.get("key"))
        publish_clip(filename, generator=self.id, midi=midi)
        report(1.0, "Done")
        return make_result([{"filename": filename, "midi": midi, "meta": meta}], generator=self.id, mode=request.mode)

    @staticmethod
    def _write_score(wav: Path, song: dict, meta: dict) -> str | None:
        """Keep the score the model wrote next to the song (<stem>.abc) and as MIDI
        (<stem>.mid, at the planned tempo, cut to the song's length) for the MIDI viewer.
        Returns the MIDI path, or None. A score that can't be read never fails the take."""
        text = song.get("abc")
        if not isinstance(text, str) or not text.strip():
            return None
        abc_path = wav.with_suffix(".abc")
        try:
            _atomic_write(abc_path, text.encode("utf-8"))
            meta["score"] = rel(abc_path)
            data = abc.abc_to_midi(text, bpm=meta.get("bpm"), max_seconds=meta.get("duration"))
        except Exception:   # noqa: BLE001 - an odd score must not lose the song
            log.warning("could not convert the ACE Music score of %s", wav.name, exc_info=True)
            return None
        if not data:
            return None
        mid_path = wav.with_suffix(".mid")
        try:
            _atomic_write(mid_path, data)
        except OSError:
            log.warning("could not write %s", mid_path, exc_info=True)
            return None
        meta["midi"] = rel(mid_path)
        return meta["midi"]

    def _meta(self, mode: str, prompt: str, song: dict, sid: str, body: dict) -> dict:
        plan = song.get("metadata") or {}
        key = plan.get("keyscale") or body.get("keyscale")
        if analysis.parse_keyscale(key) is None:
            key = song.get("score_key") or key
        parsed = analysis.parse_keyscale(key)
        bpm = plan.get("bpm") or body.get("bpm")
        meta = {
            "generator": self.id, "mode": mode, "prompt": prompt,
            "seed": song.get("seed"),
            "bpm": bpm if isinstance(bpm, (int, float)) and not isinstance(bpm, bool) else None,
            "key": f"{parsed[0]} {parsed[1]}" if parsed else None,
            "timeSignature": as_beats(plan.get("timesignature")) or body.get("timesignature"),
            "duration": round(song["samples"] / SAMPLE_RATE, 3) if song.get("samples") else None,
            "aceMusicSession": sid,
        }
        if meta["bpm"]:
            meta["bpmSource"] = "generator"
        if meta["key"]:
            meta["keySource"] = "generator"
        return {k: v for k, v in meta.items() if v is not None}

    def _submit(self, body: dict) -> str:
        try:
            with self._client(60.0) as c:
                data = self._json(c.post("/api/sessions", json=body))
        except httpx.HTTPError as e:
            raise GenerationFailed(f"ACE Music not reachable: {e}") from e
        sid = data.get("id") if isinstance(data, dict) else None
        if not isinstance(sid, str) or not sid:
            raise GenerationFailed(f"ACE Music returned no song id: {data!r}")
        return sid

    def _wait(self, sid: str, report: ProgressReporter, i: int, count: int, take: str, duration: float) -> dict:
        """Follow one song's events until it ends; return what the job needs from them."""
        song: dict[str, Any] = {"metadata": None, "seed": None, "samples": None, "score_key": None, "abc": None}
        since = 0
        audio_end = 0
        stage = None
        error = None
        status = "queued"
        started = self.clock()
        failing_since = None
        job_id = getattr(report.ctx, "job_id", None)
        with self._live_lock:
            if not self._live or self._live["job_id"] != job_id:
                self._live = {"job_id": job_id, "running": True, "takes": [], "sample_rate": SAMPLE_RATE,
                              "channels": 2, "count": count, "ended_at": None}
            self._live["takes"].append({"session": sid, "take": i + 1, "end": 0, "done": False})
        with self._client(30.0) as c:
            while True:
                report.check_cancel()
                try:
                    page = self._json(c.get(f"/api/sessions/{sid}/events", params={"since": since}))
                    failing_since = None
                except (httpx.HTTPError, GenerationFailed) as e:
                    status_code = getattr(e, "status", 0)
                    if isinstance(e, GenerationFailed) and 400 <= status_code < 500:
                        raise GenerationFailed("ACE Music lost the song (was the service restarted?)") from e
                    now = self.clock()
                    failing_since = failing_since or now
                    if now - failing_since > POLL_ERROR_GRACE:
                        raise GenerationFailed(f"Lost connection to ACE Music: {e}") from e
                    report(report._last[0] if report._last else 0.0, take + "ACE Music is busy, still waiting...")
                    time.sleep(self.poll_seconds)
                    continue
                events = (page.get("events") or []) if isinstance(page, dict) else []
                status = str(page.get("status") or status) if isinstance(page, dict) else status
                for ev in events:
                    if not isinstance(ev, dict):
                        continue
                    since = max(since, int(ev.get("seq") or 0))
                    kind = ev.get("event")
                    if kind == "status":
                        if ev.get("seed") is not None:
                            song["seed"] = ev["seed"]
                        if ev.get("samples"):
                            song["samples"] = ev["samples"]
                    elif kind == "metadata" and isinstance(ev.get("metadata"), dict):
                        song["metadata"] = ev["metadata"]
                    elif kind == "lm_progress":
                        stage = ev.get("stage")
                    elif kind == "audio":
                        audio_end = max(audio_end, int(ev.get("end") or 0))
                        self._live_take(sid, end=audio_end)
                    elif kind == "fork":
                        cut = ev.get("seconds", ev.get("cut"))
                        if isinstance(cut, (int, float)) and not isinstance(cut, bool):
                            song["fork_cut"] = round(float(cut), 3)
                            part = {"start": cut, "end": ev.get("until"), "length": ev.get("length")}
                            if all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in part.values()):
                                song["fork_part"] = part
                    elif kind in ("abc", "abc_final") and isinstance(ev.get("text"), str):
                        # abc: the score so far (a retake sends only these), abc_final: finished
                        if kind == "abc_final" or not song.get("abc_final"):
                            song["abc"] = ev["text"]
                        if kind == "abc_final":
                            song["abc_final"] = True
                        song["score_key"] = score_key(song["abc"])
                    elif kind == "error":
                        error = ev.get("message")
                if len(events) >= PAGE:
                    continue   # more events are waiting: read them before deciding anything
                if status == "complete":
                    song["samples"] = song["samples"] or audio_end or None
                    self._live_take(sid, end=song["samples"] or audio_end, done=True)
                    return song
                if status == "failed":
                    raise GenerationFailed(f"ACE Music failed: {error or 'unknown error'}")
                if status == "stopped":
                    raise GenerationFailed("The song was stopped in ACE Music before it finished")
                if self.clock() - started > TASK_TIMEOUT:
                    self._stop(sid)
                    raise GenerationFailed(f"ACE Music did not finish the song within {TASK_TIMEOUT / 60:.0f} min")
                planned = (song["metadata"] or {}).get("duration") or duration
                frac, msg = song_progress(status, stage, audio_end, float(planned or duration))
                report((i + frac) / count, take + msg)
                time.sleep(self.poll_seconds)

    def _stop(self, sid: str) -> None:
        """Ask ACE Music to end the song (it keeps what it made in its own library)."""
        try:
            with self._client(10.0) as c:
                c.post(f"/api/sessions/{sid}/stop", json={})
        except Exception:  # cancelling must not fail on a gone service
            pass

    def _drain(self, sid: str, report: ProgressReporter) -> None:
        """Hold the GPU slot until the stopped song really ended (bounded)."""
        deadline = self.clock() + STOP_DRAIN_TIMEOUT
        try:
            with self._client(5.0) as c:
                while self.clock() < deadline:
                    try:
                        data = self._json(c.get(f"/api/sessions/{sid}"))
                    except (httpx.HTTPError, GenerationFailed):
                        return
                    if not isinstance(data, dict) or data.get("status") in TERMINAL | {"paused"}:
                        return
                    report(report._last[0] if report._last else 0.0, "Cancelling: waiting for ACE Music to stop")
                    time.sleep(self.poll_seconds)
        except Exception:
            return

    def _download(self, sid: str, label: str) -> Path:
        folder = output_dir("ACE-Music", "Songs")
        path = unique_path(folder, slug(label), ".wav")
        part = path.with_suffix(path.suffix + ".part")
        try:
            with self._client(300.0) as c, c.stream("GET", f"/api/sessions/{sid}/wav") as resp:
                if resp.status_code != 200:
                    raise GenerationFailed(f"Downloading the ACE Music song failed: HTTP {resp.status_code}")
                with open(part, "wb") as f:
                    for chunk in resp.iter_bytes():
                        f.write(chunk)
            part.replace(path)
        except httpx.HTTPError as e:
            raise GenerationFailed(f"Downloading the ACE Music song failed: {e}") from e
        finally:
            part.unlink(missing_ok=True)
        return path


def _atomic_write(path: Path, data: bytes) -> None:
    """Write via a dot-named temp file in the same folder (never listed), then replace."""
    tmp = path.with_name(f".{path.name}.part")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def version_tuple(text: str) -> tuple[int, ...]:
    """"0.4.1" -> (0, 4, 1); () when it isn't a version."""
    m = re.match(r"\d+(?:\.\d+)*", text or "")
    return tuple(int(x) for x in m.group(0).split(".")) if m else ()


def as_beats(value: Any) -> int | None:
    """Beats per bar from the plan (4 or "4"), else None."""
    try:
        beats = int(str(value).split("/")[0])
    except (TypeError, ValueError):
        return None
    return beats if 1 <= beats <= 32 else None


def score_key(abc: Any) -> str | None:
    """The ``K:`` field of an ABC score ("Am", "Bb"), or None."""
    if not isinstance(abc, str):
        return None
    for line in abc.splitlines():
        line = line.strip()
        if line.startswith("K:"):
            return line[2:].split("%")[0].strip() or None
    return None


def song_progress(status: str, stage: str | None, audio_end: int, duration: float) -> tuple[float, str]:
    """(fraction 0..1, message) of one song from its status, LM stage and audio so far."""
    if status in ("queued", "created"):
        return 0.0, "Queued in ACE Music"
    if status in ("pausing", "paused"):
        return 0.0, "Paused in ACE Music"
    if audio_end <= 0:
        return {"plan": 0.03, "abc": 0.08, "music": 0.12}.get(stage or "", 0.0), STAGES.get(stage or "", "Starting")
    seconds = audio_end / SAMPLE_RATE
    frac = min(seconds / max(duration, 1.0), 1.0)
    return 0.12 + 0.86 * frac, f"{seconds:.0f} of {duration:.0f} s"
