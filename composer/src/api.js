/**
 * API wrapper for the Composer backend (FastAPI on port 8000).
 * All endpoints are proxied via Vite's /api prefix.
 */

import { formatApiError } from './model/apierror.js';
import { exportParams } from './model/exportopts.js';

const BASE = '/api';

async function handleResponse(res) {
  if (!res.ok) {
    let body = null;
    try {
      body = await res.json();
    } catch {
      // not JSON
    }
    const err = new Error(formatApiError(res.status, body));
    err.status = res.status;
    throw err;
  }
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return res.json();
  }
  return res;
}

/** GET /api/clips — list all WAV clips with metadata */
export async function fetchClips() {
  const res = await fetch(`${BASE}/clips`);
  return handleResponse(res);
}

/** GET /api/clips/{filename} — returns full URL for a clip */
export function clipUrl(filename) {
  return `${BASE}/clips/${encodeURIComponent(filename)}`;
}

/** POST /api/bpm — detect BPM for a given filename */
export async function detectBpm(filename) {
  const res = await fetch(`${BASE}/bpm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename }),
  });
  return handleResponse(res);
}

/** GET /api/generators — generators with capabilities, availability (+reason) and params_schema */
export async function fetchGenerators({ fresh = false } = {}) {
  return handleResponse(await fetch(`${BASE}/generators${fresh ? '?fresh=1' : ''}`));
}

/**
 * POST /api/generate — start a generation job.
 * @param {{generator: string, mode: string, params: Object, count?: number}} body
 * @returns {Promise<Object>} the job ({job_id, id, state, ...}); follow it with trackJob()
 */
export async function startGeneration(body) {
  const res = await fetch(`${BASE}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return handleResponse(res);
}

/**
 * PUT /api/project/{name} — save a project
 * @param {string} name
 * @param {Object} project
 */
export async function saveProject(name, project) {
  const res = await fetch(`${BASE}/project/${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(project),
  });
  return handleResponse(res);
}

/**
 * GET /api/project/{name} — load a saved project
 * @param {string} name
 */
export async function loadProject(name) {
  const res = await fetch(`${BASE}/project/${encodeURIComponent(name)}`);
  return handleResponse(res);
}

/** GET /api/project — list all saved projects */
export async function listProjects() {
  const res = await fetch(`${BASE}/project`);
  return handleResponse(res);
}

/**
 * POST /api/export — mix down all tracks to an audio blob
 * @param {Object} project — full project state
 * @param {string} format — 'wav' or 'mp3'
 * @param {{targetLufs?: number|null, start?: number|null, end?: number|null}} [opts] — loudness
 *   target (null = off, true peak limited to -1 dBTP) and an optional time range in seconds
 * @returns {Promise<Blob>} blob with .warning, .lufs, .truePeak (numbers or null)
 */
export async function exportMix(project, format = 'wav', { targetLufs = null, start = null, end = null } = {}) {
  const params = new URLSearchParams(exportParams({ format, targetLufs, start, end }));
  const res = await fetch(`${BASE}/export?${params}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(project),
  });
  if (!res.ok) {
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    const err = new Error(formatApiError(res.status, body));
    err.status = res.status;
    throw err;
  }
  const blob = await res.blob();
  // Backend clip/peak warning (contract 2 export), e.g. "Mix peaked at +6.0 dBFS..."
  blob.warning = res.headers.get('X-Musica1-Warning') || null;
  const num = (h) => (res.headers.get(h) != null && !Number.isNaN(parseFloat(res.headers.get(h))) ? parseFloat(res.headers.get(h)) : null);
  blob.lufs = num('X-Musica1-LUFS');
  blob.truePeak = num('X-Musica1-True-Peak');
  return blob;
}

/**
 * POST /api/loop — repeat a clip N times
 * @param {string} filename
 * @param {number} repeatCount
 */
export async function loopClip(filename, repeatCount) {
  const res = await fetch(`${BASE}/loop`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, repeat_count: repeatCount }),
  });
  return handleResponse(res);
}

/**
 * POST /api/stretch — time-stretch and/or transpose a clip into a new file
 * @param {string} filename
 * @param {{originalBpm?: number, targetBpm?: number, semitones?: number, engine?: 'signalsmith'|'librosa'}} opts
 * @returns {Promise<{output_filename: string, engine: string, target_bpm: number|null, semitones: number}>}
 */
export async function stretchClip(filename, { originalBpm = null, targetBpm = null, semitones = 0, engine = null } = {}) {
  const body = { filename, original_bpm: originalBpm, target_bpm: targetBpm, semitones };
  if (engine) body.engine = engine;
  const res = await fetch(`${BASE}/stretch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return handleResponse(res);
}

/**
 * POST /api/analyze — BPM, beats, key, loudness of a clip
 * @returns {Promise<{status: 'done', analysis: Object}|{status: 'queued', job: Object}>}
 */
export async function analyzeClip(filename, force = false) {
  const res = await fetch(`${BASE}/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, force }),
  });
  return handleResponse(res);
}

/**
 * POST /api/analyze/override — correct a clip's detected key by hand.
 * @param {string|null} key  "C".."B" (sharps); null clears the correction (back to the detected key)
 * @param {'major'|'minor'|null} scale
 * @returns {Promise<{filename, key, scale, key_confidence, key_source, meta}>}
 */
export async function overrideClipKey(filename, key, scale = null) {
  const res = await fetch(`${BASE}/analyze/override`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, key, scale: key == null ? null : scale }),
  });
  return handleResponse(res);
}

/** GET /api/stems/presets — [{id, label, stems, engine, available}] */
export async function fetchStemPresets() {
  return handleResponse(await fetch(`${BASE}/stems/presets`));
}

/**
 * POST /api/stems — separate a clip into stems (a GPU job unless already cached)
 * @param {'vocals'|'4stem'|'6stem'} preset
 * @returns {Promise<{status: 'done', result: Object}|{status: 'queued', job: Object}>}
 */
export async function splitStems(filename, preset) {
  const res = await fetch(`${BASE}/stems`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, preset }),
  });
  return handleResponse(res);
}

// ── Background jobs (shared runner, services/jobs.py) ───────────────────────

/** GET /api/jobs — all known jobs, newest first */
export async function fetchJobs() {
  return handleResponse(await fetch(`${BASE}/jobs`));
}

/** GET /api/jobs/{id} */
export async function fetchJob(id) {
  return handleResponse(await fetch(`${BASE}/jobs/${encodeURIComponent(id)}`));
}

/** POST /api/jobs/{id}/cancel */
export async function cancelJob(id) {
  return handleResponse(await fetch(`${BASE}/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }));
}
