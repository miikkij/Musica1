/**
 * Schedule a clip's fade envelope (model/fades.js) for one pass on an AudioParam, so fades
 * and de-click ramps sound exactly like the export.
 */
import { envelopeParamOps, curveAsRamps } from '../model/fades.js';

/** Dev diagnostics: how often the browser refused a call anyway (should stay 0). */
export const envelopeStats = { fallbacks: 0 };

/**
 * @param {AudioParam} param   the clip gain
 * @param {Array} events       model/fades.js envelopeEvents for the pass (timeline seconds)
 * @param {(t:number)=>number} ctxOf  timeline seconds -> AudioContext seconds
 * @param {number} now         the audio clock (curves already under way are trimmed to it)
 */
export function scheduleEnvelope(param, events, ctxOf, now) {
  for (const op of envelopeParamOps(events, ctxOf, now)) {
    try {
      if (op.method === 'set') param.setValueAtTime(op.value, op.time);
      else param.setValueCurveAtTime(op.values, op.time, op.duration);
    } catch {
      envelopeStats.fallbacks++;
      // Never step to the final value: follow the curve with linear ramps instead.
      if (op.method !== 'curve') continue;
      for (const r of curveAsRamps(op)) {
        try { param.linearRampToValueAtTime(r.value, r.time); } catch { /* keep going */ }
      }
    }
  }
}
