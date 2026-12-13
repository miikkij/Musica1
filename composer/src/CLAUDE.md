# composer/src: the Composer frontend

Vanilla JS (ES modules) + Vite; the timeline is a custom Canvas engine. Pure logic lives in
`model/` (Vitest, no DOM/Web Audio); `engine/` is the timeline; `features/` are UI features.
Root rules (commands, conventions, release) are in the repository's CLAUDE.md; data formats
and the audio law the backend shares are in `docs/contracts.md`.

## Files

```
composer/src/
├── main.js                  # App entry: wiring, autosave, action registrations (shortcuts), help
├── actions.js               # Action registry: labels, shortcuts, run(); keydown, palette, hints read it
├── store.js                 # THE document + undo history + every mutating action (commit)
├── engine.js                # Timeline public API (re-exports engine/*), store subscriptions, initEngine
├── engine/                  # The timeline, split by concern (all share engine/state.js S)
│   ├── state.js             # S: mutable view/interaction state (zoom, scroll, selection, drag, canvases)
│   ├── constants.js         # Layout constants (ruler 40, header 160, gaps, handle sizes)
│   ├── geometry.js          # Track layout, time<->x, snap, hit tests (clip/edge/fade/marker/automation)
│   ├── selection.js         # Clip selection, clipboard ops, selected automation point
│   ├── view.js              # Mode, snap, zoom, scroll, ruler mode, follow, callbacks
│   ├── render.js            # requestDraw/overlay loops, static draw, track rows, scrollbar, meters
│   ├── draw-ruler.js / draw-header.js / draw-clip.js / draw-automation.js  # Drawing parts
│   ├── input.js             # mousedown (starts drags), hover, mouseup, dblclick, wheel
│   ├── drags.js             # DRAGS registry: {move(d, pos, e), end(d, e)} per drag type
│   └── placement.js         # Drops, file imports, insert at playhead
├── model/                   # Pure logic, no DOM/audio (unit-tested in test/)
│   ├── project.js           # Project format v2: serialize / deserialize / migrate
│   ├── history.js           # Snapshot undo/redo (cap 200, coalescing)
│   ├── timebase.js          # time<->px, bars<->seconds (time signature), snap
│   ├── loop.js              # Clip loop math, passes to schedule in a window
│   ├── clipedit.js          # Left trim, split, loop phase, sourcePositionAt (sample mapping)
│   ├── fades.js             # Equal-power clip fades + 5 ms de-click, scheduled envelope events
│   ├── selection.js         # Group move planning, rubber-band hits, group span
│   ├── markers.js           # Section markers: sanitise, section bounds, Duplicate Section plan
│   ├── ruler.js             # Ruler ticks (bars/beats or time), bar.beat.tick / mm:ss.mmm readouts
│   ├── tracklayout.js       # Track tops as prefix sums + binary-search hit test (engine rebuilds it per change)
│   ├── dragmath.js          # Loop-edge, fade-handle and loop-extend drag math (seconds, no pixels)
│   ├── trackheader.js       # Track header layout + hit tests, dB readout, pan knob drag, height limits
│   ├── meter.js             # Peak-meter ballistics, short-term loudness (LUFS) on preallocated buffers
│   ├── view.js              # Zoom limits, zoom to fit, follow-playhead paging
│   ├── savestate.js         # Dirty state (hash of the history snapshot), project-name rule
│   ├── exportopts.js        # Export dialog ranges, file name, /api/export query
│   ├── fuzzy.js             # Command palette fuzzy match + ranking
│   ├── keys.js              # Canonical shortcut strings (eventToKey, normalizeKey, formatKey)
│   ├── midi.js              # Dependency-free SMF parser (notes, tempo map), midiPathOf(clip)
│   ├── clipboard.js         # Clip copy/paste as data (relative tracks/times)
│   ├── automation.js        # Automation value at t, point edits, per-window events
│   ├── mix.js               # Contract 2 gain law, mute/solo, equal-power pan
│   ├── transport.js         # PlaybackClock (loop wraps), metronome, structureSignature
│   ├── peaks.js             # Multi-resolution min/max waveform peaks
│   ├── peak-codec.js        # Decode server int8 peaks into levels
│   ├── musickey.js          # Key parse/format/spelling/compatibility, projectKey, badge model, key dialog choices
│   ├── clipname.js          # displayName(filename, meta) / fullName(filename): short clip names
│   ├── libraryfilter.js     # Library search + folder/tempo/key chips, persisted filter state
│   ├── sidebarlayout.js     # Sidebar width limits, drag/keyboard resize, persisted prefs
│   ├── genresults.js        # Generate panel results, re-run requests (same/new seed)
│   ├── derived.js           # Re-render plans for stretched/transposed clips (derivedFrom)
│   ├── genform.js           # Generate panel form: modes, schema fields, request, tempo mismatch
│   ├── genhistory.js        # Generation history, variation groups, clip meta for drags
│   ├── genopts.js           # Sampler options: defaults + validation (untrusted input)
│   ├── regionai.js          # Timeline AI actions: sources, placement, menu states
│   ├── apierror.js          # Readable API error messages (FastAPI 422 arrays)
│   ├── jobs.js              # Job state folding, missing-job detection
│   ├── lru.js               # Byte-bounded LRU cache (pinned keys: never evicted, outside the budget)
│   ├── wavetiles.js         # Waveform tile geometry: fixed-width tiles of file time per zoom
│   ├── prompttags.js        # Prompt tag dictionary: autocomplete, random prompt, Prompt Guide
│   ├── toasts.js            # Toast stack policy (at most 4, errors dropped last)
│   ├── livepcm.js           # Listen-while-writing: which PCM chunk to fetch next (ACE Music)
│   ├── version.js           # Page vs server version: label, mismatch warning
│   ├── clienterrors.js      # Which page errors to report, rate limiter
│   └── ids.js               # UUIDs for tracks/clips
├── audio/
│   ├── context.js           # The shared AudioContext
│   ├── player.js            # Lookahead scheduler, loop, auto-stop, metronome
│   ├── mixer.js             # Live node graph per track (gain, automation, pan, master)
│   ├── buffers.js           # Decoded-audio LRU cache (1.5 GB + pinned timeline files), folder-safe clip URLs, 60 s fetch timeout
│   ├── envelope.js          # Applies fade envelope param ops to a clip GainNode
│   └── peaks-source.js      # Pluggable waveform peaks source (server, local fallback)
├── view/waveform.js         # Cached waveform tiles per file and zoom (model/wavetiles.js)
├── features/
│   ├── generate/            # Generate panel: panel.js (form/jobs/history), results.js, state.js, audition.js, live-listen.js
│   ├── library/             # Clip library (library.js), preview(.js, -ui.js), drag.js, exclusive.js, sidebar-layout.js
│   ├── region-ai.js         # Timeline AI actions (context menu) -> jobs -> placeGeneratedClip
│   ├── events.js            # The one shared EventSource (reconnects with backoff)
│   ├── jobs.js              # Jobs panel (progress, cancel) + trackJob(job) -> Promise<result>
│   ├── audio-tools.js       # BPM/key badges; Analyze, Match tempo, Transpose, Split to stems
│   ├── markers.js           # Marker prompts, colour swatches, section actions (select/duplicate/loop)
│   ├── meters.js            # Track + master meters, loudness readout (overlay loop, ≤ 30 fps)
│   ├── position.js          # LCD position readout in the transport bar
│   ├── project-status.js    # Project name, dirty dot, "Saved hh:mm", New/Load warnings, beforeunload
│   ├── export-dialog.js     # The export modal (format, loudness, range, file name, result)
│   ├── palette.js           # Command palette (Ctrl+K) over the action registry
│   ├── help.js              # Help dialog (H), shortcuts read from the action registry
│   ├── import.js            # Own audio: OS file drops on the timeline + "Import audio files..."
│   ├── autosave.js          # localStorage autosave: writes only on change, off until the restore finished
│   ├── midi-viewer.js       # Piano-roll dialog for a clip's MIDI + Download .mid
│   ├── track-color.js       # Track colour palette popover
│   ├── onboarding.js        # Empty-project card (three steps)
│   ├── peaks.js             # Plugs GET .../peaks into peaks-source
│   ├── version.js           # Page version (Vite define) vs GET /api/health; warns once on a mismatch
│   └── diagnostics.js       # window error/unhandledrejection -> server log + toast; Help > Copy diagnostics
├── sidebar.js               # Prompt tools (autocomplete as an ARIA combobox: Enter accepts, Tab leaves; guide; Options); re-exports the library API
├── minimap.js               # Overview strip with draggable viewport
├── toolbar.js               # Mode buttons, snap grid select, zoom, undo/redo buttons
├── context-menu.js          # Right-click menu: kinds, submenus (Loop/AI/Tempo & Key), keyboard nav, hints
├── project.js               # Save/load/new/export UI around model/project.js
├── toast.js                 # Toast notifications + dialog system
├── api.js                   # Fetch wrappers for all backend endpoints
├── style.css                # Dark theme CSS
└── chrome.css               # Ruler/header/meter/transport/menu/palette/dialog styles + a11y pass (loaded after style.css)
```

