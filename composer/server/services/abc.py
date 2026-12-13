"""ABC scores (as ACE Music Flash writes them) to Standard MIDI Files.

No external tool: a parser for the part of ABC 2.1 a model writes (header fields, voices,
notes with accidentals and octave marks, lengths, rests and multi-bar rests, ties,
broken rhythm, tuplets, chords in brackets, chord symbols, inline fields and meter
changes) and a small type-1 SMF writer. Anything else (decorations, grace notes,
annotations, lyrics lines) is skipped, never an error.

Output: one MIDI track per voice that has notes, plus a "Chords" track built from the
chord symbols ("Am", "F#m7", "C/E"), each held until the next one in its voice.
"""
from __future__ import annotations

import re
import struct
from dataclasses import dataclass, field
from fractions import Fraction

PPQ = 480
SHARP_ORDER = "FCGDAEB"
LETTER_PC = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
# Fifths from C for each major tonic (negative = flats); modes shift relative to major.
MAJOR_FIFTHS = {"C": 0, "G": 1, "D": 2, "A": 3, "E": 4, "B": 5, "F#": 6, "C#": 7,
                "F": -1, "Bb": -2, "Eb": -3, "Ab": -4, "Db": -5, "Gb": -6, "Cb": -7}
MODE_SHIFT = {"maj": 0, "ion": 0, "mix": -1, "dor": -2, "m": -3, "min": -3, "aeo": -3,
              "phr": -4, "loc": -5, "lyd": 1}
CHORD_QUALITIES = [  # longest suffix first
    ("maj7", (0, 4, 7, 11)), ("m7b5", (0, 3, 6, 10)), ("dim7", (0, 3, 6, 9)), ("min7", (0, 3, 7, 10)),
    ("sus2", (0, 2, 7)), ("sus4", (0, 5, 7)), ("add9", (0, 4, 7, 14)), ("m7", (0, 3, 7, 10)),
    ("m6", (0, 3, 7, 9)), ("m9", (0, 3, 7, 10, 14)), ("min", (0, 3, 7)), ("dim", (0, 3, 6)),
    ("aug", (0, 4, 8)), ("maj", (0, 4, 7)), ("sus", (0, 5, 7)), ("7", (0, 4, 7, 10)), ("6", (0, 4, 7, 9)),
    ("9", (0, 4, 7, 10, 14)), ("m", (0, 3, 7)), ("+", (0, 4, 8)), ("o", (0, 3, 6)), ("", (0, 4, 7)),
]


@dataclass
class Note:
    start: Fraction      # in whole notes from the beginning
    length: Fraction
    pitch: int


@dataclass
class Voice:
    name: str
    notes: list[Note] = field(default_factory=list)
    chords: list[tuple[Fraction, list[int]]] = field(default_factory=list)  # (start, pitches)
    time: Fraction = Fraction(0)
    unit: Fraction = Fraction(1, 8)
    meter: Fraction = Fraction(1)
    key: dict[str, int] = field(default_factory=dict)        # letter -> semitone change
    bar_acc: dict[tuple[str, int], int] = field(default_factory=dict)


@dataclass
class Score:
    voices: dict[str, Voice]
    bpm: float                        # quarter notes per minute (Q:)
    meter: tuple[int, int]
    end: Fraction                     # the longest voice, in whole notes

    @property
    def seconds_per_whole(self) -> float:
        return 240.0 / self.bpm


def key_signature(value: str) -> dict[str, int]:
    """K: value ("Dm", "E", "Bb mix", "F#dor", "none") -> {letter: +1/-1}."""
    m = re.match(r"\s*([A-Ga-g])([#b]?)\s*([A-Za-z]*)", value or "")
    if not m:
        return {}
    tonic = m.group(1).upper() + m.group(2)
    mode = m.group(3).lower()[:3] if m.group(3) else "maj"
    if m.group(3).lower() in ("m", "min", "minor"):
        mode = "m"
    shift = MODE_SHIFT.get(mode, 0)
    # Fifths of the major key on this tonic, moved by the mode (D minor = D major - 3 = F).
    base = MAJOR_FIFTHS.get(tonic)
    if base is None:
        pc = (LETTER_PC[tonic[0]] + (1 if tonic.endswith("#") else -1 if tonic.endswith("b") else 0)) % 12
        f = (pc * 7) % 12
        base = f - 12 if f > 6 else f
    fifths = max(-7, min(7, base + shift))
    if fifths > 0:
        return {letter: 1 for letter in SHARP_ORDER[:fifths]}
    return {letter: -1 for letter in SHARP_ORDER[::-1][:-fifths]} if fifths < 0 else {}


