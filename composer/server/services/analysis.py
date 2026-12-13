"""Clip analysis: tempo, beats/downbeats, key and loudness.

* Beats and downbeats: ``beat_this`` (CPJKU, MIT) when installed, else librosa's
  beat tracker with every 4th beat taken as a downbeat. BPM is the slope of a
  least-squares fit through the beat times (median inter-beat interval as the
  robust fallback), snapped to a whole number when within 0.3 BPM, since
  generated material is made at integer tempos.
  A loop-length prior then corrects octave/triplet errors: generated loops are
  exactly N bars (N a power of two) at an integer tempo, see ``refine_tempo``.
* Key: librosa CQT chroma of the harmonic part, correlated against the 24
  rotated Krumhansl-Kessler major/minor profiles. S-KEY isn't on PyPI and
  Essentia has no Windows wheels (and is AGPL), so this is the only engine.
* Loudness: integrated LUFS (pyloudnorm, ITU-R BS.1770) and sample peak.

Results are cached as JSON under ``.musica1_cache/analysis/`` keyed by path, mtime
and size. New clips are analysed in the background (``enqueue``) so the library
can show BPM and key badges (``with_meta``).
"""
from __future__ import annotations

import json
import logging
import queue
import re
import threading
import time
from pathlib import Path
from typing import Callable

import numpy as np
import soundfile as sf

import composer.server.config as _config
from composer.server.services import events, filecache, filestate, mlutil

log = logging.getLogger(__name__)

ANALYSIS_VERSION = 1           # bump to invalidate cached results
CACHE_KIND = "analysis"
SYNC_MAX_SECONDS = 30.0        # POST /api/analyze runs inline below this duration
MIN_BEAT_SECONDS = 2.0         # shorter clips (one-shots) get no tempo
PREFER_BEAT_THIS = True        # tests switch this off to avoid model downloads
BEAT_THIS_CHECKPOINT = "final0"

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
# Krumhansl & Kessler (1982) probe-tone profiles, tonic first.
KK_MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
KK_MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])


# ── Beat tracking ───────────────────────────────────────────────────────────

class BeatTracker:
    """Loads the beat_this model lazily; reuse one tracker for a batch, then ``close()``."""

    def __init__(self, device: str | None = None):
        self.device = device or "cpu"
        self._model = None
        self.engine = "beat_this" if PREFER_BEAT_THIS and mlutil.has_module("beat_this") else "librosa"

    def __call__(self, audio: np.ndarray, sr: int) -> tuple[np.ndarray, np.ndarray]:
        if self.engine == "beat_this":
            try:
                return self._beat_this(audio, sr)
            except Exception:  # model download failure etc.: degrade, don't fail the analysis
                log.exception("beat_this failed; falling back to librosa")
                self.engine = "librosa"
        return _librosa_beats(audio, sr)

    def _beat_this(self, audio, sr):
        if self._model is None:
            from beat_this.inference import Audio2Beats
            self._model = Audio2Beats(checkpoint_path=BEAT_THIS_CHECKPOINT, device=self.device, dbn=False)
        beats, downbeats = self._model(audio.astype(np.float64, copy=False), sr)
        return np.asarray(beats, dtype=float), np.asarray(downbeats, dtype=float)

    def close(self) -> None:
        if self._model is not None:
            self._model = None
            if self.device != "cpu":
                mlutil.free_gpu()


def _librosa_beats(audio: np.ndarray, sr: int) -> tuple[np.ndarray, np.ndarray]:
    import librosa
    mono = audio.mean(axis=1) if audio.ndim == 2 else audio
    _, frames = librosa.beat.beat_track(y=mono, sr=sr, units="frames")
    beats = librosa.frames_to_time(frames, sr=sr)
    return beats, beats[::4]


def tempo_from_beats(beats: np.ndarray) -> float | None:
    """BPM from beat times: least-squares slope, median-IBI fallback, integer snap."""
    beats = np.asarray(beats, dtype=float)
    if len(beats) < 3:
        return None
    ibis = np.diff(beats)
    med = float(np.median(ibis))
    if med <= 0:
        return None
    period = med
    if len(beats) >= 4:
        slope = float(np.polyfit(np.arange(len(beats)), beats, 1)[0])
        if abs(slope - med) / med < 0.05:  # regular beats: the fit uses every beat, not one interval
            period = slope
    bpm = 60.0 / period
    if not 40 <= bpm <= 300:
        return None
    return float(round(bpm)) if abs(bpm - round(bpm)) < 0.3 else round(bpm, 1)


