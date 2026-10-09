/**
 * Pure job-state bookkeeping for the jobs widget (no DOM).
 * Events follow contract 4: {type: job_progress|job_done|job_error, id, kind, state,
 * progress, message, result|error}.
 */

export const JOB_EVENT_TYPES = new Set(['job_progress', 'job_done', 'job_error']);
const FINISHED = new Set(['done', 'error', 'cancelled']);

export function isFinished(state) {
  return FINISHED.has(state);
}

/**
 * Fold one SSE event (or a GET /api/jobs/{id} body) into `jobs` (Map id -> job).
 * Returns the updated job, or null when `evt` is not a job update. Finished jobs
 * are removed from the map; the returned object still describes them.
 * Updates for an already finished job are ignored (null), so a late progress
 * event can't resurrect it.
 */
export function applyJobEvent(jobs, evt, finishedIds = null) {
  if (!evt || !evt.id) return null;
  if (evt.type && !JOB_EVENT_TYPES.has(evt.type)) return null;
  if (finishedIds?.has(evt.id)) return null;
  const prev = jobs.get(evt.id) || { id: evt.id, kind: '', state: 'queued', progress: 0, message: '' };
  const job = {
    ...prev,
    kind: evt.kind ?? prev.kind,
    state: evt.state ?? prev.state,
    progress: typeof evt.progress === 'number' ? evt.progress : prev.progress,
    message: evt.message ?? prev.message,
  };
  if ('result' in evt) job.result = evt.result;
  if ('error' in evt) job.error = evt.error;
  if (isFinished(job.state)) {
    jobs.delete(job.id);
    finishedIds?.add(job.id);
  } else {
    jobs.set(job.id, job);
  }
  return job;
}

/** Active jobs (queued/running), oldest first by insertion. */
export function activeJobs(jobs) {
  return [...jobs.values()].filter((j) => !isFinished(j.state));
}

/** "42%" style label; queued jobs show "queued". */
export function progressLabel(job) {
  if (job.state === 'queued') return 'queued';
  return `${Math.round((job.progress || 0) * 100)}%`;
}

/**
 * Ids the frontend still waits for (active in `jobs`, or in `trackedIds`) that are
 * absent from the backend's job list (GET /api/jobs), e.g. after a backend restart.
 * With `knownBefore` (the ids known when the list was requested) only those count:
 * a job submitted while the request was in flight can't be in the list yet.
 */
export function missingJobs(jobs, trackedIds, listed, knownBefore = null) {
  const known = new Set((listed || []).map((j) => j.id));
  const waiting = new Set([...activeJobs(jobs).map((j) => j.id), ...(trackedIds || [])]);
  return [...waiting].filter((id) => !known.has(id) && (!knownBefore || knownBefore.has(id)));
}
