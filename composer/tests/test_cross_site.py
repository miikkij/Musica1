"""Cross-site request guard (CSRF): other web sites can't make the browser change anything."""
import pytest

from composer.server.security import allowed, gradio_origins
from composer.tests.conftest import create_test_wav

EVIL = {"Origin": "https://evil.example", "Sec-Fetch-Site": "cross-site"}


def test_cross_site_posts_are_refused(client, tmp_generations):
    create_test_wav(tmp_generations / "a.wav")
    for method, url, kw in [
        ("post", "/api/clips/import?name=x.wav", {"content": b"RIFF"}),
        ("post", "/api/export", {"json": {"tracks": []}}),
        ("post", "/api/generate", {"json": {"generator": "rc_gradio", "mode": "loop", "params": {"prompt": "x"}}}),
        ("put", "/api/project/x", {"json": {"tracks": []}}),
        ("delete", "/api/clips/a.wav", {}),
        ("post", "/api/clips/favorite", {"json": {"filename": "a.wav", "favorite": True}}),
    ]:
        resp = getattr(client, method)(url, headers=EVIL, **kw)
        assert resp.status_code == 403, (method, url, resp.status_code)
    assert (tmp_generations / "a.wav").is_file()


def test_same_origin_and_non_browser_requests_pass(client, tmp_generations):
    create_test_wav(tmp_generations / "a.wav")
    body = {"filename": "a.wav", "favorite": True}
    assert client.post("/api/clips/favorite", json=body, headers={"Sec-Fetch-Site": "same-origin"}).status_code == 200
    assert client.post("/api/clips/favorite", json=body, headers={"Origin": "http://127.0.0.1"}).status_code == 200
    assert client.post("/api/clips/favorite", json=body).status_code == 200  # curl, scripts, tests
    # reading is never blocked
    assert client.get("/api/clips", headers=EVIL).status_code == 200


def test_gradio_may_only_send_to_composer(client, tmp_generations):
    (tmp_generations / "Loops").mkdir()
    create_test_wav(tmp_generations / "Loops" / "x.wav")
    gradio = {"Origin": "http://127.0.0.1:7860", "Sec-Fetch-Site": "same-site"}
    assert client.post("/api/clips/notify", json={"file": "Loops/x.wav"}, headers=gradio).status_code == 200
    assert client.post("/api/clips/import?name=x.wav", content=b"RIFF", headers=gradio).status_code == 403


@pytest.mark.parametrize("origin, site, ok", [
    (None, "same-origin", True), (None, "none", True), (None, None, True),
    ("http://127.0.0.1:8000", "same-site", True), ("http://localhost:8000", "cross-site", False),
    ("null", "cross-site", False), ("https://evil.example", None, False),
])
def test_rule(origin, site, ok):
    assert allowed("POST", "/api/export", "127.0.0.1:8000", origin, site, gradio_origins("http://127.0.0.1:7860")) is ok
    assert allowed("GET", "/api/export", "127.0.0.1:8000", origin, site, set()) is True


def test_gradio_origins_cover_both_loopback_names():
    assert gradio_origins("http://127.0.0.1:7860/") == {"http://127.0.0.1:7860", "http://localhost:7860"}