LOOP_BARS = (1, 2, 4, 8, 16, 32)
LOOP_BPM_RANGE = (70.0, 180.0)
# Beat trackers confuse half/double time and triplet feels on sparse synth loops.
# (multiple, relative tolerance): triplet relations are tight so that, say, a 10 s
# non-loop clip at 140 BPM is not pulled onto 96 (= 140 x 2/3 + 2.8 %).
TEMPO_MULTIPLES = ((1.0, 0.06), (2.0, 0.06), (0.5, 0.06), (4.0, 0.06), (0.25, 0.06),
                   (1.5, 0.02), (2 / 3, 0.02))


def loop_tempo_candidates(duration: float, beats_per_bar: int = 4) -> list[float]:
    """Integer tempos at which ``duration`` is exactly a power-of-two number of bars.

    Generated loops are exactly N bars at an integer BPM (15.0 s = 8 bars at 128), so an
    exact fit is strong evidence. Arbitrary audio rarely lands on one (13.7 s gives 140.15).
    """
    out = []
    if duration <= 0:
        return out
    for bars in LOOP_BARS:
        bpm = bars * beats_per_bar * 60.0 / duration
        if LOOP_BPM_RANGE[0] <= bpm <= LOOP_BPM_RANGE[1] and abs(bpm - round(bpm)) < 0.05:
            out.append(float(round(bpm)))
    return out


def refine_tempo(raw_bpm: float | None, duration: float) -> tuple[float | None, str | None]:
    """Combine the beat tracker's tempo with the loop-length prior.

    Returns (bpm, source) with source ``beats``, ``beats+loop`` (tracker tempo, octave or
    triplet corrected onto an exact loop tempo) or ``loop`` (no usable beats).
    """
    candidates = loop_tempo_candidates(duration)
    if not candidates:
        return raw_bpm, ("beats" if raw_bpm else None)
    if raw_bpm is None:
        # No beats (pads, textures): pick the loop tempo closest to a typical 120.
        return min(candidates, key=lambda c: abs(c - 120.0)), "loop"
    best = None
    for c in candidates:
        for m, tolerance in TEMPO_MULTIPLES:
            err = abs(raw_bpm * m - c) / c
            if err <= tolerance and (best is None or err < best[0]):
                best = (err, c)
    if best is not None:
        return best[1], "beats+loop"
    return raw_bpm, "beats"


# ── Key ─────────────────────────────────────────────────────────────────────

def key_from_chroma(chroma_mean: np.ndarray) -> tuple[str, str, float]:
    """Best of the 24 rotated profiles. Confidence is the Pearson r of the winner (0..1)."""
    best = ("C", "major", -2.0)
    c = np.asarray(chroma_mean, dtype=float)
    if not np.any(c > 0) or np.allclose(c, c[0]):
        return "C", "major", 0.0
    for tonic in range(12):
        for scale, profile in (("major", KK_MAJOR), ("minor", KK_MINOR)):
            r = float(np.corrcoef(c, np.roll(profile, tonic))[0, 1])
            if r > best[2]:
                best = (NOTE_NAMES[tonic], scale, r)
    return best[0], best[1], round(max(0.0, best[2]), 3)


def detect_key(audio: np.ndarray, sr: int) -> tuple[str, str, float]:
    import librosa
    import soxr
    mono = audio.mean(axis=1) if audio.ndim == 2 else audio
    if sr != 22050:
        mono = soxr.resample(mono, sr, 22050)
        sr = 22050
    harmonic = librosa.effects.harmonic(mono.astype(np.float32))
    chroma = librosa.feature.chroma_cqt(y=harmonic, sr=sr, bins_per_octave=36)
    return key_from_chroma(chroma.mean(axis=1))


# ── Loudness ────────────────────────────────────────────────────────────────

def integrated_lufs(audio: np.ndarray, sr: int) -> float | None:
    if len(audio) < int(0.4 * sr) or not mlutil.has_module("pyloudnorm"):
        return None
    import pyloudnorm
    value = float(pyloudnorm.Meter(sr).integrated_loudness(audio))
    return round(value, 2) if np.isfinite(value) else None


def peak_db(audio: np.ndarray) -> float | None:
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    return round(20 * np.log10(peak), 2) if peak > 0 else None


# ── Analysis + cache ────────────────────────────────────────────────────────

def cached(path: Path) -> dict | None:
    try:
        result = filecache.read_json(CACHE_KIND, filecache.file_key(path))
    except OSError:
        return None
    return result if result and result.get("version") == ANALYSIS_VERSION else None


