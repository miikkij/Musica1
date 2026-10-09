"""Built-in generators, registered on first use of the registry.

Order matters: for a capability, the first available generator wins
(``generators.find_capable``).
"""
from __future__ import annotations


def register_defaults() -> None:
    from composer.server.services.generators import register
    from composer.server.services.generators.ace_step import AceStepGenerator
    from composer.server.services.generators.rc_gradio import RCGradioGenerator

    register(RCGradioGenerator())
    register(AceStepGenerator())
