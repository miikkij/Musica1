"""POST /api/bounce: a range of a project spec rendered to Bounced/<name>.wav (unlimited, float)."""
import numpy as np
import soundfile as sf

from composer.server.services import events

SR = 44100


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(path), np.asarray(data, dtype=np.float32), SR, subtype="FLOAT")


def project(*clips, volume=1.0, pan=0.0):
    return {"masterVolume": 1, "tracks": [{"volume": volume, "pan": pan, "automation": [], "clips": list(clips)}]}


def test_bounce_writes_an_unlimited_float_clip_and_announces_it(client, tmp_generations):
    write(tmp_generations / "loud.wav", np.full((SR, 2), 0.9))
    seen = []
    events.add_listener(seen.append)
    try:
        clip = {"filename": "loud.wav", "startTime": 0, "offset": 0, "duration": 1, "loopCount": 2}
        r = client.post("/api/bounce", json={"project": project(clip, clip | {"startTime": 0}), "start": 0, "end": 2, "name": "Keys (bounced)"})
    finally:
        events.remove_listener(seen.append)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["filename"] == "Bounced/Keys _bounced.wav"
    assert body["duration"] == 2.0
    data, sr = sf.read(tmp_generations / body["filename"], dtype="float32", always_2d=True)
    info = sf.info(tmp_generations / body["filename"])
    assert info.subtype == "FLOAT" and sr == SR and len(data) == 2 * SR
    assert abs(data[SR // 2, 0] - 1.8) < 1e-5  # two clips summed, over 0 dBFS, not limited
    assert any(e["type"] == "clip_added" and e.get("source") == "bounce" for e in seen)
    # A second bounce with the same name never overwrites.
    r2 = client.post("/api/bounce", json={"project": project(clip), "start": 0, "end": 1, "name": "Keys (bounced)"})
    assert r2.json()["filename"] == "Bounced/Keys _bounced_2.wav"


def test_bounce_rejects_bad_ranges_and_missing_audio(client, tmp_generations):
    clip = {"filename": "gone.wav", "startTime": 0, "duration": 1}
    assert client.post("/api/bounce", json={"project": project(clip), "start": 0, "end": 1}).status_code == 422
    write(tmp_generations / "a.wav", np.zeros(SR))
    ok = {"filename": "a.wav", "startTime": 0, "duration": 1}
    assert client.post("/api/bounce", json={"project": project(ok), "start": 1, "end": 0.5}).status_code == 422
    assert client.post("/api/bounce", json={"project": {"no": "tracks"}, "start": 0, "end": 1}).status_code == 422
    assert client.post("/api/bounce", json={"project": project(ok), "start": 0, "end": 99999}).status_code == 422


def test_reference_tracks_are_never_rendered_and_loudness_measures_a_spec(client, tmp_generations):
    write(tmp_generations / "a.wav", 0.1 * np.sin(2 * np.pi * 440 * np.arange(2 * SR) / SR))
    clip = {"filename": "a.wav", "startTime": 0, "duration": 2}
    mix = {"masterVolume": 1, "tracks": [
        {"volume": 1, "clips": [clip]},
        {"volume": 1, "reference": True, "solo": True, "clips": [clip, clip]},  # ignored, even soloed
    ]}
    a = client.post("/api/loudness", json={"project": mix}).json()
    b = client.post("/api/loudness", json={"project": project(clip)}).json()
    assert a["lufs"] is not None and abs(a["lufs"] - b["lufs"]) < 0.01
    assert a["seconds"] == 2.0
    loud = client.post("/api/loudness", json={"project": project(clip, volume=1.0) | {"masterVolume": 2}}).json()
    assert abs(loud["lufs"] - b["lufs"] - 6.02) < 0.05
    assert client.post("/api/loudness", json={"project": project(clip), "start": 1, "end": 0.5}).status_code == 422
