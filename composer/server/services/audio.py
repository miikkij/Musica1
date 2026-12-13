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


# Longest mix export (and region sources) will render. A project or range past it is a 422,
# not an allocation of gigabytes (a stray loopCount or ?end=1e7 used to try).
MAX_RENDER_SECONDS = 3600.0


class RenderTooLongError(ValueError):
    def __init__(self, seconds: float):
        super().__init__(
            f"The mix would be {seconds / 60:.0f} min long; the limit is {MAX_RENDER_SECONDS / 60:.0f} min. "
            "Check for a clip looped far past the end, or export a shorter range"
        )
        self.seconds = seconds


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


class _FileSlice:
    """Frames [start, stop) of a native-rate (MIX_SAMPLE_RATE) audio file, read only when
    turned into an array. Supports what ``_clip_samples`` does with a source: len, shape,
    plain slices (another lazy view) and integer-array indexing (reads the view)."""

    def __init__(self, path: Path, channels: int, start: int, stop: int):
        self.path, self.channels, self.start, self.stop = path, channels, start, max(start, stop)

    def __len__(self) -> int:
        return self.stop - self.start

    @property
    def shape(self) -> tuple[int, int]:
        return (len(self), self.channels)

    def _read(self) -> np.ndarray:
        if len(self) == 0:
            return np.zeros((0, self.channels), dtype=np.float32)
        data, _ = sf.read(str(self.path), start=self.start, frames=len(self), dtype="float32", always_2d=True)
        data = data[:, :2] if data.shape[1] > 2 else data
        if len(data) < len(self):  # a header that promised more frames than the file has
            data = np.concatenate([data, np.zeros((len(self) - len(data), data.shape[1]), dtype=np.float32)])
        return data

    def __array__(self, dtype=None, copy=None):
        data = self._read()
        return data if dtype is None else data.astype(dtype, copy=False)

    def __getitem__(self, key):
        if isinstance(key, slice):
            a, b, step = key.indices(len(self))
            if step != 1:
                return self._read()[key]
            return _FileSlice(self.path, self.channels, self.start + a, self.start + max(a, b))
        return self._read()[key]


def _load_clips(tracks: list[dict], gen_dir: Path) -> dict[str, np.ndarray | _FileSlice]:
    """Every referenced file at MIX_SAMPLE_RATE as float32 (frames, channels). Files already
    at that rate are lazy views (``_FileSlice``): only the frames a window needs are read.
    Others are decoded and resampled whole (the resampler's output length isn't a formula
    we can rely on, and exports must be sample-exact)."""
    cache: dict[str, np.ndarray | _FileSlice] = {}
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
            if LAZY_SOURCES:
                try:
                    info = sf.info(str(path))
                except Exception:
                    info = None
                if info is not None and info.samplerate == MIX_SAMPLE_RATE and info.frames > 0:
                    cache[name] = _FileSlice(path, min(2, info.channels), 0, info.frames)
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


LAZY_SOURCES = True          # tests switch it off to compare with whole-file decoding
GAIN_BLOCK = 1 << 20         # frames per block for automation gain and panning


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


# Partial-fade progress defaults (model/fades.js FADE_PROGRESS_DEFAULTS) and seam tolerance.
_PEPS = 1e-9
SEAM_EPS = 1e-6


def _progress(clip: dict) -> tuple[float, float, float, float]:
    """Sanitised fade progress (in_from, in_to, out_from, out_to), model/fades.js ``fadeProgress``."""
    def p(key, default):
        v = clip.get(key)
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not np.isfinite(v):
            return default
        return float(min(1.0, max(0.0, v)))

    in_from, in_to = p("fadeInFrom", 0.0), p("fadeInTo", 1.0)
    out_from, out_to = p("fadeOutFrom", 1.0), p("fadeOutTo", 0.0)
    if not _num(clip.get("fadeIn"), 0.0) > 0 or not in_to > in_from + _PEPS:
        in_from, in_to = 0.0, 1.0
    if not _num(clip.get("fadeOut"), 0.0) > 0 or not out_from > out_to + _PEPS:
        out_from, out_to = 1.0, 0.0
    return in_from, in_to, out_from, out_to


