"""Path traversal and input validation tests (report §1 finding 2)."""
import pytest
from fastapi import HTTPException

from composer.server.services.paths import safe_join, validate_project_name
from composer.tests.conftest import create_test_wav


@pytest.fixture
def secret_files(tmp_generations, tmp_projects):
    # A file outside both data dirs that an attacker would want to read.
    (tmp_generations.parent / "config.json").write_text('{"secret": true}')
    create_test_wav(tmp_generations / "ok.wav", duration_s=0.5)
    (tmp_generations / "Loops").mkdir()
    create_test_wav(tmp_generations / "Loops" / "nested.wav", duration_s=0.5)


TRAVERSAL_URLS = [
    "/api/clips/..%5Cconfig.json",
    "/api/clips/..%2Fconfig.json",
    "/api/clips/%2E%2E%2Fconfig.json",
    "/api/clips/C:%5CWindows%5Cwin.ini",
    "/api/clips/C:/Windows/win.ini",
    "/api/clips/%2Fetc%2Fpasswd",
    "/api/clips/Loops%5C..%5C..%5Cconfig.json",
    "/api/clips/ok.wav%00.txt",
    "/api/clips/ok.wav:stream",
]


@pytest.mark.parametrize("url", TRAVERSAL_URLS)
def test_clip_traversal_rejected(client, secret_files, url):
    resp = client.get(url)
    assert resp.status_code in (400, 404), resp.text
    assert b"secret" not in resp.content


def test_nested_clip_served(client, secret_files):
    resp = client.get("/api/clips/Loops/nested.wav")
    assert resp.status_code == 200
    resp = client.get("/api/clips/Loops%2Fnested.wav")
    assert resp.status_code == 200


@pytest.mark.parametrize("route,extra", [
    ("/api/bpm", {}),
    ("/api/loop", {"repeat_count": 2}),
    ("/api/stretch", {"original_bpm": 120, "target_bpm": 140}),
])
@pytest.mark.parametrize("filename", ["../config.json", "..\\config.json", "C:\\Windows\\win.ini", "/etc/passwd"])
def test_post_routes_reject_traversal(client, secret_files, route, extra, filename):
    resp = client.post(route, json={"filename": filename, **extra})
    assert resp.status_code == 400


def test_export_rejects_traversal(client, secret_files):
    project = {"tracks": [{"clips": [{"filename": "../config.json", "startTime": 0}]}]}
    resp = client.post("/api/export", json=project)
    assert resp.status_code == 400


@pytest.mark.parametrize("name", ["..%5Cconfig", "..%2F..%2Fevil", "C:%5Cevil", ".hidden", "CON", "a" * 65, "x%00y"])
def test_project_get_rejects_bad_names(client, secret_files, name):
    resp = client.get(f"/api/project/{name}")
    assert resp.status_code in (400, 404)
    assert b"secret" not in resp.content


@pytest.mark.parametrize("name", ["..%5Cpwned", "..%2Fpwned", "C:%5Cpwned", ".pwned", "nul"])
def test_project_put_rejects_traversal(client, tmp_generations, tmp_projects, name):
    resp = client.put(f"/api/project/{name}", json={"tracks": []})
    # 405: an encoded "/" no longer matches the API route and falls through to the
    # static frontend mount (GET-only) when composer/dist exists. Never 2xx.
    assert resp.status_code in (400, 404, 405)
    assert not (tmp_projects.parent / "pwned.json").exists()


def test_project_put_requires_object(client, tmp_projects):
    assert client.put("/api/project/ok", json=[1, 2]).status_code == 422
    assert client.put("/api/project/ok", content=b"not json",
                      headers={"content-type": "application/json"}).status_code == 422


def test_project_put_size_limit(client, tmp_projects):
    big = {"blob": "x" * (5 * 1024 * 1024 + 10)}
    assert client.put("/api/project/big", json=big).status_code == 413


def test_project_put_keeps_unknown_fields(client, tmp_projects):
    body = {"version": 2, "tracks": [], "futureField": {"a": [1, 2]}, "name": "Ääni"}
    assert client.put("/api/project/My Song-1.v2", json=body).status_code == 200
    assert client.get("/api/project/My Song-1.v2").json() == body


def test_safe_join_unit(tmp_path):
    assert safe_join(tmp_path, "a/b.wav") == (tmp_path / "a" / "b.wav").resolve()
    assert safe_join(tmp_path, "a\\b.wav") == (tmp_path / "a" / "b.wav").resolve()
    for bad in ["", "..", "../x", "a/../../x", "/abs", "\\\\server\\share", "D:x", "a\x00b", ".", "./"]:
        with pytest.raises(HTTPException) as exc:
            safe_join(tmp_path, bad)
        assert exc.value.status_code == 400


def test_validate_project_name_unit():
    for ok in ["song", "My Song", "a-b_c.d", "Ääni"]:
        assert validate_project_name(ok) == ok
    for bad in ["", ".x", "x.", "a/b", "a\\b", "COM1", "aux.json", "a" * 65]:
        with pytest.raises(HTTPException):
            validate_project_name(bad)
