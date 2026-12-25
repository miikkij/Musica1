# Known limitations and what exists

## Known limitations

- Track effects are an EQ and a reverb send only: no compressor (Web Audio's DynamicsCompressorNode isn't specified precisely enough for export to match it) and no separate mixer view (Track Effects is a per-track dialog). The browser plays the reverb's impulse response resampled to its own rate (usually 48 kHz), export at 44.1 kHz, so the tails are alike but not sample-identical. Effects are heard only while the transport plays (library previews are dry).
- Recording latency compensation uses what the browser reports (input + output latency); interfaces that report nothing need the manual offset (palette). Recording always plays one straight pass (loop off).
- MIDI clips play six built-in instruments (an additive synth on the server); no SoundFonts, velocity editing or MIDI input yet.
- Take lanes: takes can't be dragged between lanes or in time (comp them, or move a clip to a new lane); comping uses the loop region or the whole take clip.
- Select mode only sets the loop region (multi-clip selection is Move mode's rubber band, or Shift/Ctrl-click)
- The clip clipboard lives in the page: it doesn't survive a reload and can't paste into another browser tab
- A split is transparent (its halves meet at a seamless seam); a left-edge trim still adds the 5 ms de-click ramp at the new edge. Export positions each clip by rounding its own start and length to samples, so a split at a time that isn't on the 44.1 kHz export sample grid can repeat or skip one sample at the seam
- Fade lengths are free (not snapped). Fades are in timeline seconds: stretching a clip (Match tempo) keeps them as they were
- Undo doesn't cover key/scale, song length or generation options (deliberately not document edits)
- Edits to clips while playing reschedule from the current position, which can cause a tiny audible seam at the edit
- Count-in plays only at play start, not on loop wraps. The metronome isn't rendered into exports
- Waveform peaks come from the backend. Only when that fails are they computed on the main thread (about 4 ms per 15 s clip). The browser keeps server peaks per filename for the session, so a file overwritten in place keeps its old waveform until reload
- Key detection is a chroma/profile estimate: it often names the relative major/minor or the dorian neighbour, and has no notion of modulation. BPM for non-loop audio relies on the beat tracker alone
- Stems: the BS-RoFormer preset (audio-separator CLI) is only tested with a fake CLI. The Demucs presets were verified on real clips, but separation quality was not measured
- Background analysis covers every listed clip once (about 1 s CPU each); a very large library takes a while to fill in
- Every export measures loudness and true peak (about 2 s per 3-minute mix)
- The minimap only scrolls horizontally when clicked or dragged; vertical scrolling is via wheel or scrollbar
- Foundation-1 only generates at 100/110/120/128/130/140/150 BPM. For other project tempos the panel's "match tempo" option stretches the takes (no longer bit-exact with the model's output; the MIDI stays at the generated tempo, `meta.sourceMidi`). One-shots ignore the tempo
- RC Gradio Variations default to 4 takes (`count`, 2..8)
- Cancelling a generation can't abort a Gradio take that already started or an ACE-Step task: the job holds the GPU until the backend finished (at most 5 min), then ends as cancelled
- RC Gradio progress during sampling is an estimate (upstream reports no step progress). The queue position is exact
- ACE-Step turbo + base + Gradio don't all fit fully resident on one 24 GB GPU when other apps also use VRAM: `start_ace_step.bat` defaults to `ACESTEP_OFFLOAD_TO_CPU=true`; `ACE_STEP_NO_BASE=1` skips the base model (no Add Part / Extract)
- ACE-Step lego/extract output quality, and how well repaint/extend seams fit musically, have only been checked by ear. Regenerated regions are placed on their own track with 10 ms edges; to crossfade one into the original, move it onto the original's track so the two overlap
- Generation meta (prompt, seed, match-tempo source) is attached to library drags only for clips generated in this browser (`localStorage.composer_gen_history`). The MIDI path comes from the backend, so everyone gets it
- "Again (same seed)" needs a known seed: RC Gradio loops/one-shots generated with seed -1 don't report the seed Gradio picked, so only "New seed" is offered for them (variations pick and report their seeds)
- Projects and autosaves saved before the key became optional usually store `keyNote: "C"`, so they keep C minor (and its tints) until the key is set to "–"
- Export approximates the browser's mixed mono/stereo up-mix by clip spans; the browser decides per 128-frame render quantum, so the first/last milliseconds of an overlap can differ slightly
- Meters read the analysers at 30 fps from a 2048-sample window; very short peaks between reads can be missed. The loudness readout is an ungated BS.1770-style short-term value through BiquadFilter K-weighting (approximate); export reports the real integrated LUFS
- Track volume is a 0..1 gain, so the header's dB readout tops out at 0 dB (no +6 dB headroom on the fader)
- Duplicate Section copies only clips that start inside the section; a clip that starts earlier and runs into it is neither copied nor shifted
- The MIDI viewer shows the basic-pitch MIDI as written (always 120 BPM, 4/4 in the file); the grid uses the clip's tempo. "Show MIDI" is in the timeline clip menu only (library rows have no menu entry)
- The leave-page prompt appears whenever the project is dirty, even though the autosave would restore the work
- ACE Music Flash: songs, variations, retake, score-to-MIDI and listening while it writes are wired in (covers of clips other than Flash songs need SheetSage2, whose weights are non-commercial, and cover the clip's whole file, not just the part placed on the timeline); listening only helps for longer songs (Flash writes the score first, then the audio comes fast); the MIDI follows the model's score, which it doesn't always play exactly; a song stopped in ACE Music's own page ends the Musica1 job as an error. Next to the Gradio model both fit on a 24 GB GPU (low-VRAM mode), but each generates more slowly while the other is loaded; nothing unloads either one automatically (Stop in the Generate panel does)
- Stable Audio 3 isn't wired in (gated weights; see `docs/superpowers/specs/2026-10-09-sa3-feasibility.md`)


## What exists (feature overview)

History of each phase: `CHANGELOG.md` ("Musica1" section).

- **Backend:** clips (recursive library, Send to Composer, import, favourites, trash and restore), SSE events, jobs, generators (RC Gradio, ACE Music Flash with Start/Stop and SheetSage2 covers, ACE-Step), analysis, stretch/transpose, stems, peaks, project save/load/delete, export with loudness target and per-track stems, bounce, loudness measurement, MIDI rendering (built-in synth), track EQ/reverb rendering, cleanup, diagnostics log; path safety, Host and cross-site checks
- **Timeline:** canvas engine with multi-clip tracks, drag from the library (new track below), move between tracks, loop-extend by the right edge, snap grid, short clip labels (full name in the tooltip), minimap, vertical/horizontal scroll and zoom, waveform bitmaps, missing-clip placeholders, BPM/key badges
- **Editing:** undo/redo for every document edit, left-edge trim (also on loops), split (S / Split Here), clip fades with handles, crossfades, multi-clip selection (click, Shift/Ctrl-click, rubber band, Ctrl+A), group moves, copy/cut/paste, duplicate/delete, Loop x2/x4/Loop to Fill, per-clip mute, clip gain and Match Loudness, take lanes and comping, bounce (track, clips, loop region), MIDI clips with a piano roll, track rename/reorder/delete, volume automation lanes, snap grid (bar to 1/16, Alt to bypass), keyboard-only timeline
- **Mixer and transport:** volume (dB readout), pan knob, mute/solo, master (all live), track EQ and reverb send, reference tracks with level-matched A/B, track colours and heights, per-track and master meters with clip light and ≈ LUFS, position readout, loop region, metronome with count-in, time signature, auto-stop, microphone recording (latency-compensated)
- **View and chrome:** bars/beats or time ruler, section markers with section actions, zoom to fit, follow playhead, command palette, context-menu submenus with shortcut hints, project name with dirty state, MIDI viewer, empty-project card, keyboard/focus/contrast pass outside the sidebar
- **Generation:** Generate panel (generator/mode selectors, schema form, jobs with progress/cancel, history, variations with Audition, match tempo for unsupported BPMs, sampler Options dialog, prompt guide, random prompt, autocomplete, listening while ACE Music writes), timeline AI actions (Regenerate Region, Extend Clip, Add Part, Extract Instrument, Full Song Draft, Rewrite From Playhead, Edit Part of Song, Cover in Another Style), takes into the loop region, section prompts with section takes
- **Audio tools:** Analyze, Match Project Tempo, Transpose, Split to Stems
- **Project:** format v2 with migration (markers, track heights, takes, effects, MIDI clips), autosave to localStorage, New/Save/Save As/Load/Delete with an unsaved-changes guard, export dialog (WAV 16/24/32-bit float or MP3, LUFS target, whole song / loop / section, one mix or one file per track, file name)
- **Tests:** pytest (backend), Vitest (src/model), Playwright (mocked API), integration (built page + real backend), nightly real-model and perf tests