def clip_envelope(clip: dict, length: float, declick: float = DECLICK_SECONDS,
                  declick_in: bool = True, declick_out: bool = True,
                  xfade: dict | None = None) -> dict:
    """Effective envelope of a clip ``length`` s long (model/fades.js ``clipEnvelope``): fade spans
    after de-click and overlap scaling, progress fields, extra de-click ramps for mid-curve edges,
    and where the gain stops/starts varying. ``declick_in``/``declick_out`` False = seamless seam.
    ``xfade`` (``crossfade_specs``): this clip's share of a crossfade (in/out length and progress);
    it replaces a plain edge whose own fade is shorter than the crossfade's whole curve."""
    in_from, in_to, out_from, out_to = _progress(clip)
    fi = _num(clip.get("fadeIn"), 0.0)
    fo = _num(clip.get("fadeOut"), 0.0)
    fi = fi if fi > 0 else 0.0
    fo = fo if fo > 0 else 0.0
    if xfade:
        plain_in = fi == 0 or (in_from <= _PEPS and in_to >= 1 - _PEPS)
        plain_out = fo == 0 or (out_to <= _PEPS and out_from >= 1 - _PEPS)
        x_in, x_out = xfade.get("in", 0.0), xfade.get("out", 0.0)
        if x_in > 0 and plain_in and x_in / max(_PEPS, xfade["in_to"] - xfade["in_from"]) > fi + _PEPS:
            fi, in_from, in_to = x_in, xfade["in_from"], xfade["in_to"]
        if x_out > 0 and plain_out and x_out / max(_PEPS, xfade["out_from"] - xfade["out_to"]) > fo + _PEPS:
            fo, out_from, out_to = x_out, xfade["out_from"], xfade["out_to"]
    env = {"fade_in": 0.0, "fade_out": 0.0, "length": length, "in_from": in_from, "in_to": in_to,
           "out_from": out_from, "out_to": out_to, "dc_in": 0.0, "dc_out": 0.0, "in_end": 0.0,
           "out_start": max(length, 0.0), "scaled": False}
    if not length > 0:
        return env
    in_covers_end = fi > 0 and in_from + (in_to - in_from) * length / fi < 1 - _PEPS
    out_covers_start = fo > 0 and out_to + (out_from - out_to) * length / fo < 1 - _PEPS
    mid_start = (fi > 0 and in_from > _PEPS) or out_covers_start
    mid_end = (fo > 0 and out_to > _PEPS) or in_covers_end
    dc_in = dc_out = 0.0
    if declick_in:
        if fi > 0 and in_from <= _PEPS:
            fi = max(fi, declick)   # a fade from silence: at least the de-click
        elif mid_start:
            dc_in = declick         # starts mid-curve: extra ramp
        else:
            fi = declick            # no fade: the de-click ramp
    if declick_out:
        if fo > 0 and out_to <= _PEPS:
            fo = max(fo, declick)
        elif mid_end:
            dc_out = declick
        else:
            fo = declick
    scaled = False
    if not mid_start and not mid_end and fi + fo > length:
        k = length / (fi + fo)
        fi, fo = fi * k, fo * k
        scaled = True
    in_var = min(length, (1 - in_from) * fi / (in_to - in_from)) if fi > 0 else 0.0
    out_var = min(length, (1 - out_to) * fo / (out_from - out_to)) if fo > 0 else 0.0
    env.update(fade_in=fi, fade_out=fo, dc_in=dc_in, dc_out=dc_out, scaled=scaled,
               in_end=min(length, max(in_var, dc_in)), out_start=max(0.0, length - max(out_var, dc_out)))
    return env