def parse_fraction(text: str, default: Fraction) -> Fraction:
    m = re.match(r"\s*(\d+)\s*/\s*(\d+)", text or "")
    if m and int(m.group(2)):
        return Fraction(int(m.group(1)), int(m.group(2)))
    return default


def parse_meter(text: str) -> tuple[int, int]:
    t = (text or "").strip()
    if t == "C":
        return 4, 4
    if t == "C|":
        return 2, 2
    m = re.match(r"(\d+)\s*/\s*(\d+)", t)
    return (int(m.group(1)), int(m.group(2))) if m else (4, 4)


def parse_tempo(text: str) -> float | None:
    """Q:1/4=112 or Q:3/8=60 or Q:120 -> quarter notes per minute."""
    m = re.search(r"(\d+)\s*/\s*(\d+)\s*=\s*(\d+(?:\.\d+)?)", text or "")
    if m:
        return float(m.group(3)) * (int(m.group(1)) / int(m.group(2))) / 0.25
    m = re.search(r"(\d+(?:\.\d+)?)", text or "")
    return float(m.group(1)) if m else None


def chord_pitches(symbol: str) -> list[int] | None:
    """"Am", "F#m7", "Bbmaj7", "C/E" -> MIDI pitches around C3-C4, else None."""
    m = re.fullmatch(r"([A-G])([#b]?)([^/\s]*)(?:/([A-G])([#b]?))?", symbol.strip())
    if not m:
        return None
    root = LETTER_PC[m.group(1)] + {"#": 1, "b": -1, "": 0}[m.group(2)]
    intervals = dict(CHORD_QUALITIES).get(m.group(3))
    if intervals is None:
        return None
    base = 48 + root % 12
    pitches = [base + i for i in intervals]
    if m.group(4):
        bass = LETTER_PC[m.group(4)] + {"#": 1, "b": -1, "": 0}[m.group(5)]
        pitches.insert(0, 36 + bass % 12)
    return pitches


NOTE_RE = re.compile(r"(\^\^|\^|__|_|=)?([A-Ga-gzx])([,']*)(\d*)(/*)(\d*)")


def _length(num: str, slashes: str, den: str) -> Fraction:
    n = Fraction(int(num)) if num else Fraction(1)
    if slashes:
        d = int(den) if den else 2 ** len(slashes)
        n /= d
    return n


def parse(text: str) -> Score:
    """Parse an ABC tune into voices of notes (whole-note times)."""
    header_unit = Fraction(1, 8)
    meter = (4, 4)
    bpm = 120.0
    key: dict[str, int] = {}
    voices: dict[str, Voice] = {}
    current: Voice | None = None
    in_body = False

    def voice(name: str) -> Voice:
        if name not in voices:
            voices[name] = Voice(name=name, unit=header_unit, meter=Fraction(*meter), key=dict(key))
        return voices[name]

    def apply_field(letter: str, value: str, v: Voice | None) -> None:
        nonlocal header_unit, meter, bpm, key
        if letter == "L":
            unit = parse_fraction(value, header_unit)
            if v:
                v.unit = unit
            else:
                header_unit = unit
        elif letter == "M":
            meter_ = parse_meter(value)
            if v:
                v.meter = Fraction(*meter_)
            else:
                meter = meter_
        elif letter == "Q":
            q = parse_tempo(value)
            if q:
                bpm = q
        elif letter == "K":
            sig = key_signature(value) if value.strip().lower() != "none" else {}
            if v:
                v.key = sig
            else:
                key = sig

    for raw in text.splitlines():
        line = raw.split("%", 1)[0].rstrip()
        if not line.strip():
            continue
        fm = re.match(r"^([A-Za-z]):(.*)$", line)
        if fm:
            letter, value = fm.group(1), fm.group(2).strip()
            if letter == "V":
                name = value.split()[0] if value.split() else "1"
                if in_body or name in voices or current is not None:
                    current = voice(name)
                else:
                    voice(name)          # declared in the header
                continue
            if letter == "K" and not in_body:
                apply_field("K", value, None)
                for v in voices.values():
                    v.key = dict(key)
                in_body = True
                continue
            if letter == "w" or letter == "W":
                continue
            apply_field(letter, value, current if in_body else None)
            continue
        if not in_body:
            continue
        if current is None:
            current = voice("1")
        _parse_music(line, current, apply_field)

    end = max((v.time for v in voices.values()), default=Fraction(0))
    return Score(voices=voices, bpm=bpm, meter=meter, end=end)


