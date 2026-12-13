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

export async function generateIntoRegion() {
  const r = doc.loopRegion;
  if (!r || r.end - r.start < 0.5) return toast('Draw a loop region first (Select mode, at least half a second)', 'warning');
  if (running) return toast('Takes for the loop region are already on their way', 'warning');
  const answer = await dialogPrompt('Generate how many takes into the loop region?', '4', { suggestions: ['2', '3', '4', '6', '8'] });
  if (answer == null) return;
  const count = Number.parseInt(answer, 10);
  if (!(count >= 1)) return toast(`"${answer}" is not a number of takes`, 'error');
  const region = { start: r.start, end: r.end };
  const seconds = region.end - region.start;
  const generation = documentGeneration();
  const target = getSelectedTrack();
  running = true;
  try {
    const out = await generateTakes({ seconds, barSeconds: barDuration(doc.bpm, doc.timeSignature), count });
    if (!out) return; // cancelled or failed: the jobs panel and the status line said so
    const items = out.result.items?.length ? out.result.items : (out.result.files || []).map((filename) => ({ filename }));
    if (!items.length) return toast('The generator returned no takes', 'error');
    const name = (out.prompt.split(',')[0] || 'Takes').trim().slice(0, 30) || 'Takes';
    await addTakeLanes({
      trackId: target?.id || null,
      newTrackName: name,
      takes: items.map((it) => ({ filename: it.filename, startTime: region.start, duration: seconds, meta: it.meta || {} })),
      compFirst: region,
      label: `Generate ${items.length} takes`,
      expectGeneration: generation,
    });
    requestDraw();
    toast(`${items.length} takes in lanes; the first is on the track. Double-click a take to use it for the loop region`, 'success', 6000);
  } catch (err) {
    if (err?.stale) toast('The project changed while generating; the takes are in the library', 'warning', 6000);
    else toast(err.message, 'error');
  } finally {
    running = false;
  }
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
