"""Make songs with ACE Music V1 Flash through the Composer: prompts in, MP3s and a report out.

    uv run python tools/songs.py list [text]                     # the prompt library
    uv run python tools/songs.py show lofi-beat                  # one prompt, ready to copy into a file
    uv run python tools/songs.py lint my-songs.json              # check your own prompts before spending GPU time
    uv run python tools/songs.py make lofi-beat jazz-trio --takes 2
    uv run python tools/songs.py make --file my-songs.json --folder My_Album
    uv run python tools/songs.py make --file variants.json --takes 3 --seed 100 --seconds 60

The backend must be running (uv run python -m composer.server.app); ``make`` starts ACE Music when
needed and leaves it running unless ``--stop`` is given. Take n uses seed + n - 1 for every prompt,
so variants of one prompt with the same --seed can be compared fairly.

Results: generations/ACE-Music/MP3/<folder>/NN_Title[_takeN].mp3 plus songs.json (prompt, seed,
source WAV and measurements of every take). Running again with another folder never overwrites;
the original WAVs stay in generations/ACE-Music/Songs. The guide is docs/ace-music-prompting.md.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LIBRARY = ROOT / "composer" / "src" / "data" / "song-prompts.json"
MAX_CHARS = 4075            # the model reads 4,096 characters including 21 of its own headings
FADE_SECONDS = 6
TAG = re.compile(r"\s*\[[^\]]+\]\s*")
POLL_SECONDS = 3


# ── Prompts ──────────────────────────────────────────────────────────────────
def load_prompts(path: Path) -> list[dict]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    return data["prompts"] if isinstance(data, dict) else data


def lyrics_text(entry: dict) -> str:
    lyrics = entry.get("lyrics") or ""
    return (lyrics if isinstance(lyrics, str) else "\n".join(lyrics)).strip()


def full_caption(entry: dict) -> str:
    """The caption with key and tempo in front: ACE Music 0.3 missed the key less often that way."""
    facts = [str(entry["key"])] if entry.get("key") else []
    if entry.get("bpm"):
        facts.append(f"{entry['bpm']} BPM")
    caption = str(entry.get("caption") or "").strip()
    return f"{', '.join(facts)}. {caption}" if facts and caption else caption


def lint(entry: dict) -> list[tuple[str, str]]:
    """Problems in one prompt as (level, message); level "error" stops ``make``."""
    out: list[tuple[str, str]] = []
    caption, lyrics = str(entry.get("caption") or "").strip(), lyrics_text(entry)
    if not entry.get("id") or not entry.get("title"):
        out.append(("error", "needs an id and a title"))
    if not caption:
        return [*out, ("error", "needs a caption")]
    total = len(full_caption(entry)) + len(lyrics or "[Instrumental]")
    if total > MAX_CHARS:
        out.append(("error", f"caption and lyrics are {total} characters; the model cuts them at {MAX_CHARS}"))
    if len(caption) < 60:
        out.append(("warning", "short caption: name the style, the main instruments, their roles and the mood"))
    if len(caption) > 700:
        out.append(("warning", "long caption: the official examples stay under 600 characters"))
    seconds = float(entry.get("duration") or 60)
    if not 10 <= seconds <= 600:
        out.append(("error", "duration must be 10..600 seconds"))
    lines = [s.strip() for s in lyrics.splitlines() if s.strip()]
    sung = [s for s in lines if not TAG.fullmatch(s)]
    if lines and not sung:
        out.append(("error", "only section tags in the lyrics: the model replaces them with [Instrumental]; "
                             "leave the lyrics empty and tell the arrangement in the caption"))
    if not sung:
        if "instrumental" not in caption.lower():
            out.append(("warning", 'no lyrics: say "instrumental" in the caption'))
        return out
    if "instrumental" in caption.lower():
        out.append(("warning", "the caption says instrumental but there are lyrics"))
    if not TAG.fullmatch(lines[0]):
        out.append(("warning", "start the lyrics with a section tag such as [Verse 1]"))
    if any(re.fullmatch(r"\(?\s*(repeat\b.*|x ?\d)\s*\)?", s, re.I) or re.search(r"\b(x ?\d|repeat)\]$", s, re.I) for s in lines):
        out.append(("warning", "write repeated choruses out: the model sings what is written and repeats nothing"))
    for s in sung:
        if len(s) > 60:
            out.append(("warning", f"long line, likely rushed: {s[:40]}..."))
    words = sum(len(s.split()) for s in sung)
    if words / seconds > 2.5:
        out.append(("warning", f"{words} words in {seconds:.0f} s is a lot: lengthen the song or cut lines"))
    return out


# ── Composer API ─────────────────────────────────────────────────────────────
class ApiError(RuntimeError):
    pass


class Api:
    def __init__(self, base: str):
        self.base = base.rstrip("/")

    def __call__(self, path: str, body: dict | None = None, *, post: bool = False, timeout: float = 120) -> dict | list:
        data = json.dumps(body or {}).encode() if post or body is not None else None
        req = urllib.request.Request(self.base + path, data, {"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            raise ApiError(f"{path}: {e.code} {e.read().decode('utf-8', 'replace')[:300]}") from e
        except urllib.error.URLError as e:
            raise ApiError(f"The Composer backend does not answer at {self.base} ({e.reason}). "
                           "Start it: uv run python -m composer.server.app") from e

    def flash(self) -> dict:
        found = [g for g in self("/api/generators") if g["id"] == "ace_music"]
        if not found:
            raise ApiError("ACE Music is not configured (config.json: ace_music_cmd)")
        return found[0]

    def ensure_flash(self, wait: float = 900) -> None:
        state = self.flash()
        if not state["available"]:
            if state.get("state") not in ("starting", "warming"):
                self("/api/generators/ace_music/start", post=True)
            print("Loading ACE Music's models...", flush=True)
        t0 = time.monotonic()
        while not (state := self.flash())["available"]:
            if state.get("state") == "failed" or time.monotonic() - t0 > wait:
                raise ApiError(f"ACE Music did not start: {state.get('reason')}")
            time.sleep(POLL_SECONDS)

    def job(self, job_id: str) -> dict:
        while (job := self(f"/api/jobs/{job_id}"))["state"] in ("queued", "running"):
            time.sleep(POLL_SECONDS)
        return job


def request_body(entry: dict, seed: int, seconds: float | None = None, write_score: bool = True) -> dict:
    params = {"prompt": full_caption(entry), "lyrics": lyrics_text(entry), "seed": seed,
              "duration": seconds or entry.get("duration") or 60, "write_score": write_score}
    for ours, theirs in (("bpm", "bpm"), ("key", "key"), ("timeSignature", "time_signature")):
        if entry.get(ours):
            params[theirs] = entry[ours]
    return {"generator": "ace_music", "mode": "song", "params": params}


# ── Measuring and exporting ──────────────────────────────────────────────────
def measure(path: Path) -> dict:
    """Level facts of one take: they find broken takes, they don't judge the music."""
    import numpy as np
    import soundfile as sf

    x, sr = sf.read(path, dtype="float32", always_2d=True)
    mono = x.mean(1)
    step = sr // 10
    n = max(1, len(mono) // step)
    db = 20 * np.log10(np.sqrt((mono[:n * step].reshape(n, -1) ** 2).mean(1)) + 1e-6)
    body = float(np.median(db))
    five = [float(np.mean(db[i:i + 50])) for i in range(0, max(1, n - 49), 50)]
    side = float(np.std(x[:, 0] - x[:, -1]) / (np.std(x[:, 0] + x[:, -1]) + 1e-9))
    return {
        "seconds": round(len(mono) / sr, 1),
        "level_db": round(body, 1),
        "silent_seconds": round(float((db < body - 30).sum()) / 10, 1),
        "contrast_db": round(float(np.percentile(five, 90) - np.percentile(five, 10)), 1),  # loud against quiet parts
        "width": round(side, 2),                                                            # 0 = mono
        "ends_abruptly": bool(db[-2:].mean() > body - 15),
    }


def file_name(index: int, title: str, take: int, takes: int) -> str:
    plain = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode()
    slug = re.sub(r"\W+", "_", plain).strip("_") or "Song"
    return f"{index:02}_{slug}" + (f"_take{take}" if takes > 1 else "")


def export_mp3(src: Path, dst: Path, entry: dict, facts: dict, album: str, track: int) -> None:
    fade = []
    if facts["ends_abruptly"] and facts["seconds"] > 3 * FADE_SECONDS:
        fade = ["-af", f"afade=t=out:st={facts['seconds'] - FADE_SECONDS:.2f}:d={FADE_SECONDS}"]
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(src), *fade, "-ar", "48000",
                    "-c:a", "libmp3lame", "-b:a", "320k", "-metadata", f"title={entry['title']}",
                    "-metadata", f"album={album}", "-metadata", f"genre={entry.get('genre', '')}",
                    "-metadata", f"track={track}", "-metadata", "comment=AI-generated with ACE Music V1 Flash", str(dst)],
                   check=True)


