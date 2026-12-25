/**
 * The song prompt library (data/song-prompts.json, also read by tools/songs.py) and the
 * tips of the song Prompt Guide. For generators that write whole songs from a description
 * (ACE Music); Foundation-1's tags are in prompttags.js. Pure, no DOM.
 */
import library from '../data/song-prompts.json';

export const SONG_PROMPTS = library.prompts;
export const SONG_TIPS = library.tips;
export const SONG_SOURCES = library.sources;

const SHARPS = { Db: 'C#', Eb: 'D#', Gb: 'F#', Ab: 'G#', Bb: 'A#' };

/** Does this generator take a song description (and not Foundation tags)? */
export function takesSongPrompts(generator) {
  return Array.isArray(generator?.capabilities) && generator.capabilities.includes('song');
}

/** The lyrics as the form wants them ('' = instrumental). */
export function songLyrics(entry) {
  return (entry.lyrics || []).join('\n');
}

/** "Eb major" -> {keyNote: 'D#', keyScale: 'major'}, the project's own spelling. */
export function projectKeyOf(key) {
  const [note, scale] = String(key).split(' ');
  return { keyNote: SHARPS[note] || note, keyScale: scale };
}

/** "French house · 122 BPM · F# minor · 3:30 · instrumental" */
export function songFacts(entry) {
  const time = `${Math.floor(entry.duration / 60)}:${String(entry.duration % 60).padStart(2, '0')}`;
  const voice = entry.instrumental ? 'instrumental' : `vocals (${entry.language})`;
  const metre = entry.timeSignature === '4/4' ? [] : [entry.timeSignature];
  return [entry.genre, `${entry.bpm} BPM`, entry.key, ...metre, time, voice].join(' · ');
}

/** Prompts whose title, genre, caption or language contain every word of `query`. */
export function searchSongPrompts(query, prompts = SONG_PROMPTS) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  return prompts.filter((p) => {
    const text = [p.title, songFacts(p), p.caption].join(' ').toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** A random prompt of the library, another one than `notId` when there is a choice. */
export function randomSongPrompt(notId = null, random = Math.random) {
  const pool = SONG_PROMPTS.filter((p) => p.id !== notId);
  return pool[Math.floor(random() * pool.length)];
}
