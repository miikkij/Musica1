"""ABC scores (ACE Music Flash) to MIDI: the parser on real Flash scores and hand-made edge cases."""
import io
from fractions import Fraction as F
from pathlib import Path

import pytest

from composer.server.services import abc

FIXTURES = Path(__file__).parent / "fixtures"


def notes(text, voice=None):
    score = abc.parse(text)
    v = score.voices[voice] if voice else next(iter(score.voices.values()))
    return [(n.start, n.length, n.pitch) for n in v.notes]


@pytest.mark.parametrize("value, sig", [
    ("C", {}), ("Am", {}), ("E", {"F": 1, "C": 1, "G": 1, "D": 1}), ("Em", {"F": 1}),
    ("Dm", {"B": -1}), ("Bb", {"B": -1, "E": -1}), ("F#dor", {"F": 1, "C": 1, "G": 1, "D": 1}),
    ("A mix", {"F": 1, "C": 1}), ("G lyd", {"F": 1, "C": 1}), ("Ebm", dict.fromkeys("BEADGC", -1)),
    ("none", {}), ("", {}),
])
def test_key_signatures(value, sig):
    assert abc.key_signature(value) == sig


def test_pitches_lengths_accidentals_and_octaves():
    text = "X:1\nL:1/8\nM:4/4\nK:G\nC c c' C, F ^F =F _B | F2 z2 G/ G/ G3/2 z/ |"
    got = notes(text)
    assert [p for _, _, p in got] == [60, 72, 84, 48, 66, 66, 65, 70, 66, 67, 67, 67]
    # F is sharp in G (66); ^F 66; =F natural 65 for the rest of the bar; the bar line resets it.
    assert got[8][:2] == (F(1), F(1, 4))                       # F2 at bar 2: 2 eighths
    assert [length for _, length, _ in got[9:]] == [F(1, 16), F(1, 16), F(3, 16)]


def test_ties_broken_rhythm_tuplets_and_chords():
    tied = notes("L:1/4\nK:C\nC2-C | D>E F<G |")
    assert tied[0] == (F(0), F(3, 4), 60)                      # C2-C: one note
    assert [n[1] for n in tied[1:]] == [F(3, 8), F(1, 8), F(1, 8), F(3, 8)]
    trip = notes("L:1/8\nK:C\n(3CDE F |")
    assert [n[1] for n in trip] == [F(1, 12)] * 3 + [F(1, 8)]
    chord = notes("L:1/4\nK:C\n[CEG]2 A |")
    assert chord == [(F(0), F(1, 2), 60), (F(0), F(1, 2), 64), (F(0), F(1, 2), 67), (F(1, 2), F(1, 4), 69)]


def test_multi_bar_rests_inline_fields_and_skipped_decorations():
    text = "M:3/4\nL:1/8\nK:C\nZ2 | !f! {g}C2 [M:2/4] Z | \"^annotation\" D | [K:D] F |"
    got = notes(text)
    assert got[0] == (F(3, 2), F(1, 4), 60)                    # after two 3/4 bars
    assert got[1] == (F(3, 2) + F(1, 4) + F(1, 2), F(1, 8), 62)   # after one 2/4 bar
    assert got[2][2] == 66                                     # F# in D


def test_chord_symbols_become_a_chord_track():
    assert abc.chord_pitches("Am") == [57, 60, 64]
    assert abc.chord_pitches("F#m7") == [54, 57, 61, 64]
    assert abc.chord_pitches("C/E") == [40, 48, 52, 55]
    assert abc.chord_pitches("Bbmaj7") == [58, 62, 65, 69]
    assert abc.chord_pitches("N.C.") is None and abc.chord_pitches("Hm") is None
    score = abc.parse('L:1/4\nK:C\n"C"z4|"G"z4|')
    v = next(iter(score.voices.values()))
    assert [(t, p[0]) for t, p in v.chords] == [(F(0), 48), (F(1), 55)]


def test_real_flash_scores():
    funk = abc.parse((FIXTURES / "flash_score.abc").read_text(encoding="utf-8"))
    assert funk.bpm == 112 and funk.meter == (4, 4) and set(funk.voices) == {"Vocal", "Ins"}
    assert not funk.voices["Vocal"].notes and len(funk.voices["Vocal"].chords) > 40   # rests with "E" chords
    ins = funk.voices["Ins"].notes
    assert ins[0] == abc.Note(F(1, 2), F(1, 8), 64)            # z8 E2 at L:1/16
    assert {n.pitch for n in ins[:12]} >= {59, 62, 64}         # B, =D (natural in E) E
    assert funk.voices["Vocal"].time == funk.voices["Ins"].time   # the voices stay aligned

    waltz = abc.parse((FIXTURES / "flash_score_waltz.abc").read_text(encoding="utf-8"))
    assert waltz.bpm == 90 and waltz.meter == (3, 4)
    vocal = [n.pitch for n in waltz.voices["Vocal"].notes[:6]]
    assert vocal == [74, 76, 77, 79, 81, 82]                   # d e f g a b, B flat in D minor
    assert waltz.voices["Vocal"].time == waltz.voices["Ins"].time


def test_midi_is_cut_to_the_song_and_readable():
    mido = pytest.importorskip("mido")
    text = (FIXTURES / "flash_score.abc").read_text(encoding="utf-8")
    data = abc.abc_to_midi(text, bpm=110, max_seconds=20)
    midi = mido.MidiFile(file=io.BytesIO(data))
    assert midi.type == 1 and [t.name for t in midi.tracks] == ["Score", "Ins", "Chords"]
    assert abs(midi.length - 20.0) < 0.01                       # the 90-bar plan, cut to the audio
    tempo = next(e.tempo for e in midi.tracks[0] if e.type == "set_tempo")
    assert tempo == round(60_000_000 / 110)
    full = mido.MidiFile(file=io.BytesIO(abc.abc_to_midi(text)))
    assert abs(full.length - 90 * 240 / 112) < 0.1             # uncut: the score's own tempo


def test_scores_without_notes_give_no_midi():
    assert abc.abc_to_midi("X:1\nK:C\nz4|Z2|") is None
    assert abc.abc_to_midi("not a score at all") is None
