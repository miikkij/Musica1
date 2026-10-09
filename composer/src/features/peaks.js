/**
 * Server-side waveform peaks (GET /api/clips/{path}/peaks) plugged into
 * audio/peaks-source.js. Peaks are computed once per file on the backend and cached
 * there, so the browser skips the per-clip main-thread scan. Any failure (old backend,
 * mocked API, unreadable file) falls back to computing peaks from the decoded buffer.
 */
import { setPeaksProvider } from '../audio/peaks-source.js';
import { clipPathUrl } from '../audio/buffers.js';
import { decodeInt8Peaks } from '../model/peak-codec.js';

export const SERVER_SPP = 256;

async function fetchServerPeaks(filename) {
  try {
    const res = await fetch(`${clipPathUrl(filename)}/peaks?spp=${SERVER_SPP}`);
    if (!res.ok || res.headers.get('X-Peaks-Format') !== 'int8-minmax') return null;
    const sampleRate = Number(res.headers.get('X-Peaks-Sample-Rate'));
    const spp = Number(res.headers.get('X-Peaks-Samples-Per-Peak'));
    if (!(sampleRate > 0) || !(spp > 0)) return null;
    return decodeInt8Peaks(await res.arrayBuffer(), sampleRate, spp);
  } catch {
    return null;
  }
}

export function initServerPeaks() {
  setPeaksProvider(fetchServerPeaks);
}
