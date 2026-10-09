/**
 * Background jobs widget: a small progress panel (bottom right) fed by the shared
 * SSE channel, plus `trackJob()` for features that start a job and want its result.
 *
 * Errors of tracked jobs are shown here as a toast; callers should not toast them
 * again. Cancellation rejects with an Error whose `cancelled` is true.
 */
import { fetchJob, fetchJobs, cancelJob } from '../api.js';
import { toast } from '../toast.js';
import { onServerEvent, onServerEventsOpen } from './events.js';
import { applyJobEvent, activeJobs, isFinished, progressLabel, missingJobs } from '../model/jobs.js';

const POLL_MS = 2000;

const jobs = new Map();
const finishedIds = new Set();
const trackers = new Map(); // id -> {label, resolve, reject, timer}
let panel = null;
let started = false;

function ensurePanel() {
  if (panel) return panel;
  panel = document.createElement('div');
  panel.id = 'jobs-panel';
  panel.hidden = true;
  document.body.appendChild(panel);
  return panel;
}

function labelFor(job) {
  return trackers.get(job.id)?.label || job.kind || 'Job';
}

function render() {
  const el = ensurePanel();
  const list = activeJobs(jobs);
  el.hidden = list.length === 0;
  el.replaceChildren(...list.map((job) => {
    const row = document.createElement('div');
    row.className = 'job-row';
    row.dataset.jobId = job.id;

    const head = document.createElement('div');
    head.className = 'job-head';
    const name = document.createElement('span');
    name.className = 'job-label';
    name.textContent = labelFor(job);
    const pct = document.createElement('span');
    pct.className = 'job-pct';
    pct.textContent = progressLabel(job);
    const cancel = document.createElement('button');
    cancel.className = 'job-cancel';
    cancel.title = 'Cancel';
    cancel.setAttribute('aria-label', `Cancel ${labelFor(job)}`);
    cancel.textContent = '×';
    cancel.addEventListener('click', () => {
      cancel.disabled = true;
      cancelJob(job.id).catch((err) => toast(`Cancel failed: ${err.message}`, 'error'));
    });
    head.append(name, pct, cancel);

    const bar = document.createElement('div');
    bar.className = 'job-bar';
    const fill = document.createElement('div');
    fill.className = 'job-bar-fill';
    fill.style.width = `${Math.round((job.progress || 0) * 100)}%`;
    if (job.state === 'queued') fill.classList.add('queued');
    bar.appendChild(fill);

    row.append(head, bar);
    if (job.message) {
      const msg = document.createElement('div');
      msg.className = 'job-msg';
      msg.textContent = job.message;
      row.appendChild(msg);
    }
    return row;
  }));
}

function settle(job) {
  const tracker = trackers.get(job.id);
  if (tracker) {
    clearInterval(tracker.timer);
    trackers.delete(job.id);
  }
  if (job.state === 'done') {
    tracker?.resolve(job.result ?? {});
  } else if (job.state === 'cancelled') {
    toast(`${tracker?.label || job.kind || 'Job'} cancelled`, 'info');
    const err = new Error('Cancelled');
    err.cancelled = true;
    tracker?.reject(err);
  } else {
    toast(`${tracker?.label || job.kind || 'Job'} failed: ${job.error || 'unknown error'}`, 'error', 8000);
    const err = new Error(job.error || 'Job failed');
    err.jobFailed = true;
    tracker?.reject(err);
  }
}

function apply(evt) {
  const job = applyJobEvent(jobs, evt, finishedIds);
  if (!job) return;
  if (isFinished(job.state)) settle(job);
  render();
}

const INTERRUPTED = 'Interrupted: the backend restarted and lost this job';

/** The backend no longer knows the job (restart): end it as an error and clear its row. */
function interrupt(id) {
  const prev = jobs.get(id);
  apply({ type: 'job_error', id, kind: prev?.kind, state: 'error', progress: prev?.progress ?? 0, error: INTERRUPTED });
}

async function resync() {
  // Snapshot before the request: a job started while it is in flight isn't missing.
  const knownBefore = new Set([...activeJobs(jobs).map((j) => j.id), ...trackers.keys()]);
  try {
    const list = await fetchJobs();
    if (!Array.isArray(list)) return;
    for (const id of missingJobs(jobs, [...trackers.keys()], list, knownBefore)) interrupt(id);
    for (const job of list) {
      // Only finished jobs we were waiting for matter; others finished long ago.
      if (isFinished(job.state) && !jobs.has(job.id) && !trackers.has(job.id)) continue;
      apply(job);
    }
  } catch { /* backend without /api/jobs or offline: the widget just stays empty */ }
}

/** Start listening. Idempotent. */
export function initJobs() {
  if (started) return;
  started = true;
  onServerEvent(apply);
  onServerEventsOpen(resync);
  resync();
}

/**
 * Follow a job started by a feature. Resolves with `job.result` on done, rejects on
 * error or cancel. Polls GET /api/jobs/{id} as a fallback when SSE events are missed.
 * @param {{id: string}|string} jobOrId  A job body (from the starting request) or its id
 * @param {{label?: string}} [opts]
 */
export function trackJob(jobOrId, { label } = {}) {
  initJobs();
  const job = typeof jobOrId === 'string' ? { id: jobOrId } : jobOrId;
  // The job may already have finished (SSE is faster than the starting response);
  // forget that so the poll below can deliver its final state.
  finishedIds.delete(job.id);
  return new Promise((resolve, reject) => {
    const timer = setInterval(async () => {
      try {
        apply(await fetchJob(job.id));
      } catch (err) {
        if (err.status === 404) interrupt(job.id);
        // anything else (offline, 5xx): keep waiting for SSE / the next poll
      }
    }, POLL_MS);
    trackers.set(job.id, { label, resolve, reject, timer });
    if (job.state) apply(job);
    else render();
  });
}