def analyze(path: Path, *, use_cache: bool = True, tracker: BeatTracker | None = None,
            progress: Callable[[float, str], None] | None = None) -> dict:
    """Analyse one file. Pass a shared ``tracker`` to keep the beat model loaded across a batch."""
    path = Path(path)
    if use_cache and (hit := cached(path)):
        return hit
    report = progress or (lambda p, m="": None)
    key = filecache.file_key(path)
    audio, sr = sf.read(str(path), dtype="float32", always_2d=True)
    duration = len(audio) / sr if sr else 0.0

    own_tracker = tracker is None
    tracker = tracker or BeatTracker()
    try:
        beats = downbeats = np.zeros(0)
        report(0.1, "Tracking beats")
        if duration >= MIN_BEAT_SECONDS:
            beats, downbeats = tracker(audio, sr)
        beat_engine = tracker.engine if duration >= MIN_BEAT_SECONDS else None
    finally:
        if own_tracker:
            tracker.close()

    report(0.6, "Detecting key")
    key_name, scale, confidence = detect_key(audio, sr) if duration >= 0.5 else (None, None, 0.0)
    report(0.9, "Measuring loudness")
    bpm, bpm_source = refine_tempo(tempo_from_beats(beats), duration) if duration >= MIN_BEAT_SECONDS else (None, None)
    result = {
        "version": ANALYSIS_VERSION,
        "duration": round(duration, 3),
        "sample_rate": sr,
        "bpm": bpm,
        "bpm_source": bpm_source,
        "beats": [round(float(b), 3) for b in beats],
        "downbeats": [round(float(b), 3) for b in downbeats],
        "key": key_name,
        "scale": scale,
        "key_confidence": confidence,
        "lufs": integrated_lufs(audio, sr),
        "peak_db": peak_db(audio),
        "engines": {"beats": beat_engine, "key": "krumhansl-chroma" if key_name else None},
    }
    try:
        filecache.write_json(CACHE_KIND, key, result)
    except OSError:
        log.warning("could not cache analysis for %s", path)
    # A forced re-analysis rewrites the cache under the same key: the clip list's memo of
    # the old result must go, or GET /api/clips keeps serving it until a restart.
    _meta_memo.clear()
    report(1.0, "Done")
    return result


def clip_meta(analysis: dict | None) -> dict | None:
    """The part of an analysis that goes into clip lists and project clip ``meta``.
    A key set by hand (``key_source: "manual"``) adds ``keySource: "manual"``."""
    if not analysis:
        return None
    key = f"{analysis['key']} {analysis['scale']}" if analysis.get("key") else None
    meta = {
        "bpm": analysis.get("bpm"),
        "key": key,
        "bpmSource": analysis.get("bpm_source"),
        "keyConfidence": analysis.get("key_confidence"),
        "lufs": analysis.get("lufs"),
    }
    if analysis.get("key_source") in ("manual", "generator"):
        meta["keySource"] = analysis["key_source"]
    return meta


# ── Manual key overrides ────────────────────────────────────────────────────
# Key detection is a chroma estimate, so the user can correct it. Corrections live in
# one sidecar file next to the analysis cache, keyed by the contract-1 clip path (not by
# mtime: a re-analysis or touch keeps the correction). Applied whenever analysis is read.

OVERRIDES_FILE = "overrides.json"
SCALES = ("major", "minor")
_FLAT_TO_SHARP = {"Db": "C#", "Eb": "D#", "Gb": "F#", "Ab": "G#", "Bb": "A#"}
_override_lock = filestate.LOCK   # one lock for every per-file store (filestate.py)


def _overrides_path() -> Path:
    return Path(_config.CACHE_DIR) / CACHE_KIND / OVERRIDES_FILE


