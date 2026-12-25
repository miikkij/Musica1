"""Generator abstraction: one interface for every audio-generation backend.

A generator is a small adapter object (RC Gradio, ACE-Step, SA3, ...) that the
registry in ``generators/__init__.py`` lists at ``GET /api/generators`` and
``POST /api/generate`` runs as a job. Generators never write into the repo:
outputs land under the generations root (contract 1) and are returned as
POSIX paths relative to it.

Lifecycle of one request:

1. ``prepare(request)`` runs synchronously in the route. It validates and
   normalises the parameters and may contact the backend. Raise
   ``GeneratorInputError`` (HTTP 422) or ``GeneratorUnavailable`` (HTTP 502).
2. ``run(request, ctx)`` runs in a job thread. It reports progress through
   ``ctx.progress(p, msg)``, checks ``ctx.cancelled()`` and returns a
   ``GenerationResult``. Raise ``GenerationFailed`` for a clean error message.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol, TypedDict, runtime_checkable

# Every capability a generator can advertise. The UI filters modes by these.
CAPABILITIES = frozenset({
    "loop",          # tempo-synced loop (bars, BPM, key)
    "oneshot",       # single hit / note
    "variations",    # N takes of the same prompt
    "song",          # full arrangement with optional lyrics
    "repaint",       # regenerate a time range of existing audio
    "extend",        # continue existing audio past its end
    "add_part",      # add an instrument over existing audio (ACE "lego")
    "extract_stem",  # isolate one instrument from existing audio
    "init_audio",    # style transfer from an init clip
    "retake",        # rewrite a song the generator made, from a point on (ACE Music)
    "edit_part",     # write one part of such a song again, insert music or cut a part out (ACE Music)
    "cover",         # a new song following another one's score in another style (ACE Music)
})


class GeneratorError(Exception):
    """Base class for generator errors."""


class GeneratorInputError(GeneratorError):
    """The request is invalid for this generator (HTTP 422)."""


class GeneratorUnavailable(GeneratorError):
    """The backend can't be reached or isn't installed (HTTP 502)."""


class GeneratorBusy(GeneratorError):
    """The backend can't do that now, e.g. stop while it generates (HTTP 409)."""


class GenerationFailed(GeneratorError):
    """The backend accepted the request but generation failed (job error)."""


class GenerationCancelled(GeneratorError):
    """The job was cancelled while the backend was working."""


@dataclass
class GenerationRequest:
    mode: str
    params: dict[str, Any] = field(default_factory=dict)
    count: int = 1
    # Filled by prepare(): backend-ready values the job thread needs.
    prepared: dict[str, Any] = field(default_factory=dict)


class GeneratedItem(TypedDict, total=False):
    filename: str           # contract-1 relative path of the WAV
    midi: str | None        # relative path of a sibling .mid, if any
    meta: dict[str, Any]    # e.g. seed, prompt, bpm, key; becomes clip meta


class GenerationResult(TypedDict, total=False):
    files: list[str]            # every generated WAV, in order
    midi: str | None            # MIDI of the first file (single-file convenience)
    items: list[GeneratedItem]  # one entry per file
    meta: dict[str, Any]        # request-level info: generator, mode, group id...


@runtime_checkable
class Generator(Protocol):
    id: str
    name: str
    capabilities: frozenset[str]

    def available(self) -> tuple[bool, str]:
        """(True, "") when usable now, else (False, human-readable reason). Must be fast."""

    def params_schema(self) -> dict:
        """JSON schema of the parameters, for the Generate panel.

        Properties may carry UI hints: ``x-modes`` (modes the field applies to,
        default all), ``x-advanced`` (hide behind "More"), ``x-project``
        (filled from the project: "bpm", "key", "timeSignature"), ``x-widget``
        ("textarea").
        """

    def prepare(self, request: GenerationRequest) -> GenerationRequest:
        """Validate synchronously; raise GeneratorInputError / GeneratorUnavailable."""

    def run(self, request: GenerationRequest, ctx: Any) -> GenerationResult:
        """Generate in a job thread; ``ctx`` is a jobs.JobContext."""


def make_result(items: list[GeneratedItem], **meta: Any) -> GenerationResult:
    return {
        "files": [i["filename"] for i in items],
        "midi": items[0].get("midi") if items else None,
        "items": items,
        "meta": meta,
    }


def check_mode(gen: Generator, mode: str) -> None:
    if mode not in gen.capabilities:
        raise GeneratorInputError(
            f"{gen.name} can't do '{mode}'; it supports: {', '.join(sorted(gen.capabilities))}"
        )
