/**
 * MIDI tracks: "Play MIDI with an Instrument..." turns the MIDI that came with a clip
 * (basic-pitch MIDI of an RC Gradio loop, the score of an ACE Music song) into a MIDI clip
 * on a new track below: the clip's notes (model/midiclip.js notesForClip) rendered with an
 * instrument (POST /api/midi/render), layered over the original (which keeps playing).
 * "Edit Notes..." opens the piano roll; "Change Instrument..." re-renders. One undo step each.
 */
import { renderMidi } from '../api.js';
import { clipPathUrl } from '../audio/buffers.js';
import { addContextMenuItems, setItemState } from '../context-menu.js';
import { getSelectedClip, selectClips, requestDraw } from '../engine.js';
import { placeBounced, setClipSynth, trackOfClip, documentGeneration, findClip } from '../store.js';
import { dialogSelect, toast } from '../toast.js';
import { parseMidi, midiPathOf } from '../model/midi.js';
import { clipEnd } from '../model/loop.js';
import { INSTRUMENTS, notesForClip } from '../model/midiclip.js';
import { openPianoRoll } from './piano-roll.js';

const names = INSTRUMENTS.map((i) => i.name);
const idOf = (name) => INSTRUMENTS.find((i) => i.name === name)?.id;
const nameOf = (id) => INSTRUMENTS.find((i) => i.id === id)?.name || id;

async function playMidi(clip = getSelectedClip()) {
  const ref = midiPathOf(clip);
  if (!clip || !ref) return toast('This clip has no MIDI (RC Gradio loops and ACE Music songs with a score have one)', 'warning');
  const choice = await dialogSelect('Play the MIDI with which instrument?', names);
  if (!choice) return;
  const generation = documentGeneration();
  try {
    const res = await fetch(clipPathUrl(ref.path));
    if (!res.ok) throw new Error(res.status === 404 ? 'the MIDI file is gone' : `HTTP ${res.status}`);
    const notes = notesForClip(parseMidi(await res.arrayBuffer()).notes, clip);
    if (!notes.length) throw new Error('no notes fall inside the clip');
    const length = clipEnd(clip) - clip.startTime;
    const instrument = idOf(choice);
    const r = await renderMidi(notes, instrument, length);
    const track = trackOfClip(clip.id);
    const placed = await placeBounced({
      filename: r.filename, startTime: clip.startTime, trackName: `${track?.name || 'Clip'} (${choice})`,
      afterTrackId: track?.id || null, synth: { instrument, notes }, meta: { midiFrom: clip.filename },
      label: 'MIDI track', expectGeneration: generation,
    });
    selectClips([placed.clip.id]);
    requestDraw();
    toast(`${notes.length} notes on a new ${choice} track. Edit Notes... changes them`, 'success', 4000);
  } catch (err) {
    if (err?.stale) toast('The project changed meanwhile; nothing was placed', 'warning');
    else toast(`Could not make the MIDI track: ${err.message}`, 'error');
  }
}

function editNotes(clip = getSelectedClip()) {
  if (!clip?.synth) return toast('Select a MIDI clip (made with Play MIDI with an Instrument)', 'warning');
  openPianoRoll(clip);
}

async function changeInstrument(clip = getSelectedClip()) {
  if (!clip?.synth) return toast('Select a MIDI clip first', 'warning');
  const choice = await dialogSelect(`Instrument (now ${nameOf(clip.synth.instrument)})`, names);
  const instrument = idOf(choice);
  if (!instrument || instrument === clip.synth.instrument) return;
  try {
    const live = findClip(clip.id);
    const r = await renderMidi(live.synth.notes, instrument, clipEnd(live) - live.startTime);
    await setClipSynth(live.id, { instrument, notes: live.synth.notes }, r.filename, 'Change instrument');
  } catch (err) {
    toast(`Could not change the instrument: ${err.message}`, 'error');
  }
}

/** Before the clip menu opens: what applies to this clip. */
export function refreshMidiClipMenu(clip) {
  setItemState('midi-play', midiPathOf(clip) && !clip?.synth
    ? { disabled: false, title: 'Layer the clip\'s MIDI on a new track, played by an instrument' }
    : { disabled: true, title: clip?.synth ? 'This is already a MIDI clip' : 'This clip has no MIDI' });
  const synth = !!clip?.synth;
  setItemState('midi-edit', synth ? { disabled: false, title: '' } : { disabled: true, title: 'Only MIDI clips have notes to edit' });
  setItemState('midi-instrument', synth ? { disabled: false, title: '' } : { disabled: true, title: 'Only MIDI clips have an instrument' });
}

export function midiTrackCommands() {
  const sel = () => getSelectedClip();
  return [
    { id: 'midi-play', label: 'Play the selected clip\'s MIDI with an instrument...', group: 'Clip', keywords: 'midi synth layer notes', enabled: () => !!midiPathOf(sel()) || 'Select a clip that has MIDI', run: () => playMidi() },
    { id: 'midi-edit', label: 'Edit the notes of the selected MIDI clip...', group: 'Clip', keywords: 'piano roll midi', enabled: () => !!sel()?.synth || 'Select a MIDI clip', run: () => editNotes() },
  ];
}

export function initMidiTracks() {
  addContextMenuItems('clip', [
    { action: 'midi-play', label: 'Play MIDI with an Instrument...', onClick: () => playMidi() },
    { action: 'midi-edit', label: 'Edit Notes...', onClick: () => editNotes() },
    { action: 'midi-instrument', label: 'Change Instrument...', onClick: () => changeInstrument() },
  ]);
}