def envelope_gain(tau: np.ndarray, env: dict) -> np.ndarray:
    """Gain at clip times ``tau`` for a ``clip_envelope`` (model/fades.js ``fadeGainAt``)."""
    tau = np.asarray(tau, dtype=np.float64)
    g = np.ones_like(tau)
    length = env["length"]
    if env["fade_in"] > 0:
        x = env["in_from"] + (env["in_to"] - env["in_from"]) * tau / env["fade_in"]
        g *= np.where(x < 1, np.sin(np.clip(x, 0, 1) * np.pi / 2), 1.0)
    if env["fade_out"] > 0:
        x = env["out_to"] + (env["out_from"] - env["out_to"]) * (length - tau) / env["fade_out"]
        g *= np.where(x < 1, np.sin(np.clip(x, 0, 1) * np.pi / 2), 1.0)
    if env["dc_in"] > 0:
        g *= np.where(tau < env["dc_in"], np.sin(np.clip(tau / env["dc_in"], 0, 1) * np.pi / 2), 1.0)
    if env["dc_out"] > 0:
        rest = length - tau
        g *= np.where(rest < env["dc_out"], np.sin(np.clip(rest / env["dc_out"], 0, 1) * np.pi / 2), 1.0)
    return g


CLIP_GAIN_MIN, CLIP_GAIN_MAX = -48.0, 24.0


def clip_gain_db(clip: dict) -> float:
    """A clip's gain in dB (contract 2 ``clip.gain``; model/mix.js ``sanitizeClipGain``):
    finite, clamped to -48..+24, rounded to 0.01; 0 when absent or invalid."""
    v = clip.get("gain")
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not np.isfinite(v):
        return 0.0
    return round(min(CLIP_GAIN_MAX, max(CLIP_GAIN_MIN, float(v))), 2)


def clip_gain_linear(clip: dict) -> float:
    db = clip_gain_db(clip)
    return 1.0 if db == 0 else float(10 ** (db / 20))


def is_seamless(left: dict, right: dict) -> bool:
    """Whether ``right`` seamlessly continues ``left`` on one track (model/fades.js ``isSeamless``):
    both audible, same file, contiguous in time, and contiguous in the source (file or loop)."""
    if left is right or not left.get("filename") or left.get("filename") != right.get("filename"):
        return False
    if left.get("mute") is True or right.get("mute") is True:
        return False
    if clip_gain_db(left) != clip_gain_db(right):  # a level step would click
        return False
    dl, dr = _num(left.get("duration"), 0.0), _num(right.get("duration"), 0.0)
    ll, lr = _num(left.get("loopCount"), 1.0), _num(right.get("loopCount"), 1.0)
    if not (dl > 0 and dr > 0 and ll > 0 and lr > 0):
        return False
    if abs(_num(left.get("startTime"), 0.0) + dl * ll - _num(right.get("startTime"), 0.0)) > SEAM_EPS:
        return False
    off_l, off_r = _num(left.get("offset"), 0.0), _num(right.get("offset"), 0.0)
    q = (_num(left.get("phase"), 0.0) + dl * ll) % dl
    if dl - q <= SEAM_EPS:
        q = 0.0
    nxt = off_l + (dl if q <= SEAM_EPS else q)  # source position after left's last sample
    start_r = off_r + _num(right.get("phase"), 0.0) % dr
    if abs(nxt - start_r) <= SEAM_EPS:                       # file continuity
        return True
    if q <= SEAM_EPS and abs(off_l - start_r) <= SEAM_EPS:   # left's loop wraps to its start
        return True
    if off_r - SEAM_EPS <= nxt <= off_r + dr + SEAM_EPS:     # right continues from its loop wrap
        w = (nxt - off_r) % dr
        if dr - w <= SEAM_EPS:
            w = 0.0
        if abs(off_r + w - start_r) <= SEAM_EPS:
            return True
    return False


def seam_edges(clips: list[dict]) -> dict[int, tuple[bool, bool]]:
    """Seamless (start, end) edges per clip index (model/fades.js ``seamEdges``)."""
    out: dict[int, list[bool]] = {}
    for i, left in enumerate(clips):
        for j, right in enumerate(clips):
            if i != j and is_seamless(left, right):
                out.setdefault(i, [False, False])[1] = True
                out.setdefault(j, [False, False])[0] = True
    return {k: (v[0], v[1]) for k, v in out.items()}


