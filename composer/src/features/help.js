/**
 * The Help dialog (H). Shortcuts come from the action registry (src/actions.js), so the
 * dialog always shows the keys that really run each command.
 */
import { getAction } from '../actions.js';
import { formatKey } from '../model/keys.js';
import { dialogInfo } from '../toast.js';
import { versionText } from './version.js';
import { copyDiagnostics } from './diagnostics.js';

/** <kbd> tags for an action's shortcuts, straight from the registry (src/actions.js). */
/** Server-provided text (the version) goes into the help HTML escaped. */
function escapeText(str) {
  return String(str).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function keysOf(id) {
  const a = getAction(id);
  return a ? a.keys.map(k => `<kbd>${formatKey(k)}</kbd>`).join(' / ') : '';
}

export function showHelp() {
  const done = dialogInfo('Composer — Help', `
    <h4>Modes</h4>
    <table>
      <tr><td>${keysOf('mode-cursor')}</td><td>Cursor mode — click timeline to seek</td></tr>
      <tr><td>${keysOf('mode-move')}</td><td>Move mode — drag clips (the whole selection) and between tracks, trim and loop edges, fades; drag on empty timeline to select clips</td></tr>
      <tr><td>${keysOf('mode-select')}</td><td>Select mode — drag to set the loop region</td></tr>
    </table>

    <h4>Playback</h4>
    <table>
      <tr><td>${keysOf('play')}</td><td>Play / Stop</td></tr>
      <tr><td>${keysOf('seek-start')}</td><td>Seek to start</td></tr>
      <tr><td>Click ruler</td><td>Seek to position</td></tr>
      <tr><td>${keysOf('loop')}</td><td>Loop on/off (loops the region drawn in Select mode)</td></tr>
      <tr><td>${keysOf('metronome')}</td><td>Metronome on/off (Count-in adds one bar of clicks first)</td></tr>
      <tr><td>Drag loop edges</td><td>Adjust the loop region on the ruler; double-click the band to clear it</td></tr>
      <tr><td>Position readout</td><td>Bar.beat.tick and mm:ss.mmm of the playhead; click to swap which one is large</td></tr>
    </table>
    <p>Playback stops by itself at the end of the arrangement unless looping.</p>

    <h4>Editing</h4>
    <table>
      <tr><td>${keysOf('undo')}</td><td>Undo</td></tr>
      <tr><td>${keysOf('redo')}</td><td>Redo</td></tr>
      <tr><td>Click / <kbd>Shift</kbd> or <kbd>Ctrl</kbd>+click</td><td>Select a clip / add or remove it from the selection</td></tr>
      <tr><td>${keysOf('select-all')} / ${keysOf('clear-selection')}</td><td>Select all clips / clear the selection</td></tr>
      <tr><td>${keysOf('split')}</td><td>Split the selected clip(s) at the playhead</td></tr>
      <tr><td>${keysOf('duplicate')}</td><td>Duplicate the selection (placed right after it)</td></tr>
      <tr><td>${keysOf('delete')}</td><td>Delete the selection</td></tr>
      <tr><td>${keysOf('copy')} / ${keysOf('cut')} / ${keysOf('paste')}</td><td>Copy / cut / paste clips; paste goes to the playhead, on the same tracks or on the track whose header you clicked</td></tr>
      <tr><td><kbd>Alt</kbd>+drag</td><td>Move, trim or loop without snapping</td></tr>
      <tr><td>Drag left edge</td><td>Trim the clip start (the audio stays in place)</td></tr>
      <tr><td>Drag right edge</td><td>Loop / shorten the clip</td></tr>
      <tr><td>Drag top corners</td><td>Fade in / fade out (double-click a handle to remove the fade)</td></tr>
      <tr><td>Right-click clip</td><td>Context menu: Split Here, Duplicate, Mute, Loop ▸, AI ▸, Show MIDI, Tempo &amp; Key ▸ (Analyze, Set Key, Match Tempo, Transpose), Delete; acts on the whole selection. Arrow keys, Enter and Esc work in it</td></tr>
    </table>

    <h4>Timeline from the keyboard</h4>
    <p>Tab to the timeline (or click it); then:</p>
    <table>
      <tr><td>${keysOf('tl-prev')} ${keysOf('tl-next')}</td><td>Previous / next clip on the track</td></tr>
      <tr><td>${keysOf('tl-up')} ${keysOf('tl-down')}</td><td>A clip on the track above / below</td></tr>
      <tr><td>${keysOf('tl-nudge-left')} ${keysOf('tl-nudge-right')}</td><td>Move the selected clips one snap-grid step (0.1 s with Snap off)</td></tr>
      <tr><td>${keysOf('tl-track-up')} ${keysOf('tl-track-down')}</td><td>Move the selected clips to the track above / below</td></tr>
      <tr><td>${keysOf('tl-end-shorter')} ${keysOf('tl-end-longer')}</td><td>Trim or extend the clip end (extending loops it)</td></tr>
      <tr><td>${keysOf('tl-start-earlier')} ${keysOf('tl-start-later')}</td><td>Extend or trim the clip start</td></tr>
      <tr><td>${keysOf('tl-fade-in-more')} ${keysOf('tl-fade-in-less')} / ${keysOf('tl-fade-out-more')} ${keysOf('tl-fade-out-less')}</td><td>Fade in / out 50 ms longer (Alt: shorter)</td></tr>
      <tr><td>${keysOf('tl-seek-clip')}</td><td>Playhead to the selected clip</td></tr>
    </table>
    <p>A screen reader hears the selected clip after each of these keys.</p>

    <h4>Markers and sections</h4>
    <table>
      <tr><td>Right-click ruler</td><td>Add Marker (Intro, Verse, Chorus, ... presets)</td></tr>
      <tr><td>Drag a marker</td><td>Move it (snapped; <kbd>Alt</kbd>: free). A click seeks to it</td></tr>
      <tr><td>Double-click a marker</td><td>Rename it</td></tr>
      <tr><td>Right-click a marker</td><td>Colour, Select Section Clips, Duplicate Section (everything after it moves right), Loop Section, Delete</td></tr>
    </table>
    <p>A section runs from its marker to the next one (the last one to the end of the song).</p>

    <h4>Zoom & Navigation</h4>
    <table>
      <tr><td>${keysOf('zoom-in')} / ${keysOf('zoom-out')}</td><td>Zoom in / out</td></tr>
      <tr><td>${keysOf('zoom-fit')}</td><td>Zoom to fit the whole arrangement</td></tr>
      <tr><td><kbd>Ctrl</kbd>+scroll</td><td>Zoom in / out</td></tr>
      <tr><td>Scroll</td><td>Scroll tracks up/down</td></tr>
      <tr><td><kbd>Shift</kbd>+scroll</td><td>Scroll the timeline left/right</td></tr>
      <tr><td>Follow (toolbar)</td><td>Scroll the timeline with the playhead while playing</td></tr>
      <tr><td>Ruler (toolbar or ruler corner)</td><td>Bars and beats, or minutes and seconds</td></tr>
      <tr><td>${keysOf('sidebar')}</td><td>Show / hide the sidebar (drag its edge to resize, double-click to reset)</td></tr>
    </table>

    <h4>Track Controls</h4>
    <table>
      <tr><td>M / S buttons</td><td>Mute (amber) / solo (green) the track</td></tr>
      <tr><td>Auto button</td><td>Show / hide the volume automation lane (a dot means it has points)</td></tr>
      <tr><td>Pan knob</td><td>Drag up (right) or down (left); double-click centres</td></tr>
      <tr><td>Volume bar</td><td>Click or drag; the readout is in dB (double-click: 0 dB)</td></tr>
      <tr><td>Colour strip</td><td>Pick a track colour</td></tr>
      <tr><td>Bottom edge</td><td>Drag to resize the track; double-click resets the height</td></tr>
      <tr><td>&times; on header</td><td>Delete track (asks first, undoable)</td></tr>
      <tr><td>Double-click / right-click header</td><td>Rename / rename, reorder or delete track</td></tr>
      <tr><td>Meters</td><td>Peak level per track and for the master (the red light latches on clipping, click it to reset), plus approximate loudness</td></tr>
      <tr><td>Master slider</td><td>Master volume; all mixer changes apply live during playback</td></tr>
    </table>

    <h4>Project</h4>
    <table>
      <tr><td>${keysOf('save')}</td><td>Save project (asks for a name once; click the name in the header to rename)</td></tr>
      <tr><td>${keysOf('palette')}</td><td>Command palette: search and run any command</td></tr>
      <tr><td>Export</td><td>One dialog: WAV / MP3, loudness target, whole song / loop region / a section, file name</td></tr>
      <tr><td>${keysOf('help')}</td><td>This help dialog</td></tr>
    </table>

    <h4>Tips</h4>
    <p>Library rows: the list is one <kbd>Tab</kbd> stop, <kbd>↑</kbd>/<kbd>↓</kbd>, <kbd>Home</kbd> and <kbd>End</kbd> move between rows. <kbd>F</kbd> stars a take (★ Favorites shows only starred ones), <kbd>K</kbd> corrects its key, <kbd>Delete</kbd> deletes it into the generations folder's .trash (Undo in the message).</p>
    <p>Your own audio: drop WAV, FLAC, OGG, AIFF or MP3 files from your computer onto the timeline (or "Import audio files..." in the command palette). They are stored under Imported/ in the library and work with every tool.</p>
    <p>Drag clips from the Clip Library onto existing tracks or below all tracks to create a new one. Without the mouse: focus a library or Generate result row and press <kbd>Shift</kbd>+<kbd>Enter</kbd> (or double-click it) to insert it at the playhead, on the track you selected last (else a new track). <kbd>Enter</kbd> previews it.</p>
    <p>${keysOf('generate')} generates, also while you type the prompt. Tempo &amp; Key tools (Analyze, Match Tempo, Transpose) work on every selected clip; "Match all clips to the project tempo" is in the command palette (${keysOf('palette')}), with the AI actions.</p>
    <p>In Move mode, drag the right edge of a clip to extend it — audio loops to fill. The left edge trims the start, even on looped clips.</p>
    <p>Overlap two clips on the same track to crossfade them: the earlier one fades out and the later one fades in over the overlap (equal-power, drawn in blue), in playback and export.</p>
    <p>Every clip gets a tiny automatic fade (5 ms) at its edges so cuts don't click, except where the halves of a split clip meet (a split is seamless, even inside a fade); export renders the same fades.</p>
    <p>Snap (toolbar) aligns moves, trims, splits, loop edges, markers and pastes to bars or note values (1/2 to 1/16), or Off. Hold <kbd>Alt</kbd> while dragging to place freely.</p>
    <p>The dot next to the project name means there are changes since the last Save, Load or New. Every edit can be undone (up to 200 steps). State auto-saves every 3 seconds and restores on page reload.</p>

    <h4>Version</h4>
    <p class="help-version">${escapeText(versionText())}</p>
    <p><button type="button" class="btn-sm" id="btn-copy-diagnostics">Copy diagnostics</button>
      Versions, paths, generators, recent errors and the end of the server log (<code>.musica1_cache/logs/composer.log</code>), for a bug report.</p>

    <h4>Credits</h4>
    <p>Loops and one-shots: Foundation-1 by RoyalCities on Stable Audio Tools. Songs (optional, installed separately): <a href="https://acemusic.ai" target="_blank" rel="noopener noreferrer">ACE Music</a> (ACE Music V1 Flash) and ACE-Step 1.5. Analysis and stems: beat_this, Demucs, Signalsmith Stretch.</p>
  `);
  document.getElementById('btn-copy-diagnostics')?.addEventListener('click', () => copyDiagnostics());
  return done;
}
