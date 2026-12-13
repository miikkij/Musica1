"""POST /api/clips/import: the user's own audio into Imported/<name>.wav."""
import io
from unittest.mock import patch

import numpy as np
import soundfile as sf

from composer.server.services import events, importer


def wav_bytes(seconds=0.5, sr=48000, channels=2, fmt="WAV", subtype="PCM_16"):
    buf = io.BytesIO()
    data = np.full((int(seconds * sr), channels), 0.25, dtype=np.float32)
    sf.write(buf, data, sr, format=fmt, subtype=subtype)
    return buf.getvalue()


def test_import_stores_a_wav_and_announces_it(client, tmp_generations):
    seen = []
    with patch.object(events, "publish", side_effect=seen.append):
        resp = client.post("/api/clips/import?name=My%20Hum%20(take%201).flac",
                           content=wav_bytes(fmt="FLAC"), headers={"Content-Type": "audio/flac"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["filename"] == "Imported/My Hum _take 1.wav"
    info = sf.info(str(tmp_generations / body["filename"]))
    assert info.samplerate == 48000 and info.channels == 2 and info.subtype == "PCM_24"
    assert body["duration"] == 0.5
    assert seen[0]["type"] == "clip_added" and seen[0]["filename"] == body["filename"]
    # it is a normal library clip now
    assert body["filename"] in [c["filename"] for c in client.get("/api/clips").json()]


def test_import_never_overwrites(client, tmp_generations):
    names = [client.post("/api/clips/import?name=a.wav", content=wav_bytes()).json()["filename"] for _ in range(3)]
    assert names == ["Imported/a.wav", "Imported/a_2.wav", "Imported/a_3.wav"]


def test_names_cannot_escape_the_folder(client, tmp_generations):
    for name in ["../../evil.wav", "..\\..\\evil.wav", "C:\\x\\evil.wav", "/etc/evil.wav"]:
        resp = client.post(f"/api/clips/import?name={name}", content=wav_bytes())
        assert resp.status_code == 200
        assert resp.json()["filename"].startswith("Imported/evil")
    assert not (tmp_generations.parent / "evil.wav").exists()
    assert importer.safe_stem("...") == "audio"


def test_rejects_what_it_cannot_use(client, tmp_generations, monkeypatch):
    assert client.post("/api/clips/import?name=x.wav", content=b"").status_code == 422
    resp = client.post("/api/clips/import?name=x.txt", content=b"hello, not audio")
    assert resp.status_code == 422 and "audio file" in resp.json()["detail"]
    monkeypatch.setattr(importer, "MAX_IMPORT_SECONDS", 0.2)
    assert client.post("/api/clips/import?name=long.wav", content=wav_bytes()).status_code == 422
    monkeypatch.setattr(importer, "MAX_IMPORT_BYTES", 100)
    assert client.post("/api/clips/import?name=big.wav", content=wav_bytes()).status_code == 413
    assert not (tmp_generations / "Imported").exists() or not any((tmp_generations / "Imported").iterdir())


def test_length_is_checked_before_decoding(client, tmp_generations, monkeypatch):
    """A long compressed file is refused from its header, without decoding it."""
    monkeypatch.setattr(importer, "MAX_IMPORT_SECONDS", 0.2)
    decoded = []
    real_read = importer.sf.read
    monkeypatch.setattr(importer.sf, "read", lambda *a, **k: decoded.append(1) or real_read(*a, **k))
    resp = client.post("/api/clips/import?name=long.flac", content=wav_bytes(seconds=0.5, fmt="FLAC"))
    assert resp.status_code == 422 and "min long" in resp.json()["detail"]
    assert decoded == []


def test_concurrent_imports_of_one_name_never_overwrite_each_other(tmp_generations, monkeypatch):
    import threading
    real = importer.filecache.write_audio_atomic
    barrier = threading.Barrier(4)

    def slow_write(*a, **k):     # every import holds its name while the others look for one
        barrier.wait(timeout=5)
        return real(*a, **k)

    monkeypatch.setattr(importer.filecache, "write_audio_atomic", slow_write)
    names = []
    threads = [threading.Thread(target=lambda: names.append(
        importer.import_audio(tmp_generations, "same.wav", wav_bytes())["filename"])) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(names) == ["Imported/same.wav", "Imported/same_2.wav", "Imported/same_3.wav", "Imported/same_4.wav"]
    assert not list((tmp_generations / "Imported").glob(".*"))      # the name markers are gone


def test_windows_device_names_are_not_used(client, tmp_generations):
    for name in ["CON.wav", "nul.flac", "com1.wav", "AUX"]:
        filename = client.post(f"/api/clips/import?name={name}", content=wav_bytes()).json()["filename"]
        assert filename.endswith("_.wav"), filename
    assert importer.safe_stem("Conan.wav") == "Conan"
