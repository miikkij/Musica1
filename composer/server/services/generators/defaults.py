"""Built-in generators, registered on first use of the registry."""
from __future__ import annotations


def register_defaults() -> None:
    from composer.server.services.generators import register
    from composer.server.services.generators.rc_gradio import RCGradioGenerator

    register(RCGradioGenerator())