def _parse_music(line: str, v: Voice, apply_field) -> None:
    i = 0
    n = len(line)
    last: Note | None = None
    tie_pending = False
    broken = Fraction(1)          # factor for the next note after > or <
    tuplet_left = 0
    tuplet_factor = Fraction(1)
    while i < n:
        ch = line[i]
        if ch in " \t\\y`":
            i += 1
            continue
        if ch == '"':
            j = line.find('"', i + 1)
            j = n if j < 0 else j
            symbol = line[i + 1:j]
            if symbol and symbol[0] not in "^_<>@":
                pitches = chord_pitches(symbol)
                if pitches:
                    v.chords.append((v.time, pitches))
            i = j + 1
            continue
        if ch in "!+":
            j = line.find(ch, i + 1)
            i = n if j < 0 else j + 1
            continue
        if ch == "{":
            j = line.find("}", i + 1)
            i = n if j < 0 else j + 1
            continue
        if ch == "[" and i + 2 < n and line[i + 1].isalpha() and line[i + 2] == ":":
            j = line.find("]", i)
            j = n if j < 0 else j
            apply_field(line[i + 1], line[i + 3:j], v)
            i = j + 1
            continue
        if ch == "[" and i + 1 < n and line[i + 1].isdigit():   # [1 [2 repeat endings
            i += 2
            continue
        if ch in "|:]":
            v.bar_acc.clear()
            i += 1
            continue
        if ch == "(" and i + 1 < n and line[i + 1].isdigit():
            p = int(line[i + 1])
            q = 3 if p in (2, 4, 8) else 2 if p in (3, 6) else p - 1
            tuplet_left, tuplet_factor = p, Fraction(q, p)
            i += 2
            while i < n and line[i] in ":0123456789":
                i += 1
            continue
        if ch in "()":
            i += 1
            continue
        if ch == "-":
            tie_pending = True
            i += 1
            continue
        if ch in "><":
            count = 1
            while i + count < n and line[i + count] == ch:
                count += 1
            longer = 2 - Fraction(1, 2 ** count)
            shorter = Fraction(1, 2 ** count)
            if last is not None:
                last.length *= longer if ch == ">" else shorter
                v.time = last.start + last.length
            broken = shorter if ch == ">" else longer
            i += count
            continue
        if ch == "Z":
            j = i + 1
            while j < n and line[j].isdigit():
                j += 1
            bars = int(line[i + 1:j]) if j > i + 1 else 1
            v.time += v.meter * bars
            last = None
            i = j
            continue
        if ch == "[":                                          # chord: [CEG]2
            j = line.find("]", i)
            if j < 0:
                break
            inner = line[i + 1:j]
            k = j + 1
            lm = re.match(r"(\d*)(/*)(\d*)", line[k:])
            outer = _length(*lm.groups()) if lm and lm.group(0) else Fraction(1)
            k += len(lm.group(0)) if lm else 0
            length = None
            start = v.time
            for nm in NOTE_RE.finditer(inner):
                note_len = _length(nm.group(4), nm.group(5), nm.group(6)) * outer
                if nm.group(2) not in "zx":
                    v.notes.append(Note(start, note_len * v.unit * broken * (tuplet_factor if tuplet_left else 1),
                                        _pitch(nm, v)))
                length = note_len if length is None else length
            step = (length or Fraction(1)) * v.unit * broken * (tuplet_factor if tuplet_left else 1)
            v.time = start + step
            last = v.notes[-1] if v.notes and v.notes[-1].start == start else None
            broken = Fraction(1)
            tuplet_left = max(0, tuplet_left - 1)
            tie_pending = False
            i = k
            continue
        m = NOTE_RE.match(line, i)
        if m:
            length = _length(m.group(4), m.group(5), m.group(6)) * v.unit * broken
            if tuplet_left:
                length *= tuplet_factor
                tuplet_left -= 1
            broken = Fraction(1)
            if m.group(2) in "zx":
                v.time += length
                last = None
                tie_pending = False
            else:
                pitch = _pitch(m, v)
                if tie_pending and last is not None and last.pitch == pitch and last.start + last.length == v.time:
                    last.length += length
                else:
                    last = Note(v.time, length, pitch)
                    v.notes.append(last)
                v.time += length
                tie_pending = False
            i = m.end()
            continue
        i += 1   # anything else: skip


