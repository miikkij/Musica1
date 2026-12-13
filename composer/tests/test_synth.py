"""MIDI clips: notes rendered by services/synth.py, cached under MIDI/ (not listed)."""
import numpy as np
import soundfile as sf

from composer.server.services import synth

SR = 44100


def test_render_is_deterministic_band_limited_and_placed(client, tmp_generations):
    notes = [{"pitch": 69, "start": 0.5, "duration": 0.5, "velocity": 100}, {"pitch": 81, "start": 1.0, "duration": 0.25}]
    a = synth.render(synth.clean_notes(notes), "piano", 2.0)
    b = synth.render(synth.clean_notes(notes), "piano", 2.0)
    assert a.shape == (2 * SR, 2) and np.array_equal(a, b)
    assert np.abs(a[: int(0.49 * SR)]).max() == 0          # silence before the first note
    assert np.abs(a[int(0.6 * SR):int(0.9 * SR)]).max() > 0.01
    # A 440 Hz note: the spectrum peaks at 440 Hz.
    seg = a[int(0.55 * SR):int(0.95 * SR), 0]
    spec = np.abs(np.fft.rfft(seg * np.hanning(len(seg))))
    assert abs(np.argmax(spec) * SR / len(seg) - 440) < 5
    for inst in synth.INSTRUMENTS:
        assert np.isfinite(synth.render(synth.clean_notes(notes), inst, 2.0)).all()


def test_route_renders_once_then_reuses_and_the_library_skips_midi(client, tmp_generations):
    body = {"notes": [{"pitch": 60, "start": 0, "duration": 1, "velocity": 90}], "instrument": "epiano", "length": 2}
    r1 = client.post("/api/midi/render", json=body).json()
    assert r1["filename"].startswith("MIDI/epiano-") and r1["cached"] is False and r1["duration"] == 2.0
    assert sf.info(tmp_generations / r1["filename"]).subtype == "FLOAT"
    r2 = client.post("/api/midi/render", json=body).json()
    assert r2 == {**r1, "cached": True}
    assert client.get(f"/api/clips/{r1['filename']}").status_code == 200   # served to the clip
    assert all(not c["filename"].startswith("MIDI/") for c in client.get("/api/clips").json())
    assert client.get("/api/midi/instruments").json() == list(synth.INSTRUMENTS)


def test_bad_input_is_422(client):
    assert client.post("/api/midi/render", json={"notes": [], "instrument": "kazoo", "length": 2}).status_code == 422
    assert client.post("/api/midi/render", json={"notes": [], "instrument": "piano", "length": 9999}).status_code == 422
    assert client.post("/api/midi/render", json={"notes": "x", "instrument": "piano", "length": 2}).status_code == 422
    # Junk notes are dropped, not fatal.
    assert synth.clean_notes([{"pitch": 200, "start": 0, "duration": 1}, {"pitch": 60, "start": -1, "duration": 1}, "x"]) == []