def load_overrides() -> dict[str, dict]:
    try:
        data = json.loads(_overrides_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def normalize_key_name(key: str) -> str | None:
    """"C", "c#", "Eb" -> one of NOTE_NAMES (sharps), else None."""
    k = key.strip() if isinstance(key, str) else ""
    if not k:
        return None
    k = k[0].upper() + k[1:]
    k = _FLAT_TO_SHARP.get(k, k)
    return k if k in NOTE_NAMES else None


def set_override(filename: str, key: str | None, scale: str | None = None) -> None:
    """Store (or with ``key=None`` clear) the manual key of ``filename`` (a contract-1 path)."""
    with _override_lock:
        data = load_overrides()
        if key is None:
            data.pop(filename, None)
        else:
            data[filename] = {"key": key, "scale": scale}
        filecache._atomic_write(_overrides_path(), json.dumps(data, indent=1, sort_keys=True).encode("utf-8"))
        _meta_memo.clear()


def get_override(filename: str, overrides: dict | None = None) -> dict | None:
    ov = (load_overrides() if overrides is None else overrides).get(filename)
    if not isinstance(ov, dict) or ov.get("key") not in NOTE_NAMES or ov.get("scale") not in SCALES:
        return None
    return ov


def apply_override(result: dict | None, filename: str, overrides: dict | None = None,
                   generated: dict | None = None) -> dict | None:
    """``result`` with what the generator reported and then a manual key applied (a copy;
    the cache keeps the detected values, also returned as ``detected_*``)."""
    facts = get_generated(filename, generated)
    ov = get_override(filename, overrides)
    if ov is None and facts is None:
        return result
    detected = result or {}
    out = dict(detected)
    if facts:
        if facts.get("bpm"):
            out.update(bpm=facts["bpm"], bpm_source="generator", detected_bpm=detected.get("bpm"))
        if facts.get("key"):
            out.update(key=facts["key"], scale=facts["scale"], key_source="generator", key_confidence=1.0,
                       detected_key=detected.get("key"), detected_scale=detected.get("scale"))
    if ov is not None:
        out.update(key=ov["key"], scale=ov["scale"], key_source="manual",
                   detected_key=detected.get("key"), detected_scale=detected.get("scale"))
    return out


# ── Generator-reported tempo and key ────────────────────────────────────────
# A generator that plans the music (ACE Music Flash) knows the tempo and key it wrote,
# which beats any estimate: the loop-length prior reads a 30 s song at 124 BPM as 128.
# Kept like the manual overrides: one sidecar keyed by clip path, applied when read.

GENERATED_FILE = "generated.json"


def _generated_path() -> Path:
    return Path(_config.CACHE_DIR) / CACHE_KIND / GENERATED_FILE


def load_generated() -> dict[str, dict]:
    try:
        data = json.loads(_generated_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


_KEYSCALE_RE = re.compile(r"^([A-Ga-g])([#b]?)\s*(.*)$")
_MAJOR = {"", "maj", "major", "ion", "ionian"}
_MINOR = {"m", "min", "minor", "aeo", "aeolian"}


def parse_keyscale(text: str | None) -> tuple[str, str] | None:
    """"A minor", "B♭ major", "F#m" or an ABC ``K:`` value ("Am", "Bbmaj", "C") ->
    (sharp note name, "major"|"minor"). Other modes (dorian, ...) give None."""
    if not isinstance(text, str):
        return None
    m = _KEYSCALE_RE.match(text.strip().replace("♭", "b").replace("♯", "#"))
    if not m:
        return None
    key = normalize_key_name(m.group(1) + m.group(2))
    rest = m.group(3).strip().lower()
    scale = "major" if rest in _MAJOR else "minor" if rest in _MINOR else None
    return (key, scale) if key and scale else None


def set_generated(filename: str, *, generator: str, bpm: float | None = None, key: str | None = None) -> None:
    """Record the tempo and key (as ``parse_keyscale`` reads it) a generator reported for
    ``filename`` (a contract-1 path). Nothing usable: nothing is stored."""
    entry: dict = {"generator": generator}
    if isinstance(bpm, (int, float)) and not isinstance(bpm, bool) and 20 <= bpm <= 400:
        entry["bpm"] = round(float(bpm), 2)
    parsed = parse_keyscale(key)
    if parsed:
        entry["key"], entry["scale"] = parsed
    if len(entry) == 1:
        return
    with _override_lock:
        data = load_generated()
        data[filename] = entry
        filecache._atomic_write(_generated_path(), json.dumps(data, indent=1, sort_keys=True).encode("utf-8"))
        _meta_memo.clear()


def _json_store(path_fn: Callable[[], Path], load: Callable[[], dict]):
    """take/put for a {clip path: entry} JSON file (called with filestate.LOCK held)."""
    def save(data: dict) -> None:
        filecache._atomic_write(path_fn(), json.dumps(data, indent=1, sort_keys=True).encode("utf-8"))
        _meta_memo.clear()

    def take(filename: str):
        data = load()
        value = data.pop(filename, None)
        if value is not None:
            save(data)
        return value

    def put(filename: str, value) -> None:
        data = load()
        data[filename] = value
        save(data)
    return take, put


def get_generated(filename: str, generated: dict | None = None) -> dict | None:
    entry = (load_generated() if generated is None else generated).get(filename)
    if not isinstance(entry, dict):
        return None
    bpm = entry.get("bpm")
    good_bpm = isinstance(bpm, (int, float)) and not isinstance(bpm, bool) and bpm > 0
    good_key = entry.get("key") in NOTE_NAMES and entry.get("scale") in SCALES
    if not (good_bpm or good_key):
        return None
    return {"bpm": bpm if good_bpm else None,
            "key": entry["key"] if good_key else None, "scale": entry.get("scale") if good_key else None}


# Clip-list meta per clip path: (modified, size, meta); keyed by path alone so it stays as
# small as the library.
_meta_memo: dict[str, tuple] = {}


def with_meta(clips: list[dict], gen_dir: Path) -> list[dict]:
    """Add ``meta`` (bpm, key, keyConfidence, lufs) to clip-list items from the cache;
    queue unanalysed clips for background analysis."""
    gen_dir = Path(gen_dir)
    overrides = load_overrides()
    generated = load_generated()
    for clip in clips:
        stamp = (clip.get("modified"), clip.get("file_size"))
        memo = _meta_memo.get(clip["filename"])
        if memo is not None and memo[:2] == stamp:
            clip["meta"] = memo[2]
            continue
        hit = cached(gen_dir / clip["filename"])
        meta = clip_meta(apply_override(hit, clip["filename"], overrides, generated))
        if hit is not None:
            _meta_memo[clip["filename"]] = (*stamp, meta)
            clip["meta"] = meta
        else:
            clip["meta"] = meta or {}   # a manual key shows before the analysis finished
            enqueue(gen_dir, clip["filename"])
    return clips


def publish_analyzed(filenames: list[str]) -> None:
    """Tell clients the library has new analysis data (contract 4: clips_changed)."""
    if filenames:
        events.publish({"type": "clips_changed", "added": [], "removed": [], "analyzed": sorted(filenames)})


# ── Background analysis of new clips ────────────────────────────────────────

_queue: "queue.Queue[tuple[Path, str]]" = queue.Queue()
_pending: set[str] = set()
_qlock = threading.Lock()
_worker: threading.Thread | None = None
IDLE_EXIT_SECONDS = 10.0
PUBLISH_EVERY_SECONDS = 3.0


def enqueue(gen_dir: Path, filename: str) -> bool:
    """Queue ``filename`` (contract-1 path) for background analysis. Returns False if skipped."""
    global _worker
    if not _config.AUTO_ANALYZE:
        return False
    with _qlock:
        if filename in _pending:
            return False
        _pending.add(filename)
        _queue.put((Path(gen_dir), filename))
        if _worker is None or not _worker.is_alive():
            _worker = threading.Thread(target=_work, name="musica1-analysis", daemon=True)
            _worker.start()
    return True


def _work() -> None:
    global _worker
    tracker: BeatTracker | None = None
    done: list[str] = []
    last_publish = idle_since = time.monotonic()
    while True:
        try:
            gen_dir, filename = _queue.get(timeout=1.0)
        except queue.Empty:
            publish_analyzed(done)
            done = []
            if tracker is not None:  # queue drained: unload the model
                tracker.close()
                tracker = None
            with _qlock:
                if _queue.empty() and time.monotonic() - idle_since > IDLE_EXIT_SECONDS:
                    _worker = None
                    return
            continue
        idle_since = time.monotonic()
        try:
            path = gen_dir / filename
            if path.is_file() and cached(path) is None:
                # CPU keeps background analysis off the GPU that Gradio and stem jobs share.
                tracker = tracker or BeatTracker("cpu")
                analyze(path, tracker=tracker)
                done.append(filename)
        except Exception:
            log.exception("background analysis of %s failed", filename)
        finally:
            with _qlock:
                _pending.discard(filename)
        if done and time.monotonic() - last_publish >= PUBLISH_EVERY_SECONDS:
            publish_analyzed(done)
            done = []
            last_publish = time.monotonic()


def _on_event(event: dict) -> None:
    """events listener: analyse clips announced as added."""
    gen_dir = _config.GENERATIONS_DIR
    if event.get("type") == "clip_added" and event.get("filename"):
        enqueue(gen_dir, event["filename"])
    elif event.get("type") == "clips_changed":
        for name in event.get("added") or []:
            enqueue(gen_dir, name)


def install_listener() -> None:
    events.remove_listener(_on_event)
    events.add_listener(_on_event)


def _reset_for_tests() -> None:
    _meta_memo.clear()
    with _qlock:
        _pending.clear()
        while not _queue.empty():
            try:
                _queue.get_nowait()
            except queue.Empty:
                break


# A deleted take's manual key and generator facts go to the trash with it (filestate.py).
filestate.register("key_override", *_json_store(_overrides_path, load_overrides))
filestate.register("generated", *_json_store(_generated_path, load_generated))
