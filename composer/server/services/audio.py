import io
from dataclasses import dataclass

import numpy as np
import soundfile as sf
import soxr
from pathlib import Path
from pydub import AudioSegment

from composer.server.services.paths import safe_join


# ── Mix-down (contract 2) ───────────────────────────────────────────────────

MIX_SAMPLE_RATE = 44100


# Ceiling for mixes that go over 0 dBFS without a loudness target (dBTP).
SAFETY_CEILING_DB = -1.0


class MissingClipsError(Exception):
    def __init__(self, filenames: list[str]):
        super().__init__(f"Missing clip files: {', '.join(filenames)}")
        self.filenames = filenames


@dataclass
class MixResult:
    audio: np.ndarray          # float32, shape (frames, 2)
    sample_rate: int
    peak_dbfs: float           # before any normalisation / clip guard
    clipped: bool              # peak exceeded 0 dBFS, so the mix was limited to -1 dBFS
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


# Automatic fade at every clip start/end unless an explicit fade is longer (model/fades.js DECLICK).
DECLICK_SECONDS = 0.005


def effective_fades(fade_in: float, fade_out: float, length: float, declick: float = DECLICK_SECONDS) -> tuple[float, float]:
    """Fade lengths applied to a clip ``length`` s long: at least ``declick`` each, scaled down
    proportionally when they would overlap (model/fades.js ``effectiveFades``)."""
    if not length > 0:
        return 0.0, 0.0
    fi = max(fade_in if fade_in > 0 else 0.0, declick)
    fo = max(fade_out if fade_out > 0 else 0.0, declick)
    if fi + fo > length:
        k = length / (fi + fo)
        fi, fo = fi * k, fo * k
    return fi, fo


def fade_gain(tau: np.ndarray, fade_in: float, fade_out: float, length: float) -> np.ndarray:
    """Equal-power envelope at clip times ``tau`` for effective fades (model/fades.js ``fadeGainAt``):
    sin(pi/2 * tau/fade_in) * sin(pi/2 * (length - tau)/fade_out), each factor 1 outside its fade."""
    tau = np.asarray(tau, dtype=np.float64)
    g = np.ones_like(tau)
    if fade_in > 0:
        g *= np.where(tau < fade_in, np.sin(np.clip(tau / fade_in, 0, 1) * np.pi / 2), 1.0)
    if fade_out > 0:
        g *= np.where(tau > length - fade_out, np.sin(np.clip((length - tau) / fade_out, 0, 1) * np.pi / 2), 1.0)
    return g


def _apply_fades(samples: np.ndarray, clip: dict, sr: int, owned: bool = False) -> np.ndarray:
    """Multiply the clip's fade envelope (explicit fades + de-click ramps) into the samples,
    copying first unless ``owned`` (never write into the cached decoded source). Only the
    fade regions are touched; the envelope spans the clip's whole loop length."""
    n = len(samples)
    length = n / sr
    fi, fo = effective_fades(_num(clip.get("fadeIn"), 0.0), _num(clip.get("fadeOut"), 0.0), length)
    out = samples if owned else np.array(samples, dtype=np.float32, copy=True)
    a = min(n, int(np.ceil(fi * sr)))
    b = max(a, n - int(np.ceil(fo * sr)) - 1)
    for lo, hi in ((0, a), (b, n)):
        if hi > lo:
            tau = np.arange(lo, hi, dtype=np.float64) / sr
            out[lo:hi] *= fade_gain(tau, fi, fo, length).astype(np.float32)[:, None]
    return out


