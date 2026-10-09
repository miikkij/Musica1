import librosa
import numpy as np
import soundfile as sf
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


def _get_automation_volume_at(points: list[dict], time_s: float) -> float:
    """Linear interpolation of automation volume at a given time (seconds).
    Returns 1.0 if no points exist.
    """
    if not points:
        return 1.0
    if time_s <= points[0]["time"]:
        return points[0]["value"]
    if time_s >= points[-1]["time"]:
        return points[-1]["value"]
    for i in range(len(points) - 1):
        t0, v0 = points[i]["time"], points[i]["value"]
        t1, v1 = points[i + 1]["time"], points[i + 1]["value"]
        if t0 <= time_s <= t1:
            t = (time_s - t0) / (t1 - t0) if t1 != t0 else 0
            return v0 + t * (v1 - v0)
    return points[-1]["value"]


def _apply_automation(audio: AudioSegment, points: list[dict], start_time_s: float) -> AudioSegment:
    """Apply volume automation to an audio segment by processing in small chunks."""
    if not points:
        return audio

    chunk_ms = 50  # 50ms chunks for smooth automation
    result = AudioSegment.empty()
    total_ms = len(audio)

    for pos_ms in range(0, total_ms, chunk_ms):
        end_ms = min(pos_ms + chunk_ms, total_ms)
        chunk = audio[pos_ms:end_ms]

        # Get automation volume at the midpoint of this chunk
        mid_time_s = start_time_s + (pos_ms + (end_ms - pos_ms) / 2) / 1000.0
        vol = _get_automation_volume_at(points, mid_time_s)

        if vol <= 0.001:
            result += AudioSegment.silent(duration=end_ms - pos_ms, frame_rate=audio.frame_rate)
        else:
            vol_db = 20 * np.log10(vol)
            result += chunk + vol_db

    return result


def mix_down(tracks: list[dict], generations_dir: Path, bpm: float) -> AudioSegment:
    """Mix all tracks into a single AudioSegment.

    Expected track format (from engine.js getState()):
      { volume, muted, solo, automation: { points: [{time, value}] },
        clips: [{ filename, startTime, loopCount }] }
    """
    any_solo = any(t.get("solo", False) for t in tracks)
    active_tracks = []
    for t in tracks:
        if t.get("muted", False):
            continue
        if any_solo and not t.get("solo", False):
            continue
        active_tracks.append(t)

    if not active_tracks:
        return AudioSegment.silent(duration=1000)

    # Calculate total duration
    max_end_ms = 0
    for track in active_tracks:
        for clip in track.get("clips", []):
            filepath = safe_join(generations_dir, clip["filename"])
            if not filepath.exists():
                continue
            audio = AudioSegment.from_wav(str(filepath))
            loop_count = clip.get("loopCount", 1)
            start_ms = int(clip["startTime"] * 1000)
            clip_dur_ms = len(audio) * loop_count
            end_ms = start_ms + int(clip_dur_ms)
            if end_ms > max_end_ms:
                max_end_ms = end_ms

    mix = AudioSegment.silent(duration=max_end_ms, frame_rate=44100)

    for track in active_tracks:
        volume = track.get("volume", 1.0)
        auto_points = []
        automation = track.get("automation")
        if automation and automation.get("points"):
            auto_points = automation["points"]

        for clip in track.get("clips", []):
            filepath = safe_join(generations_dir, clip["filename"])
            if not filepath.exists():
                continue
            audio = AudioSegment.from_wav(str(filepath))
            if audio.channels == 1:
                audio = audio.set_channels(2)
            if audio.frame_rate != 44100:
                audio = audio.set_frame_rate(44100)

            loop_count = clip.get("loopCount", 1)
            # Loop the audio
            if loop_count > 1:
                full_loops = int(loop_count)
                looped = audio * full_loops
                # Handle fractional loops
                frac = loop_count - full_loops
                if frac > 0:
                    partial_ms = int(len(audio) * frac)
                    looped += audio[:partial_ms]
                audio = looped

            start_time_s = clip["startTime"]
            start_ms = int(start_time_s * 1000)

            # Apply static track volume
            if volume < 0.999:
                volume_db = 20 * np.log10(max(volume, 0.001))
                audio = audio + volume_db

            # Apply volume automation
            if auto_points:
                audio = _apply_automation(audio, auto_points, start_time_s)

            mix = mix.overlay(audio, position=start_ms)

    # Normalize to -1dB peak
    if mix.dBFS != float("-inf"):
        change_in_dBFS = -1.0 - mix.max_dBFS
        mix = mix.apply_gain(change_in_dBFS)

    return mix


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
