"""Review fixes: Host header check, notify with odd names, dead helpers, setup summary."""
import importlib.util
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from composer.tests.conftest import create_test_wav

ROOT = Path(__file__).resolve().parents[2]


# ── TrustedHostMiddleware ───────────────────────────────────────────────────

@pytest.mark.parametrize("host", ["127.0.0.1:8000", "localhost:8000", "localhost", "127.0.0.1"])
def test_local_hosts_are_accepted(tmp_generations, tmp_projects, host):
    from composer.server.app import app
    assert TestClient(app).get("/api/health", headers={"host": host}).status_code == 200


def test_health_reports_the_pyproject_version(tmp_generations, tmp_projects):
    import json
    import re
    from composer.server.app import app
    body = TestClient(app, base_url="http://127.0.0.1").get("/api/health").json()
    py = re.search(r'^version = "([^"]+)"', (ROOT / "pyproject.toml").read_text(encoding="utf-8"), re.M).group(1)
    assert body["status"] == "ok"
    assert body["version"] == py
    assert body["version"] == json.loads((ROOT / "composer" / "package.json").read_text(encoding="utf-8"))["version"]
    assert isinstance(body["build"], str)


@pytest.mark.parametrize("host", ["evil.example", "evil.example:8000", "192.168.1.5:8000"])
def test_other_hosts_are_rejected(tmp_generations, tmp_projects, host):
    """DNS rebinding: a page on another name must not reach the local API."""
    from composer.server.app import app
    assert TestClient(app).get("/api/health", headers={"host": host}).status_code == 400


# ── Send to Composer with odd names ─────────────────────────────────────────

@pytest.mark.parametrize("name", ["a:b.wav", "Loops/a:b.wav", "C:\\Temp\\gradio\\x\\a:b.wav", "file.wav:stream"])
def test_notify_with_colon_is_404_not_500(client, tmp_generations, name):
    create_test_wav(tmp_generations / "real.wav", duration_s=0.2)
    resp = client.post("/api/clips/notify", json={"file": name})
    assert resp.status_code == 404, resp.text


# ── Dead helpers are gone ───────────────────────────────────────────────────

def test_dead_helpers_removed():
    from composer.server.services import generators, gradio_proxy, jobs
    assert not hasattr(gradio_proxy, "generate_audio")
    assert not hasattr(jobs, "gpu_lock")
    assert not hasattr(generators, "find_capable")


# ── setup_musica1.py summary ────────────────────────────────────────────────

def _load_setup():
    spec = importlib.util.spec_from_file_location("setup_musica1", ROOT / "setup_musica1.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_setup_summary_reads_the_node_result(capsys):
    setup = _load_setup()
    setup.print_summary({"Python": True, "uv": True, "Node.js & npm": True, "Models": False})
    out = capsys.readouterr().out
    assert "Almost there" in out and "prerequisites are missing" not in out


# ── Node.js version (Vite 8 / Vitest 5 need 22.12+) ─────────────────────────

@pytest.mark.parametrize("version, ok", [("v20.11.0", False), ("v22.11.0", False), ("v22.12.0", True), ("v24.1.0", True)])
def test_setup_fails_on_old_node(monkeypatch, capsys, version, ok):
    setup = _load_setup()
    monkeypatch.setattr(setup, "run", lambda cmd: (True, version if cmd[0] == "node" else "10.9.0"))
    assert setup.check_node() is ok
    out = capsys.readouterr().out
    if not ok:
        assert "22.12" in out and "too old" in out.lower()


@pytest.mark.parametrize("version, code", [("20.11.0", 1), ("22.11.9", 1), ("22.12.0", 0), ("23.0.0", 0)])
def test_start_bat_node_check_script(version, code):
    import shutil
    import subprocess
    node = shutil.which("node")
    if not node:
        pytest.skip("node not on PATH")
    script = ROOT / "composer" / "scripts" / "check-node.mjs"
    proc = subprocess.run([node, str(script), version], capture_output=True, text=True)
    assert proc.returncode == code, proc.stdout + proc.stderr
    if code:
        assert "22.12" in proc.stdout + proc.stderr


def test_start_bat_runs_the_node_check():
    bat = (ROOT / "start.bat").read_text(encoding="utf-8")
    assert "check-node.mjs" in bat
