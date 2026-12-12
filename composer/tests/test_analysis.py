"""Clip analysis: tempo, loop-length prior, key, loudness, cache, routes, background worker."""
import os
import threading

import numpy as np
import pytest
import soundfile as sf

from composer.server.services import analysis, events, jobs
from composer.tests.conftest import create_click_track_wav

SR = 22050


def write(path, audio, sr=SR):
    path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(path), audio, sr)
    return path


def tone(freq, seconds, sr=SR, harmonics=4):
    t = np.arange(int(seconds * sr)) / sr
    out = sum(np.sin(2 * np.pi * freq * h * t) / h for h in range(1, harmonics + 1))
    env = np.minimum(1, np.minimum(t / 0.01, (seconds - t) / 0.05))
    return (out * env).astype(np.float32)


def chord_progression(chords, seconds_each=1.0):
    """chords: lists of MIDI notes; additive tones so chroma sees real partials."""
    parts = []
    for notes in chords:
        parts.append(sum(tone(440 * 2 ** ((n - 69) / 12), seconds_each) for n in notes) / len(notes) * 0.5)
    return np.concatenate(parts * 2)


# ── Pure helpers ────────────────────────────────────────────────────────────

def test_tempo_from_regular_and_jittered_beats():
    beats = np.arange(16) * 0.5
    assert analysis.tempo_from_beats(beats) == 120.0
    rng = np.random.default_rng(0)
    jittered = beats + rng.normal(0, 0.01, len(beats))  # 20 ms frame noise
    assert analysis.tempo_from_beats(jittered) == 120.0
    assert analysis.tempo_from_beats(np.arange(8) * 0.6) == 100.0
    assert analysis.tempo_from_beats([0.0, 0.5]) is None


def test_loop_candidates_need_an_exact_integer_fit():
    assert analysis.loop_tempo_candidates(15.0) == [128.0]   # 8 bars
    assert analysis.loop_tempo_candidates(8.0) == [120.0]    # 4 bars
    assert analysis.loop_tempo_candidates(7.5) == [128.0]
    assert analysis.loop_tempo_candidates(13.7) == []        # 140.15 / 70.07: not loops
    assert analysis.loop_tempo_candidates(0) == []


@pytest.mark.parametrize("raw,duration,expected", [
    (64.0, 15.0, (128.0, "beats+loop")),    # half time
    (231.0, 8.0, (120.0, "beats+loop")),    # double time
    (86.0, 15.0, (128.0, "beats+loop")),    # triplet feel
    (None, 8.0, (120.0, "loop")),           # pad without beats
    (100.0, 15.0, (100.0, "beats")),        # tracker disagrees: keep it
    (140.0, 10.0, (140.0, "beats")),        # 10 s is 96 BPM x 4 bars, but 140 x 2/3 is 2.8 % off
    (100.0, 13.7, (100.0, "beats")),
    (None, 13.7, (None, None)),
])
def test_refine_tempo(raw, duration, expected):
    assert analysis.refine_tempo(raw, duration) == expected


def test_key_from_chroma_profiles():
    major = np.roll(analysis.KK_MAJOR, 2)  # D major profile itself
    assert analysis.key_from_chroma(major)[:2] == ("D", "major")
    minor = np.roll(analysis.KK_MINOR, 9)
    key, scale, conf = analysis.key_from_chroma(minor)
    assert (key, scale) == ("A", "minor") and conf == pytest.approx(1.0)
    assert analysis.key_from_chroma(np.zeros(12)) == ("C", "major", 0.0)


# ── Audio fixtures ──────────────────────────────────────────────────────────

@pytest.mark.parametrize("chords,expected", [
    ([[57, 60, 64], [62, 65, 69], [64, 67, 71], [57, 60, 64]], ("A", "minor")),   # Am Dm Em Am
    ([[50, 54, 57], [55, 59, 62], [57, 61, 64], [50, 54, 57]], ("D", "major")),   # D G A D
    ([[53, 56, 60], [58, 61, 65], [60, 64, 67], [53, 56, 60]], ("F", "minor")),   # Fm Bbm C Fm
])
def test_detect_key_on_synth_progressions(chords, expected):
    key, scale, conf = analysis.detect_key(chord_progression(chords), SR)
    assert (key, scale) == expected
    assert conf > 0.5


def test_lufs_and_peak_of_a_sine(tmp_path):
    t = np.arange(SR * 3) / SR
    sine = (0.1 * np.sin(2 * np.pi * 997 * t)).astype(np.float32)
    assert analysis.integrated_lufs(sine, SR) == pytest.approx(-23.0, abs=0.3)  # full-scale sine is -3.01 LUFS
    assert analysis.peak_db(sine) == pytest.approx(-20.0, abs=0.05)
    assert analysis.integrated_lufs(sine[: SR // 10], SR) is None              # under the 400 ms gate
    assert analysis.peak_db(np.zeros(10, dtype=np.float32)) is None


def test_analyze_click_loop_and_cache(tmp_generations, monkeypatch):
    path = tmp_generations / "Loops" / "click.wav"
    path.parent.mkdir()
    create_click_track_wav(path, bpm=120.0, duration_s=8.0)
    result = analysis.analyze(path)
    assert result["bpm"] == 120.0 and result["bpm_source"] in ("beats", "beats+loop")
    assert result["engines"]["beats"] == "librosa"  # beat_this disabled in unit tests
    assert len(result["beats"]) >= 12 and result["downbeats"] == result["beats"][::4]
    assert result["duration"] == pytest.approx(8.0)
    assert set(result) >= {"bpm", "beats", "downbeats", "key", "scale", "key_confidence", "lufs", "peak_db", "duration"}

    # second call is served from the JSON cache
    monkeypatch.setattr(analysis, "detect_key", lambda *a: (_ for _ in ()).throw(AssertionError("not cached")))
    assert analysis.analyze(path) == result
    # touching the file invalidates the cache entry
    st = path.stat()
    os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns + 10_000_000))
    with pytest.raises(AssertionError, match="not cached"):
        analysis.analyze(path)


