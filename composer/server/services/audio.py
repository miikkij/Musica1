import io
from dataclasses import dataclass

import librosa
import numpy as np
import soundfile as sf
import soxr
from pathlib import Path
from pydub import AudioSegment

from composer.server.services.paths import safe_join


def detect_bpm(filepath: Path) -> float | None:
    try:
        y, sr = librosa.load(str(filepath), sr=None)
        tempo, _ = librosa.beat.beat_track(y=y, sr=sr)
        bpm = float(np.atleast_1d(tempo)[0])
        if bpm < 40 or bpm > 300 or np.isnan(bpm):
            return None
        return round(bpm, 1)
    except Exception:
        return None


# ── Mix-down (contract 2) ───────────────────────────────────────────────────

MIX_SAMPLE_RATE = 44100


class MissingClipsError(Exception):
    def __init__(self, filenames: list[str]):
        super().__init__(f"Missing clip files: {', '.join(filenames)}")
        self.filenames = filenames


@dataclass
class MixResult:
    audio: np.ndarray          # float32, shape (frames, 2)
    sample_rate: int
    peak_dbfs: float           # before any normalisation / clip guard
    clipped: bool              # peak exceeded 0 dBFS and was hard-limited
    normalized: bool


def _num(value, default: float) -> float:
    try:
        v = float(value)
    except (TypeError, ValueError):
        return default
    return v if np.isfinite(v) else default


def _automation_points(track: dict) -> list[tuple[float, float]]:
    """Contract 3 uses a list; engine.js getState() uses {points: [...]}."""
    auto = track.get("automation")
    if isinstance(auto, dict):
        auto = auto.get("points")
    if not isinstance(auto, list):
        return []
    return sorted((_num(p.get("time"), 0.0), _num(p.get("value"), 1.0)) for p in auto if isinstance(p, dict))


def _is_muted(track: dict) -> bool:
    return bool(track.get("mute", track.get("muted", False)))


def _load_clips(tracks: list[dict], gen_dir: Path) -> dict[str, np.ndarray]:
    """Decode every referenced file once, at MIX_SAMPLE_RATE, as float32 (frames, channels)."""
    cache: dict[str, np.ndarray] = {}
    missing: list[str] = []
    for track in tracks:
        for clip in track.get("clips") or []:
            name = clip.get("filename")
            if not name or name in cache or name in missing:
                continue
            path = safe_join(gen_dir, name)
            if not path.is_file():
                missing.append(name)
                continue
            data, sr = sf.read(str(path), dtype="float32", always_2d=True)
            if data.shape[1] > 2:
                data = data[:, :2]
            if sr != MIX_SAMPLE_RATE and len(data):
                data = soxr.resample(data, sr, MIX_SAMPLE_RATE).astype(np.float32, copy=False)
            cache[name] = data
    if missing:
        raise MissingClipsError(missing)
    return cache


