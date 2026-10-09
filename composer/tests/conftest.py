import struct
import wave

import pytest
from fastapi.testclient import TestClient


def create_test_wav(path, duration_s=1.0, sample_rate=44100, value=0):
    """Create a minimal valid WAV file."""
    n_samples = int(duration_s * sample_rate)
    with wave.open(str(path), "w") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(sample_rate)
        f.writeframes(struct.pack(f"<{n_samples}h", *([value] * n_samples)))


@pytest.fixture
def tmp_generations(tmp_path, monkeypatch):
    """Patch GENERATIONS_DIR to a temp directory."""
    gen_dir = tmp_path / "generations"
    gen_dir.mkdir()

    import composer.server.config as config_module
    monkeypatch.setattr(config_module, "GENERATIONS_DIR", gen_dir)
    return gen_dir


@pytest.fixture
def tmp_projects(tmp_path, monkeypatch):
    """Patch PROJECTS_DIR to a temp directory."""
    proj_dir = tmp_path / "projects"
    proj_dir.mkdir()

    import composer.server.config as config_module
    monkeypatch.setattr(config_module, "PROJECTS_DIR", proj_dir)
    return proj_dir


@pytest.fixture
def client(tmp_generations, tmp_projects):
    from composer.server.app import app
    return TestClient(app, base_url="http://127.0.0.1")  # TrustedHostMiddleware: local names only


# ── Session 3: audio tools ──────────────────────────────────────────────────

def pytest_addoption(parser):
    parser.addoption("--run-slow", action="store_true", default=False,
                     help="run @pytest.mark.slow tests (real ML models, downloads, GPU)")


def pytest_collection_modifyitems(config, items):
    if config.getoption("--run-slow"):
        return
    skip = pytest.mark.skip(reason="slow: needs real models (use --run-slow)")
    for item in items:
        if "slow" in item.keywords:
            item.add_marker(skip)


@pytest.fixture(autouse=True)
def isolated_audio_tools(tmp_path, monkeypatch, request):
    """Keep caches in tmp, no background analysis, and no model downloads unless slow."""
    import composer.server.config as config_module
    from composer.server.services import analysis

    monkeypatch.setattr(config_module, "CACHE_DIR", tmp_path / "cache")
    monkeypatch.setattr(config_module, "AUTO_ANALYZE", False)
    if "slow" not in request.keywords:
        monkeypatch.setattr(analysis, "PREFER_BEAT_THIS", False)
    analysis._reset_for_tests()
    yield
    analysis._reset_for_tests()
