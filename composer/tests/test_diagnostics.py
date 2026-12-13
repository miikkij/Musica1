"""Logging and diagnostics: log file, report, page errors, listener errors."""
import logging

from composer.server import config
from composer.server.services import diagnostics, events


def test_report_has_version_paths_packages_and_generators(client):
    body = client.get("/api/diagnostics").json()
    assert body["version"]
    assert body["paths"]["generations"] == str(config.GENERATIONS_DIR)
    assert body["paths"]["log"].endswith("composer.log")
    assert "fastapi" in body["packages"] and body["packages"]["fastapi"]
    assert isinstance(body["generators"], list)
    assert {"id", "available", "reason"} <= set(body["generators"][0])
    assert isinstance(body["log_tail"], list)


def test_client_errors_are_logged(client, caplog):
    with caplog.at_level(logging.ERROR, logger="musica1.page"):
        r = client.post("/api/diagnostics/client-error", json={
            "message": "TypeError: x is undefined", "source": "main.js:12", "stack": "at f", "kind": "unhandledrejection"})
    assert r.status_code == 204
    assert "unhandledrejection: TypeError: x is undefined (main.js:12)" in caplog.text
    assert client.post("/api/diagnostics/client-error", json={"message": "x" * 3000}).status_code == 422
    assert client.post("/api/diagnostics/client-error", json={"message": "m", "kind": "other"}).status_code == 422


def test_log_file_rotates_under_the_cache_and_is_tailed():
    root = logging.getLogger()
    saved = (root.handlers[:], root.level, getattr(root, "_musica1_configured", False))
    root._musica1_configured = False
    try:
        path = diagnostics.configure_logging()
        assert path == config.CACHE_DIR / "logs" / "composer.log"
        logging.getLogger("musica1.test").info("hello from the test")
        for h in root.handlers:
            h.flush()
        assert any("hello from the test" in line for line in diagnostics.tail(10))
        assert logging.getLogger("uvicorn.access").level == logging.WARNING
    finally:
        for h in root.handlers[:]:
            if h not in saved[0]:
                root.removeHandler(h)
                h.close()
        root.setLevel(saved[1])
        root._musica1_configured = saved[2]


def test_a_failing_listener_is_logged_not_swallowed(caplog):
    def broken(event):
        raise RuntimeError("boom")
    events.add_listener(broken)
    try:
        with caplog.at_level(logging.ERROR):
            events.publish({"type": "test_event"})
        assert "failed on test_event" in caplog.text
        assert "boom" in caplog.text
    finally:
        events.remove_listener(broken)