def _clip_samples(clip: dict, source: np.ndarray, sr: int) -> np.ndarray:
    """Segment [offset, offset+duration) of the source, tiled loopCount times (fractional allowed)."""
    offset = max(0, int(round(_num(clip.get("offset"), 0.0) * sr)))
    seg = source[offset:]
    duration = _num(clip.get("duration"), 0.0)
    if duration > 0:
        seg = seg[: int(round(duration * sr))]
    loop_count = max(0.0, _num(clip.get("loopCount"), 1.0))
    total = int(round(len(seg) * loop_count))
    if total == 0 or len(seg) == 0:
        return seg[:0]
    reps = -(-total // len(seg))  # ceil
    return np.tile(seg, (reps, 1))[:total] if reps > 1 else seg[:total]


def _pan_into(dest: np.ndarray, buf: np.ndarray, pan: float) -> None:
    """Add ``buf`` into stereo ``dest`` using the Web Audio StereoPannerNode
    equal-power algorithm (separate mono and stereo variants)."""
    pan = float(np.clip(pan, -1.0, 1.0))
    if buf.shape[1] == 1:
        x = (pan + 1.0) / 2.0
        mono = buf[:, 0]
        dest[:, 0] += mono * np.float32(np.cos(x * np.pi / 2))
        dest[:, 1] += mono * np.float32(np.sin(x * np.pi / 2))
        return
    if pan == 0.0:
        dest += buf
        return
    left, right = buf[:, 0], buf[:, 1]
    x = pan + 1.0 if pan < 0 else pan
    g_l, g_r = np.float32(np.cos(x * np.pi / 2)), np.float32(np.sin(x * np.pi / 2))
    if pan < 0:
        dest[:, 0] += left
        dest[:, 0] += right * g_l
        dest[:, 1] += right * g_r
    else:
        dest[:, 0] += left * g_l
        dest[:, 1] += right
        dest[:, 1] += left * g_r


def mix_down(project: dict, generations_dir: Path, normalize: bool = False) -> MixResult:
    """Render the project like the browser plays it (contract 2).

    gain(t) = masterVolume × track.volume × automation(t), with automation
    linearly interpolated, held flat outside its points, and 1 when there
    are none. Mute/solo follow engine semantics. Pan uses the equal-power
    StereoPannerNode law. A track whose clips are all mono pans as mono, as a
    Web Audio graph does. Peak normalisation to -1 dBFS only happens when
    ``normalize``; otherwise anything over 0 dBFS is hard-limited and reported.

    Accepts both the engine.js getState() shape (muted, automation.points) and
    project format v2 (mute, automation list, pan, offset/duration, masterVolume).
    Raises MissingClipsError listing every clip file that doesn't exist.
    """
    sr = MIX_SAMPLE_RATE
    tracks = [t for t in (project.get("tracks") or []) if isinstance(t, dict)]
    any_solo = any(t.get("solo") for t in tracks)
    active = [t for t in tracks if not _is_muted(t) and (not any_solo or t.get("solo"))]

    sources = _load_clips(active, generations_dir)
    master = _num(project.get("masterVolume"), 1.0)

    rendered: list[tuple[np.ndarray, int, dict]] = []  # (track buffer, start frame, track)
    end_frame = 0
    for track in active:
        placed = []
        for clip in track.get("clips") or []:
            if not clip.get("filename"):
                continue
            samples = _clip_samples(clip, sources[clip["filename"]], sr)
            if len(samples) == 0:
                continue
            start = max(0, int(round(_num(clip.get("startTime"), 0.0) * sr)))
            placed.append((start, samples))
        if not placed:
            continue
        t_start = min(s for s, _ in placed)
        t_end = max(s + len(x) for s, x in placed)
        channels = max(x.shape[1] for _, x in placed)
        if len(placed) == 1:
            buf = placed[0][1]  # read-only view of the decoded source; never mutated below
        else:
            buf = np.zeros((t_end - t_start, channels), dtype=np.float32)
            for start, samples in placed:
                if samples.shape[1] < channels:  # Web Audio "speakers" up-mix: L = R = mono
                    samples = np.repeat(samples, channels, axis=1)
                buf[start - t_start:start - t_start + len(samples)] += samples
        rendered.append((buf, t_start, track))
        end_frame = max(end_frame, t_end)

    if end_frame == 0:
        return MixResult(np.zeros((sr, 2), dtype=np.float32), sr, float("-inf"), False, False)

    mix = np.zeros((end_frame, 2), dtype=np.float32)
    for buf, t_start, track in rendered:
        gain = master * _num(track.get("volume"), 1.0)
        points = _automation_points(track)
        if points:
            # Interpolate in frame units (relative to this track's buffer) to skip a divide.
            xp = [t * sr - t_start for t, _ in points]
            curve = np.interp(np.arange(len(buf), dtype=np.float32), xp, [v * gain for _, v in points])
            buf = buf * curve.astype(np.float32, copy=False)[:, None]
        elif gain != 1.0:
            buf = buf * np.float32(gain)
        _pan_into(mix[t_start:t_start + len(buf)], buf, _num(track.get("pan"), 0.0))

    peak = float(max(mix.max(), -mix.min()))
    peak_dbfs = 20 * np.log10(peak) if peak > 0 else float("-inf")
    clipped = False
    if normalize and peak > 0:
        mix *= np.float32(10 ** (-1.0 / 20) / peak)
    elif peak > 1.0:
        np.clip(mix, -1.0, 1.0, out=mix)
        clipped = True
    return MixResult(mix, sr, peak_dbfs, clipped, normalize and peak > 0)


def encode_mix(result: MixResult, fmt: str) -> tuple[bytes, str, str]:
    """Encode to (bytes, media type, extension). MP3 needs ffmpeg on PATH (checked by the route)."""
    if fmt == "mp3":
        pcm = (np.clip(result.audio, -1.0, 1.0) * 32767).astype("<i2")
        seg = AudioSegment(pcm.tobytes(), frame_rate=result.sample_rate, sample_width=2, channels=2)
        buf = io.BytesIO()
        seg.export(buf, format="mp3", bitrate="320k")
        return buf.getvalue(), "audio/mpeg", "mp3"
    buf = io.BytesIO()
    sf.write(buf, result.audio, result.sample_rate, format="WAV", subtype="PCM_16")
    return buf.getvalue(), "audio/wav", "wav"


def loop_clip(filepath: Path, repeat_count: int, output_dir: Path) -> Path:
    """Repeat a WAV file N times and save as a new file.
    If repeat_count is 1, returns the original path unchanged.
    """
    if repeat_count <= 1:
        return filepath
    audio = AudioSegment.from_wav(str(filepath))
    looped = audio * repeat_count
    output_name = f"{filepath.stem}_loop{repeat_count}.wav"
    output_path = output_dir / output_name
    looped.export(str(output_path), format="wav")
    return output_path


def time_stretch_clip(filepath: Path, original_bpm: float, target_bpm: float, output_dir: Path) -> Path:
    y, sr = librosa.load(str(filepath), sr=None, mono=False)
    rate = target_bpm / original_bpm
    if y.ndim == 1:
        stretched = librosa.effects.time_stretch(y, rate=rate)
    else:
        channels = [librosa.effects.time_stretch(y[ch], rate=rate) for ch in range(y.shape[0])]
        stretched = np.stack(channels)
    output_name = f"{filepath.stem}_stretched_{int(target_bpm)}bpm.wav"
    output_path = output_dir / output_name
    sf.write(str(output_path), stretched.T if stretched.ndim > 1 else stretched, sr)
    return output_path


def crop_mix(result: MixResult, start: float | None = None, end: float | None = None) -> MixResult:
    """Cut a rendered mix to [start, end) seconds; past the end is padded with silence.

    Used by export's start/end range and by generators that send a region of the
    arrangement as context (Session 4). Peak/clip flags describe the full render.
    """
    sr = result.sample_rate
    a = max(0, int(round((start or 0.0) * sr)))
    b = len(result.audio) if end is None else max(a, int(round(end * sr)))
    audio = result.audio[a:b]
    if len(audio) < b - a:
        audio = np.concatenate([audio, np.zeros((b - a - len(audio), result.audio.shape[1]), dtype=np.float32)])
    return MixResult(audio, sr, result.peak_dbfs, result.clipped, result.normalized)