def crossfade_specs(clips: list[dict], spans: list[tuple[float, float]]) -> dict[int, dict]:
    """Crossfades of a track's audible clips (model/fades.js ``crossfadeEdges``): clips joined by
    seamless seams form a chain; a staggered overlap of two chains (the right one starts after the
    left starts, before it ends, and ends after it) fades the left chain out and the right one in
    over the overlap, and each piece of a chain gets its share of that curve. ``spans`` are each
    clip's (start, end) seconds. Returns index -> {in, in_from, in_to, out, out_from, out_to}."""
    n = len(spans)
    order = sorted(range(n), key=lambda i: spans[i][0])
    nxt: dict[int, int] = {}
    prv: dict[int, int] = {}
    for i in order:
        for j in order:
            if i == j or j in prv or i in nxt:
                continue
            if is_seamless(clips[i], clips[j]):
                nxt[i], prv[j] = j, i
    chains = []
    for head in order:
        if head in prv:
            continue
        members = [head]
        while members[-1] in nxt:
            members.append(nxt[members[-1]])
        chains.append({"members": members, "start": spans[head][0], "end": spans[members[-1]][1],
                       "fin": 0.0, "fout": 0.0})
    chains.sort(key=lambda c: c["start"])
    for a_pos, a in enumerate(chains):
        for b in chains[a_pos + 1:]:
            if b["start"] >= a["end"] - SEAM_EPS:
                break
            if b["start"] <= a["start"] + SEAM_EPS or b["end"] <= a["end"] + SEAM_EPS:
                continue
            overlap = a["end"] - b["start"]
            a["fout"] = max(a["fout"], overlap)
            b["fin"] = max(b["fin"], overlap)
    out: dict[int, dict] = {}
    for ch in chains:
        if not (ch["fin"] > 0 or ch["fout"] > 0):
            continue
        for m in ch["members"]:
            s0, e0 = spans[m]
            e = {"in": 0.0, "in_from": 0.0, "in_to": 1.0, "out": 0.0, "out_from": 1.0, "out_to": 0.0}
            if ch["fin"] > 0:
                hi = min(e0, ch["start"] + ch["fin"])
                if hi > s0 + SEAM_EPS:
                    e.update({"in": hi - s0, "in_from": (s0 - ch["start"]) / ch["fin"],
                              "in_to": (hi - ch["start"]) / ch["fin"]})
            if ch["fout"] > 0:
                lo = max(s0, ch["end"] - ch["fout"])
                if e0 > lo + SEAM_EPS:
                    e.update({"out": e0 - lo, "out_from": (ch["end"] - lo) / ch["fout"],
                              "out_to": (ch["end"] - e0) / ch["fout"]})
            if e["in"] > 0 or e["out"] > 0:
                out[m] = e
    return out