def output_folder(generations: Path, folder: str) -> Path:
    if not re.fullmatch(r"[\w][\w .\-]*(/[\w][\w .\-]*)*", folder):
        raise ApiError(f"--folder {folder!r}: use letters, digits, spaces, - and _ (subfolders with /)")
    out = generations / "ACE-Music" / "MP3" / folder
    if (out / "songs.json").exists():
        raise ApiError(f"{out} already has a finished batch; give another --folder")
    return out


# ── Commands ─────────────────────────────────────────────────────────────────
def pick(entries: list[dict], ids: list[str]) -> list[dict]:
    if not ids:
        return entries
    by_id = {e["id"]: e for e in entries}
    unknown = [i for i in ids if i not in by_id]
    if unknown:
        raise ApiError(f"Unknown prompt(s): {', '.join(unknown)}. Known: {', '.join(by_id)}")
    return [by_id[i] for i in ids]


def report_lint(entries: list[dict]) -> bool:
    ok = True
    for e in entries:
        for level, message in lint(e):
            ok &= level != "error"
            print(f"{level}: {e.get('id', '?')}: {message}")
    return ok


def cmd_make(args, entries: list[dict]) -> int:
    if not report_lint(entries):
        return 1
    if shutil.which("ffmpeg") is None:
        raise ApiError("ffmpeg is needed on PATH for MP3")
    generations = ROOT / json.loads((ROOT / "config.json").read_text(encoding="utf-8")).get("generations_directory", "generations")
    out = output_folder(generations, args.folder or time.strftime("Songs_%Y%m%d_%H%M%S"))
    api = Api(args.url)
    api.ensure_flash()
    seed = args.seed if args.seed is not None else int(time.time()) % 1_000_000
    jobs = []
    for take in range(1, args.takes + 1):       # the first take of every song first: problems show early
        for i, e in enumerate(entries, 1):
            body = request_body(e, seed + take - 1, args.seconds, not args.no_score)
            jobs.append((i, e, take, body, api("/api/generate", body)["job_id"]))
    print(f"{len(jobs)} takes, {sum(j[3]['params']['duration'] for j in jobs) / 60:.0f} min of audio, seeds from {seed}", flush=True)
    out.mkdir(parents=True, exist_ok=True)
    rows, failed = [], 0
    for i, e, take, body, job_id in jobs:
        job = api.job(job_id)
        if job["state"] != "done":
            failed += 1
            print(f"FAILED {e['id']} take {take}: {job.get('error') or job['state']}", flush=True)
            continue
        wav = job["result"]["items"][0]["filename"]
        facts = measure(generations / wav)
        name = file_name(i, e["title"], take, args.takes)
        export_mp3(generations / wav, out / f"{name}.mp3", e, facts, args.album or out.name.replace("_", " "), i)
        rows.append({"file": f"{name}.mp3", "id": e["id"], "title": e["title"], "take": take, "wav": wav, "request": body["params"], **facts})
        # Written after every take, so an interrupted batch still has its report.
        (out / "songs.json").write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8", newline="\n")
        note = " (faded: it stopped mid-music)" if facts["ends_abruptly"] else ""
        print(f"{name}.mp3  {facts['seconds']} s  contrast {facts['contrast_db']} dB  width {facts['width']}"
              f"  silent {facts['silent_seconds']} s{note}", flush=True)
    if args.stop:
        api("/api/generators/ace_music/stop", post=True)
    print(f"{len(rows)} MP3s in {out}" + (f", {failed} failed" if failed else ""))
    return 1 if failed else 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="Make songs with ACE Music V1 Flash")
    sub = p.add_subparsers(dest="command", required=True)
    for name in ("list", "show", "lint", "make"):
        s = sub.add_parser(name)
        if name == "lint":
            s.add_argument("file", type=Path, nargs="?", default=LIBRARY)
            continue
        s.add_argument("ids", nargs="*")
        s.add_argument("--file", type=Path, default=LIBRARY, help="your own prompts (same format as the library)")
        if name == "make":
            s.add_argument("--takes", type=int, default=1)
            s.add_argument("--seed", type=int, help="take n uses seed + n - 1 (default: from the clock)")
            s.add_argument("--seconds", type=float, help="length for every song (default: each prompt's own)")
            s.add_argument("--folder", help="folder under generations/ACE-Music/MP3 (default: Songs_<time>)")
            s.add_argument("--album", help="album tag (default: the folder's name)")
            s.add_argument("--no-score", action="store_true", help="skip the written score")
            s.add_argument("--stop", action="store_true", help="stop ACE Music afterwards (frees the GPU)")
            s.add_argument("--url", default="http://127.0.0.1:8000")
    args = p.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        entries = load_prompts(args.file)
        if args.command == "lint":
            ok = report_lint(entries)
            print(f"{len(entries)} prompts checked")
            return 0 if ok else 1
        if args.command == "list":
            words = " ".join(args.ids).lower()
            for e in entries:
                if words in json.dumps(e, ensure_ascii=False).lower():
                    kind = "instrumental" if not lyrics_text(e) else f"vocals ({e.get('language') or '?'})"
                    print(f"{e['id']:<20} {e.get('genre', ''):<22} {e.get('bpm', '')} BPM, {e.get('key', '')}, {kind}")
            return 0
        chosen = pick(entries, args.ids)
        if args.command == "show":
            print(json.dumps(chosen, ensure_ascii=False, indent=2))
            return 0
        if args.takes < 1:
            raise ApiError("--takes must be 1 or more")
        return cmd_make(args, chosen)
    except (ApiError, OSError, ValueError, KeyError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
