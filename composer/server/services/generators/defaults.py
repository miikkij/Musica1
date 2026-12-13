"""Built-in generators, registered on first use of the registry.

Order matters: for a capability, the first available generator in this order
is the one the timeline AI actions use (model/regionai.js actionStates).
"""
from __future__ import annotations


def register_defaults() -> None:
    from composer.server.services.generators import register
    from composer.server.services.generators.ace_music import AceMusicGenerator
    from composer.server.services.generators.ace_step import AceStepGenerator
    from composer.server.services.generators.rc_gradio import RCGradioGenerator

    register(RCGradioGenerator())
    register(AceMusicGenerator())   # songs: faster than ACE-Step and follows tempo/key/metre
    register(AceStepGenerator())
