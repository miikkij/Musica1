/**
 * Import the user's own audio: files dropped on the timeline from the operating system, or
 * picked with "Import audio files..." (command palette). Each file is uploaded
 * (POST /api/clips/import, stored as Imported/<name>.wav) and placed like a library clip:
 * the first one where it was dropped (or at the playhead), the others each on a new track.
 */
import { importAudioFile } from '../api.js';
import { toast } from '../toast.js';
import { setFileDropHandler, placeClipAt, getSelectedTrack } from '../engine.js';
import * as player from '../audio/player.js';
import { documentGeneration, isRestoring } from '../store.js';
import { refreshClipLibrary } from './library/library.js';

const AUDIO_EXT = /\.(wav|wave|flac|ogg|oga|aif|aiff|mp3)$/i;

/** Files that look like audio (by type or extension); the server decides for sure. */
export function audioFiles(files) {
  return [...files].filter((f) => (f.type || '').startsWith('audio/') || AUDIO_EXT.test(f.name || ''));
}

async function importAndPlace(files, { track = null, startTime = 0 } = {}) {
  const list = audioFiles(files);
  if (!list.length) {
    toast('Drop audio files (WAV, FLAC, OGG, AIFF or MP3)', 'warning');
    return [];
  }
  const placed = [];
  const notPlaced = [];
  const gen = documentGeneration(); // the project the files were dropped into
  for (const [i, file] of list.entries()) {
    try {
      toast(`Importing ${file.name}...`, 'info', 2000);
      const res = await importAudioFile(file);
      // New or Load while uploading: keep the file in the library, don't place it elsewhere.
      if (gen !== documentGeneration() || isRestoring()) {
        notPlaced.push(res.filename);
        continue;
      }
      const clip = await placeClipAt({ filename: res.filename, duration: res.duration, meta: {} }, i === 0 ? track : null, startTime);
      if (clip) placed.push(clip);
    } catch (err) {
      toast(`Import failed for ${file.name}: ${err.message}`, 'error', 8000);
    }
  }
  if (notPlaced.length) {
    toast(`The project changed during the import: ${notPlaced.length} file(s) are in the library (Imported/) but were not placed`, 'warning', 8000);
  }
  refreshClipLibrary();
  return placed;
}

/** Open the file picker and import what the user picks (at the playhead). */
export function pickAndImport() {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = 'audio/*,.wav,.flac,.ogg,.aif,.aiff,.mp3';
  input.addEventListener('change', () => {
    if (input.files?.length) importAndPlace(input.files, { track: getSelectedTrack(), startTime: player.getPlayhead() });
  });
  input.click();
}

export function initImport() {
  setFileDropHandler((files, at) => importAndPlace(files, at));
}
