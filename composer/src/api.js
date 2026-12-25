/**
 * API wrapper for the Composer backend (FastAPI on port 8000).
 * All endpoints are proxied via Vite's /api prefix.
 */

import { formatApiError } from './model/apierror.js';
import { exportParams } from './model/exportopts.js';

const BASE = '/api';

/** Most calls answer at once (long work runs as a job); a hung backend fails them after this. */
export const API_TIMEOUT_MS = 30_000;

/**
 * fetch(`/api${path}`) with a timeout, so a hung backend can never leave a dialog or a
 * button waiting forever. A timeout rejects with `err.timeout = true`.
 */
/** POST /api/bounce: render a range of a project spec to Bounced/<name>.wav. */
export async function bounceAudio({ project, start, end, name }) {
  return handleResponse(await request('/bounce', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project, start, end, name }), timeoutMs: 10 * 60_000,
  }));
}

/** POST /api/loudness: {lufs, true_peak_db, seconds} of a project spec as heard (reference tracks excluded). */
export async function measureLoudness(project, { start, end } = {}) {
  return handleResponse(await request('/loudness', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project, start, end }), timeoutMs: 5 * 60_000,
  }));
}

/** POST /api/midi/render: {filename, duration, cached} of a MIDI clip's notes with an instrument. */
export async function renderMidi(notes, instrument, length) {
  return handleResponse(await request('/midi/render', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ notes, instrument, length }), timeoutMs: 2 * 60_000,
  }));
}

/** GET /api/health: {status, version, build}. */
export async function fetchHealth() {
  return handleResponse(await request('/health', { timeoutMs: 5000 }));
}

/** GET /api/diagnostics: versions, paths, packages, generators, jobs, log tail. */
export async function fetchDiagnostics() {
  return handleResponse(await request('/diagnostics'));
}

/** POST /api/diagnostics/client-error (best effort: never throws). */
export async function reportClientError(body) {
  try {
    await request('/diagnostics/client-error', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), timeoutMs: 5000,
    });
  } catch { /* the server is down: nothing to report to */ }
}