def test_one_shot_has_no_tempo(tmp_generations):
    path = write(tmp_generations / "One_Shots" / "hit.wav", tone(220, 1.0))
    result = analysis.analyze(path)
    assert result["bpm"] is None and result["beats"] == [] and result["engines"]["beats"] is None
    assert result["key"] is not None


def test_non_loop_click_keeps_tracker_tempo(tmp_generations):
    path = tmp_generations / "free.wav"
    create_click_track_wav(path, bpm=100.0, duration_s=7.3)
    result = analysis.analyze(path)
    assert result["bpm"] == pytest.approx(100.0, abs=1.5) and result["bpm_source"] == "beats"


# ── Routes ──────────────────────────────────────────────────────────────────

@pytest.fixture
def clip(tmp_generations):
    path = tmp_generations / "Loops" / "loop.wav"
    path.parent.mkdir()
    create_click_track_wav(path, bpm=120.0, duration_s=8.0)
    return "Loops/loop.wav"


def test_analyze_route_sync_then_cached(client, clip):
    first = client.post("/api/analyze", json={"filename": clip})
    assert first.status_code == 200
    body = first.json()
    assert body["status"] == "done" and body["filename"] == clip and body["analysis"]["bpm"] == 120.0
    again = client.post("/api/analyze", json={"filename": clip}).json()
    assert again["analysis"] == body["analysis"]


def test_analyze_route_long_clip_is_a_job(client, clip, monkeypatch):
    monkeypatch.setattr(analysis, "SYNC_MAX_SECONDS", 1.0)
    resp = client.post("/api/analyze", json={"filename": clip, "force": True})
    assert resp.status_code == 202
    job = resp.json()["job"]
    assert job["kind"] == "analyze"
    done = jobs.wait(job["id"], 30)
    assert done.state == "done", done.error
    assert done.result["filename"] == clip and done.result["analysis"]["bpm"] == 120.0


@pytest.mark.parametrize("name,status", [("missing.wav", 404), ("../config.json", 400), ("C:\\Windows\\win.ini", 400)])
def test_analyze_route_rejects_bad_paths(client, tmp_generations, name, status):
    assert client.post("/api/analyze", json={"filename": name}).status_code == status


def test_clip_list_carries_meta(client, clip, tmp_generations, monkeypatch):
    queued = []
    monkeypatch.setattr(analysis, "enqueue", lambda gen_dir, name: queued.append(name))
    write(tmp_generations / "pad.wav", tone(220, 1.0))
    clips = {c["filename"]: c for c in client.get("/api/clips").json()}
    assert clips[clip]["meta"] == {} and sorted(queued) == ["Loops/loop.wav", "pad.wav"]

    client.post("/api/analyze", json={"filename": clip})
    meta = {c["filename"]: c for c in client.get("/api/clips").json()}[clip]["meta"]
    assert meta["bpm"] == 120.0 and meta["bpmSource"]
    assert set(meta) == {"bpm", "bpmSource", "key", "keyConfidence", "lufs"}


def test_background_analysis_of_added_clip(client, clip, monkeypatch):
    import composer.server.config as config_module
    monkeypatch.setattr(config_module, "AUTO_ANALYZE", True)
    monkeypatch.setattr(analysis, "PUBLISH_EVERY_SECONDS", 0.0)
    seen = []
    got = threading.Event()

    def listener(evt):
        if evt.get("type") == "clips_changed" and evt.get("analyzed"):
            seen.append(evt)
            got.set()

    events.add_listener(listener)
    try:
        events.publish({"type": "clip_added", "filename": clip, "source": "test"})
        assert got.wait(30), "background analysis never reported"
    finally:
        events.remove_listener(listener)
    assert seen[0]["analyzed"] == [clip] and seen[0]["added"] == []
    assert analysis.cached(config_module.GENERATIONS_DIR / clip)["bpm"] == 120.0


def test_enqueue_is_off_when_auto_analyze_disabled(tmp_generations, clip):
    assert analysis.enqueue(tmp_generations, clip) is False


# ── Real model (opt-in) ─────────────────────────────────────────────────────

@pytest.mark.slow
def test_beat_this_on_click_track(tmp_generations):
    path = tmp_generations / "click.wav"
    create_click_track_wav(path, bpm=128.0, duration_s=7.5)
    tracker = analysis.BeatTracker("cpu")
    try:
        result = analysis.analyze(path, use_cache=False, tracker=tracker)
    finally:
        tracker.close()
    assert result["engines"]["beats"] == "beat_this"
    assert result["bpm"] == 128.0
    assert len(result["downbeats"]) >= 3


def test_a_forced_reanalysis_reaches_the_clip_list(client, clip, tmp_generations, monkeypatch):
    monkeypatch.setattr(analysis, "enqueue", lambda gen_dir, name: False)
    client.post("/api/analyze", json={"filename": clip})
    assert {c["filename"]: c for c in client.get("/api/clips").json()}[clip]["meta"]["bpm"] == 120.0
    # The forced run stores a different result (as when a better engine became available).
    real_write = analysis.filecache.write_json
    monkeypatch.setattr(analysis.filecache, "write_json",
                        lambda kind, key, result: real_write(kind, key, {**result, "bpm": 99.0}))
    client.post("/api/analyze", json={"filename": clip, "force": True})
    assert {c["filename"]: c for c in client.get("/api/clips").json()}[clip]["meta"]["bpm"] == 99.0
