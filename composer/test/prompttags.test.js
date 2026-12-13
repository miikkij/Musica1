import { describe, it, expect } from 'vitest';
import {
  TAG_DICTIONARY, TAG_CATEGORIES, EXAMPLE_PROMPTS, ALL_TAGS, partialTag, suggestTags, acceptTag, randomPrompt,
} from '../src/model/prompttags.js';

describe('prompt tags', () => {
  it('the guide covers every category and its examples use only known tags', () => {
    expect(TAG_CATEGORIES.map((c) => c.id).sort()).toEqual(Object.keys(TAG_DICTIONARY).sort());
    const known = new Set(ALL_TAGS.map((t) => t.tag));
    for (const p of EXAMPLE_PROMPTS) for (const tag of p.split(', ')) expect(known.has(tag), tag).toBe(true);
  });

  it('suggests prefix matches first, skipping tags already in the prompt', () => {
    expect(partialTag('Pad, Wa', 7)).toBe('Wa');
    expect(suggestTags('Pad, wa', 7).map((t) => t.tag)).toEqual(['Warm', 'Wavetable Bass']);
    const bass = suggestTags('Sub Bass, bass', 14).map((t) => t.tag);
    expect(bass).toContain('Bassline');
    expect(bass).not.toContain('Sub Bass');
    expect(bass.indexOf('Bassline')).toBeLessThan(bass.indexOf('Reese Bass'));
    expect(suggestTags('Pad, ', 5)).toEqual([]);
    expect(suggestTags('e', 1, 3)).toHaveLength(3);
  });

  it('accepting replaces the typed part and puts the cursor after ", "', () => {
    expect(acceptTag('Pad, wa', 7, 'Warm')).toEqual({ value: 'Pad, Warm, ', cursor: 11 });
    expect(acceptTag('rh, Warm', 2, 'Rhodes Piano')).toEqual({ value: 'Rhodes Piano, , Warm', cursor: 14 });
  });

  it('a random prompt starts with an instrument and has 3-6 known tags', () => {
    let seed = 1;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 20; i++) {
      const tags = randomPrompt(rnd).split(', ');
      expect(TAG_DICTIONARY.instrument).toContain(tags[0]);
      expect(tags.length).toBeGreaterThanOrEqual(3);
      expect(tags.length).toBeLessThanOrEqual(6);
    }
  });
});
