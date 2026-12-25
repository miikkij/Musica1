import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  SONG_PROMPTS, SONG_TIPS, SONG_SOURCES, takesSongPrompts, songLyrics, songFacts, projectKeyOf, searchSongPrompts, randomSongPrompt,
} from '../src/model/songprompts.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const guide = readFileSync(new URL('../../docs/ace-music-prompting.md', import.meta.url), 'utf8');
const options = (id) => [...html.split(`id="${id}"`)[1].split('</select>')[0].matchAll(/<option[^>]*>([^<]+)</g)].map((m) => m[1]);

describe('song prompt library', () => {
  it('every example fits the model and the project controls', () => {
    expect(new Set(SONG_PROMPTS.map((p) => p.id)).size).toBe(SONG_PROMPTS.length);
    for (const p of SONG_PROMPTS) {
      expect(p.caption.length + songLyrics(p).length, p.id).toBeLessThan(4000);
      expect(p.instrumental, p.id).toBe(songLyrics(p) === '');
      expect(/instrumental/i.test(p.caption), p.id).toBe(p.instrumental);
      expect(options('select-key-note'), p.id).toContain(projectKeyOf(p.key).keyNote);
      expect(['major', 'minor'], p.id).toContain(projectKeyOf(p.key).keyScale);
      expect(options('select-time-sig'), p.id).toContain(p.timeSignature);
    }
  });

  it('has instrumentals, songs and Finnish, with tips and catalogued sources', () => {
    expect(searchSongPrompts('instrumental').length).toBeGreaterThanOrEqual(8);
    expect(searchSongPrompts('finnish vocals').length).toBeGreaterThanOrEqual(2);
    expect(searchSongPrompts('no such style')).toEqual([]);
    expect(searchSongPrompts('')).toHaveLength(SONG_PROMPTS.length);
    expect(SONG_TIPS.length).toBeGreaterThan(5);
    for (const s of SONG_SOURCES) {
      expect(s.url).toMatch(/^https:\/\//);
      expect(guide, s.id).toContain(s.url);   // the guide's source table lists the same ones
    }
  });

  it('describes an entry and spells flats the way the project does', () => {
    const waltz = SONG_PROMPTS.find((p) => p.id === 'folk-duet');
    expect(songFacts(waltz)).toBe('Folk duet · 100 BPM · D major · 3/4 · 3:00 · vocals (en)');
    expect(projectKeyOf('Eb major')).toEqual({ keyNote: 'D#', keyScale: 'major' });
    expect(projectKeyOf('F# minor')).toEqual({ keyNote: 'F#', keyScale: 'minor' });
  });

  it('a random prompt is another one than the last', () => {
    const [first, second] = SONG_PROMPTS;
    expect(randomSongPrompt(null, () => 0)).toBe(first);
    expect(randomSongPrompt(first.id, () => 0)).toBe(second);
  });

  it('only song generators take song prompts', () => {
    expect(takesSongPrompts({ capabilities: ['song', 'variations'] })).toBe(true);
    expect(takesSongPrompts({ capabilities: ['loop'] })).toBe(false);
    expect(takesSongPrompts(null)).toBe(false);
  });
});
