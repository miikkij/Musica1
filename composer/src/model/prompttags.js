/**
 * Prompt tags for tag-based models (Foundation-1): the dictionary behind autocomplete,
 * the random prompt and the Prompt Guide, so the three never drift apart. Pure, no DOM.
 */

/** Tags per category, in the order the guide lists them. */
export const TAG_DICTIONARY = {
  instrument: [
    'Synth Lead', 'Synth Bass', 'Rhodes Piano', 'Grand Piano', 'Pluck', 'Pad',
    'Bell', 'FM Synth', 'Violin', 'Cello', 'Flute', 'Pan Flute', 'Marimba',
    'Electric Guitar', 'Alto Sax', 'Sub Bass', 'Reese Bass', 'Harp', 'Trumpet',
    'Kalimba', 'Vibraphone', 'Acoustic Guitar', 'Church Organ', 'Texture',
    'Digital Piano', 'Supersaw', 'Wavetable Bass', 'Electric Bass', 'Brass',
    'Saxophone', 'Choir', 'Felt Piano', 'Harpsichord', 'Music Box', 'Glockenspiel',
  ],
  timbre: [
    'Warm', 'Bright', 'Dark', 'Soft', 'Crisp', 'Rich', 'Airy', 'Thick',
    'Gritty', 'Smooth', 'Metallic', 'Spacey', 'Vintage', 'Clean', 'Ambient',
    'Wide', 'Tight', 'Deep', 'Analog', 'Punchy', 'Breathy', 'Glassy', 'Fat',
    'Hollow', 'Dreamy', 'Sparkly', 'Present', 'Silky', 'Round', 'Snappy',
  ],
  fx: [
    'Low Reverb', 'Medium Reverb', 'High Reverb', 'Low Delay', 'Medium Delay',
    'High Delay', 'Low Distortion', 'Medium Distortion', 'Phaser', 'Chorus',
  ],
  behavior: [
    'Melody', 'Chord Progression', 'Arp', 'Bassline', 'Rolling', 'Staccato',
    'Slow Speed', 'Medium Speed', 'Fast Speed', 'Simple', 'Complex', 'Triplets', 'Alternating',
  ],
};

/** Guide headings per category (the tags themselves come from TAG_DICTIONARY). */
export const TAG_CATEGORIES = [
  { id: 'instrument', title: 'Instrument', hint: 'pick one or two' },
  { id: 'timbre', title: 'Timbre', hint: '1-3 descriptors' },
  { id: 'fx', title: 'FX', hint: 'optional' },
  { id: 'behavior', title: 'Musical behaviour', hint: 'optional' },
];

/** Example prompts for the guide; every tag in them is in the dictionary. */
export const EXAMPLE_PROMPTS = [
  'Rhodes Piano, Warm, Rich, Vintage, Medium Reverb, Chord Progression, Slow Speed',
  'Sub Bass, Gritty, Dark, Thick, Bassline',
  'Kalimba, Sparkly, Bright, Airy, Medium Reverb, Arp, Fast Speed',
];

export const ALL_TAGS = Object.entries(TAG_DICTIONARY).flatMap(
  ([category, tags]) => tags.map((tag) => ({ tag, category })),
);

/** The tag being typed: text after the last comma before the cursor, trimmed. */
export function partialTag(value, cursor) {
  const before = value.substring(0, cursor);
  const lastComma = before.lastIndexOf(',');
  return (lastComma === -1 ? before : before.substring(lastComma + 1)).trim();
}

/**
 * Suggestions for the tag being typed: tags containing it (prefix matches first, then
 * A–Z), without tags the prompt already has. At most `limit`.
 */
export function suggestTags(value, cursor, limit = 8) {
  const partial = partialTag(value, cursor).toLowerCase();
  if (!partial) return [];
  const used = new Set(value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean));
  const matches = ALL_TAGS.filter(({ tag }) => !used.has(tag.toLowerCase()) && tag.toLowerCase().includes(partial));
  matches.sort((a, b) => {
    const pa = a.tag.toLowerCase().startsWith(partial) ? 0 : 1;
    const pb = b.tag.toLowerCase().startsWith(partial) ? 0 : 1;
    return pa - pb || a.tag.localeCompare(b.tag);
  });
  return matches.slice(0, limit);
}

/** The prompt with the tag being typed replaced by `tag` + ", ", and the new cursor. */
export function acceptTag(value, cursor, tag) {
  const beforeCursor = value.substring(0, cursor);
  const afterCursor = value.substring(cursor);
  const lastComma = beforeCursor.lastIndexOf(',');
  const before = lastComma === -1 ? '' : beforeCursor.substring(0, lastComma + 1) + ' ';
  return { value: before + tag + ', ' + afterCursor.trimStart(), cursor: before.length + tag.length + 2 };
}

/** A random prompt: one instrument, 2-3 timbres, maybe an FX and a behaviour. */
export function randomPrompt(random = Math.random) {
  const pick = (arr, n) => [...arr].map((v) => [random(), v]).sort((a, b) => a[0] - b[0]).slice(0, n).map((p) => p[1]).filter(Boolean);
  return [
    ...pick(TAG_DICTIONARY.instrument, 1),
    ...pick(TAG_DICTIONARY.timbre, 2 + Math.floor(random() * 2)),
    ...pick([...TAG_DICTIONARY.fx, '', '', '', ''], 1),
    ...pick([...TAG_DICTIONARY.behavior, '', '', ''], 1),
  ].join(', ');
}
