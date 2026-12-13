/**
 * Arrangement from markers: each section (from its marker to the next) can carry a prompt
 * (`marker.prompt`); Generate Section Takes makes N takes of the section with that prompt
 * (the Generate panel's generator, sized for the section) as take lanes on the selected
 * track or a track named after the section, the first one comped in. "Generate takes for
 * every section with a prompt" (palette) runs them one after another.
 */
import { addContextMenuItems, setItemState } from '../context-menu.js';
import { getSelectedTrack } from '../engine.js';
import { doc, findMarker, setMarkerPrompt } from '../store.js';
import { dialogPrompt, toast } from '../toast.js';
import { sectionBounds, MAX_SECTION_PROMPT } from '../model/markers.js';
import { contentEnd } from '../model/loop.js';
import { generateTakesInto, askTakeCount } from './generate-region.js';

let menuMarkerId = null;

/** main.js tells which marker the menu is for, and the items follow it. */
export function setSectionMenuMarker(id) {
  menuMarkerId = id;
  const m = id ? findMarker(id) : null;
  setItemState('section-generate', m?.prompt
    ? { disabled: false, title: `Generate takes of "${m.name}" with its prompt: ${m.prompt}` }
    : { disabled: true, title: 'Give the section a prompt first (Section Prompt...)' });
}

async function editPrompt(id = menuMarkerId) {
  const m = id ? findMarker(id) : null;
  if (!m) return;
  const text = await dialogPrompt(`Prompt for section "${m.name}" (empty clears it)`, m.prompt || '', {
    suggestions: [`${m.name}, full arrangement`, 'Drums only, punchy', 'Pads and bass, quiet build'],
  });
  if (text == null) return;
  if (text.length > MAX_SECTION_PROMPT) toast(`Section prompts are cut at ${MAX_SECTION_PROMPT} characters`, 'warning');
  setMarkerPrompt(m.id, text);
}

function boundsOf(m) {
  return sectionBounds(doc.markers, m.id, contentEnd(doc.tracks));
}

async function generateSection(id = menuMarkerId, count = null) {
  const m = id ? findMarker(id) : null;
  if (!m) return null;
  if (!m.prompt) {
    toast('Give the section a prompt first (Section Prompt...)', 'warning');
    return null;
  }
  const n = count ?? await askTakeCount(`Generate how many takes of "${m.name}"?`);
  if (n == null) return null;
  const range = boundsOf(m);
  const placed = await generateTakesInto(range, {
    count: n, prompt: m.prompt, trackId: getSelectedTrack()?.id || null, trackName: m.name,
    label: `Generate ${n} takes of "${m.name}"`,
  });
  if (placed) toast(`"${m.name}": ${placed.takes.length} takes in lanes, the first on the track`, 'success', 4000);
  return placed;
}

async function generateAllSections() {
  const sections = doc.markers.filter((m) => m.prompt);
  if (!sections.length) return toast('No section has a prompt yet (marker menu: Section Prompt...)', 'warning');
  const n = await askTakeCount(`Generate how many takes for each of ${sections.length} sections?`);
  if (n == null) return;
  let done = 0;
  for (const m of sections) {
    if (!findMarker(m.id)) continue; // deleted meanwhile
    if (await generateSection(m.id, n)) done += 1;
    else break; // cancelled or failed: stop there
  }
  toast(`Generated ${done} of ${sections.length} sections`, done === sections.length ? 'success' : 'warning', 4000);
}

export function sectionCommands() {
  return [{
    id: 'sections-generate-all', label: 'Generate takes for every section with a prompt...', group: 'AI',
    keywords: 'arrangement markers verse chorus song structure', run: generateAllSections,
    enabled: () => doc.markers.some((m) => m.prompt) || 'Give a section a prompt first (marker menu)',
  }];
}

export function initSections() {
  addContextMenuItems('marker', [
    { action: 'section-prompt', label: 'Section Prompt...', onClick: () => editPrompt() },
    { action: 'section-generate', label: 'Generate Section Takes...', onClick: () => generateSection() },
  ]);
}