def _clip_samples(clip: dict, source: np.ndarray, sr: int,
                  declick_in: bool = True, declick_out: bool = True,
                  lo: int = 0, hi: int | None = None, xfade: dict | None = None) -> np.ndarray:
    """Segment [offset, offset+duration) of the source, tiled loopCount times (fractional allowed),
    with the clip's fade envelope applied (``fadeIn``/``fadeOut``, partial-fade progress, de-click
    ramps except at seamless seams, see ``clip_envelope``).

    ``phase`` (seconds, optional) starts the first pass that far into the segment, so the
    sample at clip time t is segment[(phase + t) mod duration] (model/clipedit.js
    ``sourcePositionAt``, the same mapping the browser schedules).

    ``lo``/``hi`` return only clip frames [lo, hi) (a window of a long looped clip costs the
    window, not the whole clip). The source array is never written to.
    """
    offset = max(0, int(round(_num(clip.get("offset"), 0.0) * sr)))
    seg = source[offset:]
    duration = _num(clip.get("duration"), 0.0)
    if duration > 0:
        seg = seg[: int(round(duration * sr))]
    loop_count = max(0.0, _num(clip.get("loopCount"), 1.0))
    total = int(round(len(seg) * loop_count))
    if total == 0 or len(seg) == 0:
        return np.zeros((0, seg.shape[1]), dtype=np.float32)
    lo = max(0, lo)
    hi = total if hi is None else min(total, hi)
    if hi <= lo:
        return np.zeros((0, seg.shape[1]), dtype=np.float32)
    phase = int(round(max(0.0, _num(clip.get("phase"), 0.0)) * sr)) % len(seg)
    first = (phase + lo) % len(seg)
    if first + (hi - lo) <= len(seg):
        piece = seg[first:first + hi - lo]
        # A lazy view reads a fresh array: copying it again would hold the window twice.
        out = piece._read() if isinstance(piece, _FileSlice) else np.array(piece, dtype=np.float32, copy=True)
    else:
        idx = (np.arange(lo, hi, dtype=np.int64) + phase) % len(seg)
        out = np.asarray(seg[idx], dtype=np.float32)  # fancy indexing copies (a lazy view reads the segment)
    # Fade envelope over the clip's whole length; only its varying regions are touched.
    length = total / sr
    env = clip_envelope(clip, length, declick_in=declick_in, declick_out=declick_out, xfade=xfade)
    a = min(total, int(np.ceil(env["in_end"] * sr)))
    b = max(a, total - int(np.ceil((length - env["out_start"]) * sr)) - 1)
    for r_lo, r_hi in ((0, a), (b, total)):
        r_lo, r_hi = max(r_lo, lo), min(r_hi, hi)
        if r_hi > r_lo:
            tau = np.arange(r_lo, r_hi, dtype=np.float64) / sr
            out[r_lo - lo:r_hi - lo] *= envelope_gain(tau, env).astype(np.float32)[:, None]
    g = clip_gain_linear(clip)
    if g != 1.0:
        out *= np.float32(g)
    return out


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


def _clip_extent(clip: dict, source: np.ndarray, sr: int) -> tuple[int, int]:
    """(start frame, frame count) of a clip as ``_clip_samples`` renders it, without rendering."""
    offset = max(0, int(round(_num(clip.get("offset"), 0.0) * sr)))
    seg_len = max(0, len(source) - offset)
    duration = _num(clip.get("duration"), 0.0)
    if duration > 0:
        seg_len = min(seg_len, int(round(duration * sr)))
    total = int(round(seg_len * max(0.0, _num(clip.get("loopCount"), 1.0)))) if seg_len else 0
    return max(0, int(round(_num(clip.get("startTime"), 0.0) * sr))), total


def _check_declared_length(tracks: list[dict]) -> None:
    """Refuse absurd projects before decoding anything (start + duration × loopCount)."""
    longest = 0.0
    for track in tracks:
        for clip in track.get("clips") or []:
            if not isinstance(clip, dict):
                continue
            span = max(0.0, _num(clip.get("duration"), 0.0)) * max(0.0, _num(clip.get("loopCount"), 1.0))
            longest = max(longest, max(0.0, _num(clip.get("startTime"), 0.0)) + span)
    if longest > MAX_RENDER_SECONDS:
        raise RenderTooLongError(longest)


