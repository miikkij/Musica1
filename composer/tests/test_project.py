

SAMPLE_PROJECT = {
    "bpm": 120,
    "tracks": [
        {"id": "1", "name": "Drums", "clips": []},
    ],
}


def test_list_projects_empty(client, tmp_projects):
    resp = client.get("/api/project")
    assert resp.status_code == 200
    assert resp.json() == []


def test_save_and_list_project(client, tmp_projects):
    resp = client.put("/api/project/mytrack", json=SAMPLE_PROJECT)
    assert resp.status_code == 200
    assert resp.json()["status"] == "saved"

    resp = client.get("/api/project")
    assert "mytrack" in resp.json()


def test_save_and_load_project(client, tmp_projects):
    client.put("/api/project/mytrack", json=SAMPLE_PROJECT)
    resp = client.get("/api/project/mytrack")
    assert resp.status_code == 200
    data = resp.json()
    assert data["bpm"] == 120
    assert len(data["tracks"]) == 1


def test_load_missing_project_returns_404(client):
    resp = client.get("/api/project/doesnotexist")
    assert resp.status_code == 404


def test_save_overwrites_existing_project(client, tmp_projects):
    client.put("/api/project/mytrack", json=SAMPLE_PROJECT)
    updated = {**SAMPLE_PROJECT, "bpm": 140}
    client.put("/api/project/mytrack", json=updated)
    resp = client.get("/api/project/mytrack")
    assert resp.json()["bpm"] == 140


def test_project_details_and_delete(client, tmp_projects):
    import os
    import time
    for name in ("old", "new"):
        assert client.put(f"/api/project/{name}", json={"version": 2, "tracks": []}).status_code == 200
    past = time.time() - 3600
    os.utime(tmp_projects / "old.json", (past, past))
    rows = client.get("/api/project?details=true").json()
    assert [r["name"] for r in rows] == ["new", "old"]  # newest first
    assert rows[1]["modified"] < rows[0]["modified"] and rows[0]["size"] > 0
    assert client.get("/api/project").json() == ["new", "old"]  # plain list unchanged (sorted names)

    assert client.delete("/api/project/old").json() == {"status": "deleted", "name": "old"}
    assert client.get("/api/project").json() == ["new"]
    assert client.delete("/api/project/old").status_code == 404
    assert client.delete("/api/project/..%5Cconfig").status_code in (400, 404, 422)