async function request(path, { timeoutMs = API_TIMEOUT_MS, ...init } = {}) {
  try {
    return await fetch(`${BASE}${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    if (e?.name === 'TimeoutError') {
      const err = new Error(`The server did not answer within ${Math.round(timeoutMs / 1000)} s`);
      err.timeout = true;
      throw err;
    }
    throw e;
  }
}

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

/**
 * POST /api/clips/import — upload one of the user's own audio files (raw body). The server
 * stores it as Imported/<name>.wav and answers {filename, duration, sampleRate}.
 * @param {File} file
 */
export async function importAudioFile(file) {
  const res = await request(`/clips/import?name=${encodeURIComponent(file.name || 'audio')}`, {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
    timeoutMs: 5 * 60_000, // large files decode on the server
  });
  return handleResponse(res);
}

/** POST /api/clips/favorite — star or unstar a take */
export async function setClipFavorite(filename, favorite) {
  return handleResponse(await request(`/clips/favorite`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename, favorite: !!favorite }),
  }));
}

/**
 * DELETE /api/clips/{path} — move a take to the trash ({filename, trash, moved}). A take used
 * by saved projects rejects with err.status 409 and err.projects unless `force`.
 */
export async function deleteClip(filename, { force = false } = {}) {
  const path = filename.split('/').map(encodeURIComponent).join('/');
  const res = await request(`/clips/${path}${force ? '?force=true' : ''}`, { method: 'DELETE' });
  if (res.status === 409) {
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    // Two kinds of 409: used by saved projects ({message, projects}), or the file is in use
    // right now (a string: playing or being analysed, try again).
    const detail = body?.detail;
    const err = new Error(typeof detail === 'string' ? detail : (detail?.message || 'Used by saved projects'));
    err.status = 409;
    err.projects = Array.isArray(detail?.projects) ? detail.projects : [];
    throw err;
  }
  return handleResponse(res);
}

/** POST /api/clips/restore — undo a delete ({trash} from deleteClip) */
export async function restoreClip(trash) {
  return handleResponse(await request(`/clips/restore`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trash }),
  }));
}

/** GET /api/clips — list all WAV clips with metadata */
export async function fetchClips() {
  const res = await request(`/clips`);
  return handleResponse(res);
}

/** GET /api/generators — generators with capabilities, availability (+reason) and params_schema */
export async function fetchGenerators({ fresh = false } = {}) {
  return handleResponse(await request(`/generators${fresh ? '?fresh=1' : ''}`));
}

/**
 * POST /api/generators/{id}/{start|stop}: start or stop a generator's own service
 * (e.g. stop ACE Music to free its GPU memory). Resolves with {message, ...generator}.
 */
export async function controlGenerator(id, action) {
  return handleResponse(await request(`/generators/${encodeURIComponent(id)}/${encodeURIComponent(action)}`,
    { method: 'POST' }));
}

/** GET /api/generators/{id}/song/{session}: the words of a song it made ({session, status, prompt, lyrics}). */
export async function fetchGeneratorSong(id, session) {
  return handleResponse(await request(`/generators/${encodeURIComponent(id)}/song/${encodeURIComponent(session)}`));
}

/** GET /api/generators/{id}/live: the take being written now ({active, job_id, session, end, ...}). */
export async function fetchLive(id) {
  return handleResponse(await request(`/generators/${encodeURIComponent(id)}/live`));
}

/** GET .../live/pcm: samples start..end of that take as an ArrayBuffer (float32, interleaved). */
export async function fetchLivePcm(id, start, end, session = null) {
  const take = session ? `&session=${encodeURIComponent(session)}` : '';
  const res = await request(`/generators/${encodeURIComponent(id)}/live/pcm?start=${start}&end=${end}${take}`);
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.arrayBuffer();
}

/**
 * POST /api/generate — start a generation job.
 * @param {{generator: string, mode: string, params: Object, count?: number}} body
 * @returns {Promise<Object>} the job ({job_id, id, state, ...}); follow it with trackJob()
 */
export async function startGeneration(body) {
  const res = await request(`/generate`, {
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
  const res = await request(`/project/${encodeURIComponent(name)}`, {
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
  const res = await request(`/project/${encodeURIComponent(name)}`);
  return handleResponse(res);
}

/** GET /api/project — list all saved projects */
export async function listProjects() {
  const res = await request(`/project`);
  return handleResponse(res);
}

/** GET /api/project?details=true — [{name, modified (s since epoch), size}], newest first */
export async function listProjectDetails() {
  return handleResponse(await request(`/project?details=true`));
}

/** DELETE /api/project/{name} */
export async function deleteSavedProject(name) {
  return handleResponse(await request(`/project/${encodeURIComponent(name)}`, { method: 'DELETE' }));
}

/**
 * POST /api/export — mix down all tracks to an audio blob
 * @param {Object} project — full project state
 * @param {string} format — 'wav' or 'mp3'
 * @param {{targetLufs?: number|null, start?: number|null, end?: number|null}} [opts] — loudness
 *   target (null = off, true peak limited to -1 dBTP) and an optional time range in seconds
 * @returns {Promise<Blob>} blob with .warning, .lufs, .truePeak (numbers or null)
 */
export async function exportMix(project, format = 'wav', {
  targetLufs = null, start = null, end = null, subtype = null, limit = true,
} = {}) {
  const params = new URLSearchParams(exportParams({ format, targetLufs, start, end, subtype, limit }));
  const res = await request(`/export?${params}`, {
    timeoutMs: 15 * 60_000, // a long mix with a loudness target takes a while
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
 * POST /api/stretch — time-stretch and/or transpose a clip into a new file
 * @param {string} filename
 * @param {{originalBpm?: number, targetBpm?: number, semitones?: number, engine?: 'signalsmith'|'librosa'}} opts
 * @returns {Promise<{output_filename: string, engine: string, target_bpm: number|null, semitones: number}>}
 */
export async function stretchClip(filename, { originalBpm = null, targetBpm = null, semitones = 0, engine = null } = {}) {
  const body = { filename, original_bpm: originalBpm, target_bpm: targetBpm, semitones };
  if (engine) body.engine = engine;
  const res = await request(`/stretch`, {
    timeoutMs: 10 * 60_000, // stretching runs inline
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
  const res = await request(`/analyze`, {
    timeoutMs: 2 * 60_000, // short clips are analysed inline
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
  const res = await request(`/analyze/override`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, key, scale: key == null ? null : scale }),
  });
  return handleResponse(res);
}

/** GET /api/stems/presets — [{id, label, stems, engine, available}] */
export async function fetchStemPresets() {
  return handleResponse(await request(`/stems/presets`));
}

/**
 * POST /api/stems — separate a clip into stems (a GPU job unless already cached)
 * @param {'vocals'|'4stem'|'6stem'} preset
 * @returns {Promise<{status: 'done', result: Object}|{status: 'queued', job: Object}>}
 */
export async function splitStems(filename, preset) {
  const res = await request(`/stems`, {
    timeoutMs: 2 * 60_000,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, preset }),
  });
  return handleResponse(res);
}

// ── Background jobs (shared runner, services/jobs.py) ───────────────────────

/** GET /api/jobs — all known jobs, newest first */
export async function fetchJobs() {
  return handleResponse(await request(`/jobs`));
}

/** GET /api/jobs/{id} */
export async function fetchJob(id) {
  return handleResponse(await request(`/jobs/${encodeURIComponent(id)}`));
}

/** POST /api/jobs/{id}/cancel */
export async function cancelJob(id) {
  return handleResponse(await request(`/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }));
}

// ── Cleanup (routes/cleanup.py) ─────────────────────────────────────────────

const postJson = (path, body) => request(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

/** POST /api/cleanup/report {keep}: {trash: {entries, files, bytes}, derived: {count, bytes, files}} */
export async function cleanupReport(keep) {
  return handleResponse(await postJson('/cleanup/report', { keep }));
}

/** POST /api/cleanup/trash/empty: {removed, bytes, failed} */
export async function emptyTrash() {
  return handleResponse(await postJson('/cleanup/trash/empty', {}));
}

/** POST /api/cleanup/derived {keep}: {moved, bytes, skipped} */
export async function trashUnusedDerived(keep) {
  return handleResponse(await postJson('/cleanup/derived', { keep }));
}