def _clip_samples(clip: dict, source: np.ndarray, sr: int) -> np.ndarray:
    """Segment [offset, offset+duration) of the source, tiled loopCount times (fractional allowed),
    with the clip's fade envelope applied (``fadeIn``/``fadeOut`` + de-click, see ``fade_gain``).

    ``phase`` (seconds, optional) starts the first pass that far into the segment, so the
    sample at clip time t is segment[(phase + t) mod duration] (model/clipedit.js
    ``sourcePositionAt``, the same mapping the browser schedules).
    """
    offset = max(0, int(round(_num(clip.get("offset"), 0.0) * sr)))
    seg = source[offset:]
    duration = _num(clip.get("duration"), 0.0)
    if duration > 0:
        seg = seg[: int(round(duration * sr))]
    loop_count = max(0.0, _num(clip.get("loopCount"), 1.0))
    total = int(round(len(seg) * loop_count))
    if total == 0 or len(seg) == 0:
        return seg[:0]
    phase = int(round(max(0.0, _num(clip.get("phase"), 0.0)) * sr)) % len(seg)
    reps = -(-(phase + total) // len(seg))  # ceil
    if reps > 1:
        return _apply_fades(np.tile(seg, (reps, 1))[phase:phase + total], clip, sr, owned=True)
    return _apply_fades(seg[phase:phase + total], clip, sr)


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


def mix_down(project: dict, generations_dir: Path, normalize: bool = False, limit: bool = True) -> MixResult:
    """Render the project like the browser plays it (contract 2).

    gain(t) = masterVolume × track.volume × automation(t), with automation
    linearly interpolated, held flat outside its points, and 1 when there
    are none. Mute/solo follow engine semantics. Pan uses the equal-power
    StereoPannerNode law. A track whose clips are all mono pans as mono, as a
    Web Audio graph does. Peak normalisation to -1 dBFS only happens when
    ``normalize``; otherwise anything over 0 dBFS is hard-limited and reported.

    Accepts both the engine.js getState() shape (muted, automation.points) and
    project format v2 (mute, automation list, pan, offset/duration, masterVolume).
    With ``limit=False`` the float mix is returned unclipped (for loudness mastering,
    which limits it afterwards).

    Raises MissingClipsError listing every clip file that doesn't exist.
    """
    sr = MIX_SAMPLE_RATE
    tracks = [t for t in (project.get("tracks") or []) if isinstance(t, dict)]
    any_solo = any(t.get("solo") for t in tracks)
    active = [t for t in tracks if not _is_muted(t) and (not any_solo or t.get("solo"))]

    sources = _load_clips(active, generations_dir)
    master = _num(project.get("masterVolume"), 1.0)

    # (track buffer, start frame, track, stereo-active mask or None)
    rendered: list[tuple[np.ndarray, int, dict, np.ndarray | None]] = []
    end_frame = 0
    for track in active:
        placed = []
        for clip in track.get("clips") or []:
            if not clip.get("filename") or clip.get("mute") is True:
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
        channel_counts = {x.shape[1] for _, x in placed}
        stereo_active = None
        if len(placed) == 1:
            buf = placed[0][1]  # a fresh array from _clip_samples (fades applied)
        elif len(channel_counts) == 1:
            buf = np.zeros((t_end - t_start, channel_counts.pop()), dtype=np.float32)
            for start, samples in placed:
                buf[start - t_start:start - t_start + len(samples)] += samples
        else:
            # Mixed mono + stereo, like the browser's panner input: while a stereo clip
            # plays, mono clips are up-mixed ("speakers": L = R = mono) and the stereo
            # pan law applies; elsewhere mono clips stay mono and use the mono pan law.
            # Column 0..1 = stereo sum, column 2 = mono sum.
            buf = np.zeros((t_end - t_start, 3), dtype=np.float32)
            stereo_active = np.zeros(t_end - t_start, dtype=bool)
            for start, samples in placed:
                a, b = start - t_start, start - t_start + len(samples)
                if samples.shape[1] == 2:
                    buf[a:b, :2] += samples
                    stereo_active[a:b] = True
                else:
                    buf[a:b, 2] += samples[:, 0]
        rendered.append((buf, t_start, track, stereo_active))
        end_frame = max(end_frame, t_end)

    if end_frame == 0:
        return MixResult(np.zeros((sr, 2), dtype=np.float32), sr, float("-inf"), False, False)

    mix = np.zeros((end_frame, 2), dtype=np.float32)
    for buf, t_start, track, stereo_active in rendered:
        gain = master * _num(track.get("volume"), 1.0)
        points = _automation_points(track)
        if points:
            # Interpolate in frame units (relative to this track's buffer) to skip a divide.
            xp = [t * sr - t_start for t, _ in points]
            curve = np.interp(np.arange(len(buf), dtype=np.float32), xp, [v * gain for _, v in points])
            buf = buf * curve.astype(np.float32, copy=False)[:, None]
        elif gain != 1.0:
            buf = buf * np.float32(gain)
        dest = mix[t_start:t_start + len(buf)]
        pan = _num(track.get("pan"), 0.0)
        if stereo_active is None:
            _pan_into(dest, buf, pan)
        else:
            mono = buf[:, 2]
            stereo = buf[:, :2] + np.where(stereo_active, mono, 0)[:, None]
            _pan_into(dest, stereo, pan)
            _pan_into(dest, np.where(stereo_active, 0, mono)[:, None], pan)

    peak = float(max(mix.max(), -mix.min()))
    peak_dbfs = 20 * np.log10(peak) if peak > 0 else float("-inf")
    clipped = False
    if normalize and peak > 0:
        mix *= np.float32(10 ** (-1.0 / 20) / peak)
    elif peak > 1.0 and limit:
        # Gain reduction (true-peak limiter), never a hard clip: clipping flattens the
        # waveform tops and distorts; the limiter only turns the loud moments down.
        from composer.server.services import loudness
        mix, _ = loudness.limit(mix, sr, SAFETY_CEILING_DB)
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
    """Repeat a WAV file N times and save as a new file (same sample format).
    If repeat_count is 1, returns the original path unchanged.
    """
    if repeat_count <= 1:
        return filepath
    info = sf.info(str(filepath))
    audio, sr = sf.read(str(filepath), dtype="float32", always_2d=True)
    output_path = output_dir / f"{filepath.stem}_loop{repeat_count}.wav"
    sf.write(str(output_path), np.tile(audio, (repeat_count, 1)), sr, subtype=info.subtype)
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