def _pitch(m: re.Match, v: Voice) -> int:
    acc, letter, octave = m.group(1), m.group(2), m.group(3)
    upper = letter.upper()
    pitch = 60 + LETTER_PC[upper] + (12 if letter.islower() else 0)
    pitch += 12 * octave.count("'") - 12 * octave.count(",")
    slot = (upper, pitch)
    if acc:
        change = {"^": 1, "^^": 2, "_": -1, "__": -2, "=": 0}[acc]
        v.bar_acc[slot] = change
    else:
        change = v.bar_acc.get(slot, v.key.get(upper, 0))
    return max(0, min(127, pitch + change))


# ── MIDI ────────────────────────────────────────────────────────────────────

def _vlq(value: int) -> bytes:
    out = [value & 0x7F]
    value >>= 7
    while value:
        out.append(0x80 | (value & 0x7F))
        value >>= 7
    return bytes(reversed(out))


def _track(events: list[tuple[int, bytes]], name: str | None = None) -> bytes:
    data = b""
    if name:
        encoded = name.encode("utf-8")[:64]
        data += b"\x00\xff\x03" + _vlq(len(encoded)) + encoded
    now = 0
    for tick, msg in sorted(events, key=lambda e: (e[0], e[1][0] & 0xF0 == 0x90)):  # note-offs first
        data += _vlq(tick - now) + msg
        now = tick
    data += b"\x00\xff\x2f\x00"
    return b"MTrk" + struct.pack(">I", len(data)) + data


def to_midi(score: Score, *, bpm: float | None = None, max_seconds: float | None = None) -> bytes | None:
    """The score as a type-1 SMF, or None without notes. ``bpm`` replaces the score's tempo
    (the plan's tempo, which the audio follows); notes after ``max_seconds`` are dropped
    and the last ones cut there, so the MIDI covers the audio."""
    tempo = bpm or score.bpm
    limit = Fraction(max_seconds * tempo / 240.0).limit_denominator(10 ** 6) if max_seconds else None

    def ticks(t: Fraction) -> int:
        return int(round(t * 4 * PPQ))

    def clip(start: Fraction, length: Fraction) -> tuple[Fraction, Fraction] | None:
        if limit is not None:
            if start >= limit:
                return None
            length = min(length, limit - start)
        return (start, length) if length > 0 else None

    tracks = []
    channel = 0
    chord_events: list[tuple[int, bytes]] = []
    for voice in score.voices.values():
        events = []
        for note in voice.notes:
            span = clip(note.start, note.length)
            if span:
                events.append((ticks(span[0]), bytes([0x90 | channel, note.pitch, 90])))
                events.append((ticks(span[0] + span[1]), bytes([0x80 | channel, note.pitch, 0])))
        if events:
            tracks.append(_track(events, voice.name))
            channel = min(channel + 1, 8)
        for idx, (start, pitches) in enumerate(voice.chords):
            nxt = voice.chords[idx + 1][0] if idx + 1 < len(voice.chords) else max(voice.time, score.end)
            span = clip(start, nxt - start)
            if not span:
                continue
            for p in pitches:
                chord_events.append((ticks(span[0]), bytes([0x9A, p, 70])))
                chord_events.append((ticks(span[0] + span[1]), bytes([0x8A, p, 0])))
    if chord_events:
        # One chord track: the first voice with chord symbols leads; duplicates from other
        # voices at the same moment would double the notes, so keep one set per start.
        seen = set()
        unique = []
        for tick, msg in chord_events:
            key = (tick, msg[0] & 0xF0, msg[1])
            if key not in seen:
                seen.add(key)
                unique.append((tick, msg))
        tracks.append(_track(unique, "Chords"))
    if not tracks:
        return None
    usec = int(round(60_000_000 / tempo))
    num, den = score.meter
    conductor = [(0, b"\xff\x51\x03" + usec.to_bytes(3, "big")),
                 (0, b"\xff\x58\x04" + bytes([num, max(0, den.bit_length() - 1), 24, 8]))]
    header = b"MThd" + struct.pack(">IHHH", 6, 1, len(tracks) + 1, PPQ)
    return header + _track(conductor, "Score") + b"".join(tracks)


def abc_to_midi(text: str, *, bpm: float | None = None, max_seconds: float | None = None) -> bytes | None:
    return to_midi(parse(text), bpm=bpm, max_seconds=max_seconds)