def mix_down(project: dict, generations_dir: Path, normalize: bool = False, limit: bool = True,
             start: float | None = None, end: float | None = None) -> MixResult:
    """Render the project like the browser plays it (contract 2).

    gain(t) = masterVolume × track.volume × automation(t), with automation
    linearly interpolated, held flat outside its points, and 1 when there
    are none. Mute/solo follow engine semantics;
    reference tracks (``reference: true``) are left out. Pan uses the equal-power
    StereoPannerNode law. A track whose clips are all mono pans as mono, as a
    Web Audio graph does. Peak normalisation to -1 dBFS only happens when
    ``normalize``; otherwise anything over 0 dBFS is limited and reported.

    ``start``/``end`` (seconds) render only that window: clips outside it are skipped and
    past the end is silence. Peak, normalisation and limiting then describe the window.
    Tracks are rendered one at a time straight into the one mix buffer, so memory is about
    the mix plus one track, whatever the track count.

    Accepts both the engine.js getState() shape (muted, automation.points) and
    project format v2 (mute, automation list, pan, offset/duration, masterVolume).
    With ``limit=False`` the float mix is returned unclipped (for loudness mastering,
    which limits it afterwards).

    Raises MissingClipsError listing every clip file that doesn't exist, and
    RenderTooLongError past MAX_RENDER_SECONDS.
    """
    sr = MIX_SAMPLE_RATE
    # Reference tracks (track.reference, for A/B listening) are never part of a render.
    tracks = [t for t in (project.get("tracks") or []) if isinstance(t, dict) and t.get("reference") is not True]
    any_solo = any(t.get("solo") for t in tracks)
    active = [t for t in tracks if not _is_muted(t) and (not any_solo or t.get("solo"))]
    if end is not None and end > MAX_RENDER_SECONDS:
        raise RenderTooLongError(end)
    _check_declared_length(active)

    sources = _load_clips(active, generations_dir)
    master = _num(project.get("masterVolume"), 1.0)

    # Pass 1: what plays, and where (no audio rendered yet).
    plan: list[tuple[dict, list[tuple[dict, int, int, bool, bool, dict | None]]]] = []
    content_end = 0
    for track in active:
        clips = [c for c in (track.get("clips") or []) if isinstance(c, dict)]
        seams = seam_edges(clips)  # seamless seams (e.g. split halves) get no de-click
        placed = []
        for i, clip in enumerate(clips):
            if not clip.get("filename") or clip.get("mute") is True:
                continue
            c_start, n = _clip_extent(clip, sources[clip["filename"]], sr)
            if n == 0:
                continue
            seam_in, seam_out = seams.get(i, (False, False))
            placed.append((clip, c_start, n, not seam_in, not seam_out))
            content_end = max(content_end, c_start + n)
        if placed:
            # Overlapping audible clips crossfade (equal-power), as the browser plays them.
            spans = []
            for clip, _c_start, n, _di, _do in placed:
                t0 = max(0.0, _num(clip.get("startTime"), 0.0))
                spans.append((t0, t0 + n / sr))
            xf = crossfade_specs([p[0] for p in placed], spans)
            placed = [(*p, xf.get(k)) for k, p in enumerate(placed)]
            plan.append((track, placed))
    if content_end > MAX_RENDER_SECONDS * sr:
        raise RenderTooLongError(content_end / sr)

    w0 = 0 if start is None else max(0, int(round(start * sr)))
    w1 = max(w0, content_end) if end is None else max(w0, int(round(end * sr)))  # start past the end: empty
    if start is None and end is None and content_end == 0:
        return MixResult(np.zeros((sr, 2), dtype=np.float32), sr, float("-inf"), False, False)

    # Track effects (services/effects.py): a reverb tail or an EQ's settling reaches into the
    # window from before it, so a window is rendered with that much pre-roll and cropped.
    from composer.server.services import effects
    sends = {id(t): effects.sanitize_send(t.get("reverb")) for t, _ in plan}
    pre = effects.IR_SECONDS if any(sends.values()) else (
        effects.EQ_PREROLL if any(effects.sanitize_eq(t.get("eq")) for t, _ in plan) else 0.0)
    w0_out, w0 = w0, max(0, w0 - int(round(pre * sr)))
    send_bus = np.zeros((w1 - w0, 2), dtype=np.float32) if any(sends.values()) else None

    # Pass 2: render each track's clips inside the window, gain and pan it into the mix.
    mix = np.zeros((w1 - w0, 2), dtype=np.float32)
    for track, placed in plan:
        inside = [p for p in placed if p[1] < w1 and p[1] + p[2] > w0]
        if not inside:
            continue
        t_start = max(w0, min(p[1] for p in inside))
        t_end = min(w1, max(p[1] + p[2] for p in inside))
        stereo = any(sources[p[0]["filename"]].shape[1] == 2 for p in inside)
        mono = any(sources[p[0]["filename"]].shape[1] == 1 for p in inside)
        mixed = stereo and mono
        # Mixed mono + stereo, like the browser's panner input: while a stereo clip
        # plays, mono clips are up-mixed ("speakers": L = R = mono) and the stereo
        # pan law applies; elsewhere mono clips stay mono and use the mono pan law.
        # Column 0..1 = stereo sum, column 2 = mono sum.
        buf = np.zeros((t_end - t_start, 3 if mixed else (2 if stereo else 1)), dtype=np.float32)
        stereo_active = np.zeros(t_end - t_start, dtype=bool) if mixed else None
        for clip, c_start, n, declick_in, declick_out, xfade in inside:
            lo, hi = max(c_start, t_start), min(c_start + n, t_end)
            if hi <= lo:
                continue
            part = _clip_samples(clip, sources[clip["filename"]], sr, declick_in=declick_in,
                                 declick_out=declick_out, lo=lo - c_start, hi=hi - c_start, xfade=xfade)
            a, b = lo - t_start, lo - t_start + len(part)
            if not mixed:
                buf[a:b] += part
            elif part.shape[1] == 2:
                buf[a:b, :2] += part
                stereo_active[a:b] = True
            else:
                buf[a:b, 2] += part[:, 0]
            del part
        # The EQ comes first in the track's chain (model/effects.js), before automation and volume.
        buf = effects.apply_eq(buf, track.get("eq"), sr)
        send = sends.get(id(track), 0.0)

        gain = master * _num(track.get("volume"), 1.0)
        points = _automation_points(track)
        xp = [t * sr for t, _ in points]
        fp = [v * gain for _, v in points]
        pan = _num(track.get("pan"), 0.0)
        # Gain and pan block by block: the float64 frame numbers and the mono/stereo
        # temporaries are one block long, not one track long.
        for b0 in range(0, t_end - t_start, GAIN_BLOCK):
            b1 = min(t_end - t_start, b0 + GAIN_BLOCK)
            blk = buf[b0:b1]
            if points:
                # Absolute frames in float64: float32 can't hold frame numbers past 2^24.
                frames = np.arange(t_start + b0, t_start + b1, dtype=np.float64)
                blk *= np.interp(frames, xp, fp).astype(np.float32)[:, None]
            elif gain != 1.0:
                blk *= np.float32(gain)
            out = mix[t_start - w0 + b0:t_start - w0 + b1]
            # With a reverb send the track is panned into its own block first: the send taps it.
            dest = np.zeros_like(out) if send else out
            if stereo_active is None:
                _pan_into(dest, blk, pan)
            else:
                act = stereo_active[b0:b1]
                mono_col = blk[:, 2]
                _pan_into(dest, blk[:, :2] + np.where(act, mono_col, 0)[:, None], pan)
                _pan_into(dest, np.where(act, 0, mono_col)[:, None], pan)
            if send:
                out += dest
                send_bus[t_start - w0 + b0:t_start - w0 + b1] += dest * np.float32(send)
        del buf

    if send_bus is not None:
        mix += effects.apply_reverb(send_bus, sr)
        del send_bus
    if w0 != w0_out:
        mix = mix[w0_out - w0:]

    peak = float(max(mix.max(), -mix.min())) if len(mix) else 0.0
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


WAV_SUBTYPES = ("PCM_16", "PCM_24", "FLOAT")


def encode_mix(result: MixResult, fmt: str, subtype: str = "PCM_16") -> tuple[bytes, str, str]:
    """Encode to (bytes, media type, extension). MP3 needs ffmpeg on PATH (checked by the route).
    WAV: 16-bit, 24-bit or 32-bit float (which keeps peaks over 0 dBFS, e.g. unlimited stems)."""
    if fmt == "mp3":
        pcm = (np.clip(result.audio, -1.0, 1.0) * 32767).astype("<i2")
        seg = AudioSegment(pcm.tobytes(), frame_rate=result.sample_rate, sample_width=2, channels=2)
        buf = io.BytesIO()
        seg.export(buf, format="mp3", bitrate="320k")
        return buf.getvalue(), "audio/mpeg", "mp3"
    buf = io.BytesIO()
    sf.write(buf, result.audio, result.sample_rate, format="WAV",
             subtype=subtype if subtype in WAV_SUBTYPES else "PCM_16")
    return buf.getvalue(), "audio/wav", "wav"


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