## Architecture and behaviour

- **Canvas-based timeline** — waveform-playlist was used initially but replaced with a custom Canvas engine (`engine.js`) because waveform-playlist doesn't support multiple clips per track or drag-between-tracks
- **Composer architecture (frontend):** `store.js` owns the document (`doc`: bpm, timeSignature, masterVolume, loopRegion, markers, tracks). Every edit goes through a store action or ends with `commit(label)`. Never mutate `doc` from UI code without committing. Gestures (drags) mutate live, call `touch()` for redraws, and commit **once on pointerup**. Continuous controls (master slider, BPM typing) commit with a `coalesceKey` that only merges the input events of one gesture or key burst (the master slider keys it per pointer press / key burst); header pan/volume drags commit once without a key, and double-click resets ("Reset track pan/volume") are their own step, so separate gestures never merge into one undo entry. Subscribers: `change` (redraw, mixer sync, reschedule), `history` (toolbar), `applied` (document replaced by load/undo: resync UI and playback). The timeline (`engine.js` + `engine/`) holds only view state, all of it in `engine/state.js` `S` (zoom, scroll, selection, drag, canvases); modules read and write `S.x` and never keep their own module-level `let`. A new drag type is an entry in `engine/drags.js` `DRAGS` plus the `S.dragState = { type, ... }` that starts it in `input.js` onMouseDown (`test/drags.test.js` checks the two match). Other modules keep importing from `engine.js`, the facade. **Async safety:** `loadDocument` / `applyProject` are superseded by a later load or New (they then change nothing and resolve `{stale: true}`; `isRestoring()` is true only for the newest load). Async work that writes into the document captures `documentGeneration()` first and gives up when it changed (`placeGeneratedClip`, `addClipFromLibrary`, Match tempo/Transpose, stems); drops during a load are refused. The engine registers a gesture finisher (`setGestureFinisher`): `commit`, `undo`, `redo` and async writers (`endGesture()`) end an active drag first, so a half-dragged state never lands in someone else's undo step. A drag also ends when the left button is no longer held or the window loses focus. Clip fetches time out after 60 s (`FETCH_TIMEOUT_MS`).
- **Selection model:** clip selection is view state in the timeline (`engine/selection.js`, state in `S.selection`) (a set of clip ids plus the last-clicked "primary" clip that single-clip features get from `getSelectedClip()`; `getSelectedClips()` returns all). It is never in the document or undo history; undo prunes ids that no longer exist, load/New clears it. Click selects one clip, Shift/Ctrl-click toggles, Ctrl+A selects all, Esc clears, and in Move mode a drag on empty timeline draws a rubber band. Dragging a selected clip moves the group (`model/selection.js` `planGroupMove`: the leftmost clip snaps, a track change applies only if every target track exists). Delete, D, S, Ctrl+C/X/V and the clip menu act on the whole selection (the menu only when the right-clicked clip is part of it). The clipboard is in memory (`model/clipboard.js`): paste goes to the snapped playhead, onto the source tracks or onto the track whose header was clicked last, creating tracks as needed. Every one of these is a single store action = one undo step.
- **Snap grid** (toolbar select, view pref `snap` in `localStorage.composer_view`): Bar, 1/2, 1/4, 1/8, 1/16 (note values at the quarter-note tempo, grid restarting at every bar line) or Off; `model/timebase.js` `snapTime`. It applies to move, left trim, loop-extend, loop region, Split Here, paste and library drops; Alt while dragging bypasses it. Fade lengths are never snapped.
- **Missing audio** never drops clips. They stay in the model flagged `missing`, are drawn as red hatched placeholders, are skipped by playback, are saved unchanged and are listed once in a toast. Autosave (`localStorage.composer_autosave`, v2 JSON) is paused until the startup restore finishes and while any restore runs. View prefs (zoom, loop, metronome, count-in) live in `localStorage.composer_view`.
- **Undo/redo:** snapshot history (`model/history.js`) of the document only (tracks, clips, automation, bpm, time signature, master, loop region), not zoom, scroll, selection, playhead, key/scale or generation options. Capped at 200 entries. Load/New reset it. Snapshots were chosen over Immer patches because the document is small and restoring a snapshot can't drift.
- **Playback** (`audio/player.js`) is a lookahead scheduler (25 ms timer, 100 ms window) driven by `PlaybackClock`. Loop wraps are window boundaries; clips sounding across the wrap get a 5 ms de-click ramp down into the loop end and up again at the loop start (`passesInWindow` `wrapOut`/`wrapIn`, playback only; export has no loop region). Mixer edits apply live via `setTargetAtTime` (only params whose target changed). Structural edits while playing (clips, fades, loop region, tempo) reschedule from the heard position: a committed change at once, a live drag at most every 120 ms (`LIVE_RESCHEDULE_MS`). Graph: source → clip gain (fade envelope) → automation gain → track gain (volume × mute/solo) → StereoPanner → master, i.e. contract 2, the same law as export.
- **Rendering:** two stacked canvases. `#timeline-canvas` is static and redrawn only on change through `requestDraw()`. `#timeline-overlay` (playhead, header level meters) is the only layer repainted during playback. `engine.addOverlayListener(fn)` hooks run at the start of every overlay frame (`features/position.js`, `features/meters.js`; a `true` return repaints the meter column); `setTrackMeterPainter` draws into each header's meter well. Waveforms are cached tiles per (file, zoom, tile of file time) from multi-resolution peaks (`model/wavetiles.js`; trimming, splitting and copies reuse them), and the first/repeat pass alpha multiplies the clip's own (a muted clip stays dimmed). Seams and crossfades come from a per-track memo (`model/fades.js` `makeEdgeMemo`, keyed by `edgeSignature`), so the scheduler and the redraw don't recompute them every tick. **Audio buffers:** the store pins every timeline file in the buffer LRU after each committed change (`pinBuffers`: never evicted, outside the 1.5 GB budget that previews and auditions share; files that lose their pin count as just used), `applySnapshot` reuses the replaced clips' buffers by filename, and the library calls `store.filesAvailable(listed files)` after each fetch, so a clip shown as missing loads again when its file comes back (restored take). Clips outside the visible x range are skipped; track tops come from `model/tracklayout.js`. The minimap redraws through `engine.addDrawListener` and a ResizeObserver (no polling). `audio/peaks-source.setPeaksProvider()` can plug in server-side peaks.
- **Clip URLs:** use `clipPathUrl()` from `audio/buffers.js` (encodes each path segment, keeps `/`).
- **Timeline geometry:** the ruler is 40 px: a 15 px marker lane on top, the loop band below it, then the bar/beat (or time) ticks (`model/ruler.js`). Track headers are 160 px wide; their controls come from `model/trackheader.js` `headerLayout(height)` (all hit targets ≥ 20 px). A track's height is the optional `height` (72..240 px, default 90) plus the automation lane. e2e geometry lives in `e2e/fixtures.js` `LAYOUT`.
- **Action registry (`src/actions.js`):** every command is registered once in `main.js` with `{id, label, group, keys, run, enabled?, keywords?, dispatch?, palette?}`. The document keydown handler runs `actionForEvent(e)` (shortcut strings are canonical, `model/keys.js`), the command palette (`Ctrl+K`, `features/palette.js`) lists the registry, and context-menu items (`setShortcutResolver`) and toolbar tooltips show `shortcutHint(id)`, so a shortcut is defined in one place. `Ctrl+B` is registered with `dispatch: false` because `features/library/sidebar-layout.js` owns that key. Add a new command there instead of another `keydown` listener. **While typing** (`model/keys.js` `textEntryKind` / `shortcutAllowedIn`): in a text input, textarea or contenteditable only `Ctrl+S` and `Ctrl+K` run (their browser defaults are prevented); `Ctrl+Z`/`Ctrl+Y` stay the field's own undo, and `Ctrl+B`, `Ctrl+A`, copy/paste and plain keys stay with the field. In a select, document undo/redo also work (a select has no undo of its own). Sliders, checkboxes and buttons keep every shortcut.
- **Clip gain** (`features/clip-gain.js`, clip menu Gain ▸ and the palette): "Clip Gain..." sets one dB value for the selection (`parseGainInput`), "Reset Gain", and "Match Loudness" (two or more clips: each gets `refLUFS + refGain − itsLUFS` from the file's analysed integrated loudness, measured on demand; `model/mix.js` `matchLoudnessGains`), each one undo step (`store.setClipGains`). Timeline labels show the gain and the waveform height follows it. Clipboard, split and AI sources keep it.
- **Bounce** (`features/bounce.js`): Bounce Track (track menu; the track as heard via `model/regionai.js` `trackSource` -> a new track right below at unity, the original track muted), Bounce Clips (clip menu; `clipsSource`: the selection at unity track gain, clips of one track stay together -> a new track below the first clip's track, the clips muted), Bounce Loop Region (timeline menu; `mixSource` of the region, else the whole mix; nothing muted). `store.placeBounced` places the file (whole file, no fades) in one undo step and refuses after New/Load (`expectGeneration`).
- **Reference tracks and A/B** (`features/reference.js`): the track menu toggles `track.reference` (one undo step; the header shows `REF ·`). Reference tracks are silent in playback and left out of export, bounce (`mixSource`) and per-track export. The transport's A/B button (shown only with a reference track; `R`) switches the mixer to the reference side (`player.setReferenceMode(on, gain)` -> `mixer.ab` -> `trackGain(track, tracks, ab)`), where only reference tracks play, at `referenceMatchGain(mixLUFS, refLUFS)` measured with `POST /api/loudness` (the mix: the project; the reference: its tracks alone at unity), cached per undo-history snapshot. A/B is view state; removing the last reference goes back to the mix.
- **Context menu:** items carry `data-kind` (`clip`, `track`, `timeline`, `ruler`, `marker`). Items with `data-group` (or a default group for feature actions in `ACTION_GROUPS`) live in the Loop ▸ / AI ▸ / Tempo & Key ▸ / Gain ▸ submenus; `addContextMenuItems(kind, items)` accepts an optional `group`. The menu is keyboard-operable (it stops key propagation while focused). In e2e, open a submenu with `openSubmenu(page, group)` and select items with `.ctx-item:not(.ctx-parent)` when matching by text.
- **Meters:** `audio/mixer.js` taps every strip after the panner and the master after its gain with a splitter + two AnalyserNodes (fftSize 2048, buffers preallocated), and the master again through a K-weighting pair (high shelf 1682 Hz +4 dB, high pass 38 Hz) for loudness. `features/meters.js` reads them at most 30 times a second while playing (`model/meter.js` ballistics, `ShortTermLoudness` over 3 s, no gating, so it is approximate) and idles when stopped. The mixer exists only while playing.
- **Save state:** `features/project-status.js` compares a hash of the current undo-history snapshot (`store.currentSnapshotJson()`) with the one recorded at the last Save/Load/New (`model/savestate.js`), plus a flag for non-undoable changes (rename, key, song length). It persists in `localStorage.composer_saved`, so a restored autosave that differs from the last save shows as dirty. New/Load ask (`showDialog`) only when dirty; `beforeunload` prompts only when dirty. Save uses the project name and asks only while Untitled (Save As in the palette). The unsaved-changes dialog offers Cancel / Save first / Discard (`confirmDiscard(..., {onSave})`; it goes on only if the save worked). Load and "Delete a saved project..." list projects newest first with their dates (`GET /api/project?details=true` → `[{name, modified, size}]`; the plain list stays a sorted name array); `DELETE /api/project/{name}` removes only the project file.
- **Dialogs:** `toast.js` dialogs and the feature dialogs (export, MIDI, palette) are `role="dialog"` `aria-modal`, use `trapFocus(container)` (Tab stays inside, focus returns to the opener on close; the listener is on the container, not `document`) and `preventDefault()` the keys they consume, so an Enter that closes a dialog can't re-activate the button that opened it. `dialogPrompt(title, value, {suggestions})` shows clickable presets; `showDialog(..., {onClose})` reports every close, and a button `action` that returns `false` keeps the dialog open (required fields). Save / Save As with a typed name that another saved project already has (case-insensitive) asks "Replace project?" first. Every `api.js` call goes through `request()` with a timeout (30 s; export 15 min, stretch 10 min, analyze/stems 2 min) that rejects with `err.timeout`. Disabled context-menu items toast their reason when activated. The jobs panel updates its rows in place.
- **Toasts:** at most 4 on screen (`model/toasts.js` `MAX_TOASTS`): a new toast drops the oldest non-error first (errors only when nothing else is left, never the newest); errors stay at least 8 s. The bottom-right stack is capped at the lower half of the window (`#toast-container` max-height, oldest clipped), so it never covers the ruler or the transport bar.
- **Library & sidebar** (`features/library/`):
  - The list is one Tab stop (roving tabindex: the focused or first row has `tabindex=0`); ↑/↓/Home/End move between rows; rows carry `aria-keyshortcuts` (Enter, Shift+Enter, F, K, Delete; K = the key badge, which is no Tab stop of its own). A refresh reuses every row whose signature (clip JSON, prefix, display name, relative time, project tempo/key, decorator epoch) is unchanged and moves only what changed, then gives focus back to the row that had it, so a live `clips_changed` never loses the keyboard position.
  - Rows show `displayName()` (`model/clipname.js`: cleaned prompt, else the file name without timestamp/hash/seed/metadata, max 5 words); the full file name, folder, duration and BPM/key are in the row tooltip. Rows carry `data-filename` (e2e selectors use it). Timeline labels may import the same `displayName`.
  - Search (name, file name, folder, prompt; all words must match) and chips (folder, ★ Favorites, Fits tempo ±0.5 BPM or half/double, Fits key = same pitch set) live in `model/libraryfilter.js`; the state persists in `localStorage.composer_library_filter`.
  - **Culling takes** (`features/library/takes.js`, `services/takes.py`): a row's ☆ button or `F` on the focused row stars it (`POST /api/clips/favorite`, stored server-side in `<cache>/library/favorites.json`, listed as `favorite: true`). ✕ or `Delete` on the focused row asks, then `DELETE /api/clips/{path}` moves the WAV and its MIDI/score siblings to `<generations>/.trash/<time>/<path>` (dot folders are never listed; nothing is removed for good) and the toast offers Undo (`POST /api/clips/restore {trash}`). Moves are `os.replace` (same volume, never a copy), siblings first and the WAV last, all under `filestate.LOCK`, rolled back on failure: a file Windows won't move because it is open (preview, analysis) answers 409 with a string `detail` ("in use right now, try again"), which the UI tells apart from the saved-projects 409 (`detail.projects`). **Cleanup** (`services/cleanup.py`, `routes/cleanup.py`, palette "Empty the trash..." / "Clean up unused stretched clips and stems...", `features/cleanup.js`): the trash is emptied only on request (or entries older than `trash_keep_days` at startup; default 0 = never); unused derived files (`Stretched/`, `Stems/` not in any saved project nor in the open one, which the page sends as `keep`) move to the trash, never deleted; at startup (`__main__` only, not in tests) a background sweep removes hashed cache files older than 180 days and the oldest beyond 512 MB (the per-file stores are not hashed names, so they stay). The clip-list memos (`library._meta_cache`, `analysis._meta_memo`) are keyed by clip path, one entry per file. **Per-file state** (`services/filestate.py`): the star, a manual key and generator facts register as stores (`take`/`put`, one RLock); a delete moves the take's entries to `.trash/<time>/.state.json` and a restore puts them back, so a new file that later gets the same name starts clean. A take used by a saved project answers 409 with the project names unless `?force=true`; the dialog also says how many timeline clips use it (they keep playing until a reload, then show as missing). Row `F`/`Delete` only act when the row got its focus from the keyboard (`trackKeyboardFocus`: a row keeps focus after a mouse drag onto the timeline, and then `F` must still zoom to fit and `Delete` delete timeline clips); when they act they stop propagation. `toast(msg, type, ms, {action: {label, run}})` shows one action button.
  - Preview (`preview.js`): one clip at a time on its own GainNode (0.8) on the shared AudioContext straight to the destination (the mixer graph only exists while the transport plays). Starting another preview or an Audition (`exclusive.js` slot), dragging a clip, or timeline Play stops it. Loop toggle: `composer_preview_loop`.
  - Every sidebar drag (library rows, Generate results) goes through `drag.js` (`clipPayload`, `attachClipDrag`), so the timeline gets the same payload.
  - Sidebar width 220-440 px (default 280), collapsed with Ctrl+B / the « button: `localStorage.composer_sidebar`. The timeline follows through its ResizeObserver.
  - Key badges use conventional spelling (`shortKey`/`spellKey`). Clicking one (library, timeline clip, or the clip menu's Set Key...) posts `POST /api/analyze/override {filename, key, scale}` (key null = back to detection). Overrides live in `<cache>/analysis/overrides.json` keyed by clip path; the clip list reports `meta.keySource: "manual"`, `POST /api/analyze` `key_source: "manual"` + `detected_key`. Timeline clips of the file get the key in one commit ("Set clip key", undoable). Undo semantics: the server override is the source of truth for the library and analysis, so after undo/redo every file whose timeline key changed has its override re-posted to match the restored clip meta (`model/musickey.js` `keyOverrideResync`; a non-manual key posts `key: null`, back to detection) and the library badge follows.
  - Generate results (`generate/results.js`): the last 6 finished jobs under the Generate button; history entries keep the `request` body so "Again (same seed)" / "New seed" can re-submit it.
- **Placing without dragging:** library and Generate result rows insert their clip at the snapped playhead on double-click or Shift+Enter (`drag.js` `attachClipInsert` → `engine.insertClipAtPlayhead`): on the track selected last, else a new track. Enter still previews.
- **Batch tools and palette:** Analyze, Match Project Tempo and Transpose act on the whole selection in one undo step (`renderDerivedMany`: renders one after another, applies all in one commit, nothing when the project changed); "Match all clips to the project tempo" is a palette command. `audioToolCommands()` and `regionActionCommands()` put the Tempo & Key tools, stems and the AI actions in the action registry. `Ctrl+Enter` generates and works while typing (it is in `TYPING_SHORTCUTS`; no shortcut runs while a dialog is open).
- **Per-track export:** the export dialog's Files option "One file per track (stems)" exports every heard track (mute/solo as in playback) as its own single-track project, same range and master, no loudness target and **not limited** (`?limit=false`), named `<name> - <track>` (`model/exportopts.js` `trackStemExports`), so the stems add up to the unlimited mix (pytest checks it to 1e-5). The dialog's WAV row picks 16-bit, 24-bit (default) or 32-bit float (`?subtype=PCM_16|PCM_24|FLOAT`, backend default PCM_16); an unlimited render whose peaks exceed 0 dBFS in an integer WAV or MP3 warns that they were clipped and suggests float.
- **Timeline AI actions:**
  - **Menus:** the clip menu's AI ▸ submenu has Regenerate Region, Extend Clip, Rewrite From Playhead, Cover in Another Style, Add Part Over Region and Extract Instrument; the empty-timeline menu has Add Part and Full Song Draft.
  - **Sources** are sent as `{project, start, end}` and rendered server-side with the contract-2 mix (`common.render_source`), so trimmed or looped clips are sent exactly as heard. A clip on its own is rendered at unity gain; Add Part sends the audible mix of the region.
  - **Placement** (`model/regionai.js`):
    - repaint: only the region is placed (cut from the full-length result via the clip `offset`), on a new track; only the original **clip** is muted (`clip.mute`), the rest of its track keeps playing.
    - extend: appended on the same track, with `offset` = source length.
    - add part: a new track at the region start.
  - One `placeGeneratedClip()` store action = one undo entry. It takes `expectGeneration` (`documentGeneration()` when the action started, bumped by `loadDocument`/`clearDocument`): after New/Load, or when the target track was deleted, the result is not placed (`StaleDocumentError`); it stays in the library and a toast names the file. The generator is re-fetched after the action's dialogs.
  - Menu items are greyed out with the reason when no available generator has the capability.
  - `POST /api/export` also takes `start`/`end`.

## Tests

- Vitest (`composer/test/`, node mode) covers `src/model/*`; Playwright (`composer/e2e/`) runs the page against Vite with `/api` mocked per test (`e2e/fixtures.js` `mockApi`; clip, project-list and health responses have the real keys from `e2e/api-shapes.json`, which pytest checks against the backend). `e2e/integration/` runs the built page against the real backend (`npm run e2e:integration`).
- In dev builds the app exposes a read-only `window.__musica = { getState, getHistory, getTransport }` hook for tests and the console (not in the built page, so integration tests assert through the DOM and the API).
- The "autosave resumes after a failed restore" e2e test injects the failure (a throwing select setter), because no stored document makes the sanitising loader throw. `E2E_PORT=4183 npm run e2e` runs a second checkout's suite alongside (default port 4173).
