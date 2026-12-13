/**
 * Generate into the loop region: the Generate panel's generator and prompt make N takes
 * sized for the region (model/genform.js regionRequest), which land as take lanes on the
 * selected track (else a new one) with the first take comped in over the region. One undo
 * step when they arrive; nothing is placed after New/Load (the files stay in the library).
 */
import { addContextMenuItems } from '../context-menu.js';
import { getSelectedTrack, requestDraw } from '../engine.js';
import { doc, addTakeLanes, documentGeneration } from '../store.js';
import { dialogPrompt, toast } from '../toast.js';
import { barDuration } from '../model/timebase.js';
import { generateTakes } from './generate/panel.js';

let running = false;

/**
 * Generate `count` takes for [start, end) and place them as take lanes (the first comped
 * in) on `trackId`, else on a new track `trackName` (else named after the prompt).
 * `prompt` replaces the Generate panel's prompt. Resolves with the placement or null.
 */
export async function generateTakesInto({ start, end }, { count, prompt = null, trackId = null, trackName = null, label = null } = {}) {
  if (running) {
    toast('Takes are already on their way', 'warning');
    return null;
  }
  const seconds = end - start;
  const generation = documentGeneration();
  running = true;
  try {
    const out = await generateTakes({ seconds, barSeconds: barDuration(doc.bpm, doc.timeSignature), count, prompt });
    if (!out) return null; // cancelled or failed: the jobs panel and the status line said so
    const items = out.result.items?.length ? out.result.items : (out.result.files || []).map((filename) => ({ filename }));
    if (!items.length) {
      toast('The generator returned no takes', 'error');
      return null;
    }
    const name = trackName || (out.prompt.split(',')[0] || 'Takes').trim().slice(0, 30) || 'Takes';
    const placed = await addTakeLanes({
      trackId,
      newTrackName: name,
      takes: items.map((it) => ({ filename: it.filename, startTime: start, duration: seconds, meta: it.meta || {} })),
      compFirst: { start, end },
      label: label || `Generate ${items.length} takes`,
      expectGeneration: generation,
    });
    requestDraw();
    return placed;
  } catch (err) {
    if (err?.stale) toast('The project changed while generating; the takes are in the library', 'warning', 6000);
    else toast(err.message, 'error');
    return null;
  } finally {
    running = false;
  }
}

/** Ask how many takes (2..8). Null when cancelled. */
export async function askTakeCount(title) {
  const answer = await dialogPrompt(title, '4', { suggestions: ['2', '3', '4', '6', '8'] });
  if (answer == null) return null;
  const count = Number.parseInt(answer, 10);
  if (!(count >= 1)) {
    toast(`"${answer}" is not a number of takes`, 'error');
    return null;
  }
  return count;
}

export async function generateIntoRegion() {
  const r = doc.loopRegion;
  if (!r || r.end - r.start < 0.5) return toast('Draw a loop region first (Select mode, at least half a second)', 'warning');
  const count = await askTakeCount('Generate how many takes into the loop region?');
  if (count == null) return;
  const placed = await generateTakesInto({ start: r.start, end: r.end }, { count, trackId: getSelectedTrack()?.id || null });
  if (placed) toast(`${placed.takes.length} takes in lanes; the first is on the track. Double-click a take to use it for the loop region`, 'success', 6000);
}

export function generateRegionCommands() {
  return [{
    id: 'generate-region', label: 'Generate takes into the loop region...', group: 'AI',
    keywords: 'variations lanes comp fill', enabled: () => !!doc.loopRegion || 'Draw a loop region first', run: generateIntoRegion,
  }];
}

export function initGenerateRegion() {
  addContextMenuItems('timeline', [{ action: 'generate-region', label: 'Generate Takes into Loop Region...', onClick: generateIntoRegion }]);
}
