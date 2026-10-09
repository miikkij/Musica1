import { describe, it, expect } from 'vitest';
import { applyJobEvent, activeJobs, isFinished, progressLabel } from '../src/model/jobs.js';

const ev = (type, state, extra = {}) => ({ type, id: 'j1', kind: 'stems', state, progress: 0, message: '', ...extra });

describe('job state model', () => {
  it('tracks a job from queued through progress to done', () => {
    const jobs = new Map();
    const finished = new Set();
    applyJobEvent(jobs, ev('job_progress', 'queued'), finished);
    expect(activeJobs(jobs).map((j) => j.state)).toEqual(['queued']);
    applyJobEvent(jobs, ev('job_progress', 'running', { progress: 0.5, message: 'half' }), finished);
    expect(jobs.get('j1')).toMatchObject({ state: 'running', progress: 0.5, message: 'half' });
    const done = applyJobEvent(jobs, ev('job_done', 'done', { progress: 1, result: { stems: 4 } }), finished);
    expect(done.result).toEqual({ stems: 4 });
    expect(jobs.size).toBe(0);
    expect(finished.has('j1')).toBe(true);
  });

  it('keeps the previous message when an update has none', () => {
    const jobs = new Map();
    applyJobEvent(jobs, ev('job_progress', 'running', { message: 'loading model' }));
    applyJobEvent(jobs, { type: 'job_progress', id: 'j1', progress: 0.2 });
    expect(jobs.get('j1')).toMatchObject({ message: 'loading model', progress: 0.2, kind: 'stems' });
  });

  it('ignores late events for finished jobs and non-job events', () => {
    const jobs = new Map();
    const finished = new Set();
    applyJobEvent(jobs, ev('job_error', 'cancelled', { error: 'Cancelled' }), finished);
    expect(applyJobEvent(jobs, ev('job_progress', 'running'), finished)).toBeNull();
    expect(jobs.size).toBe(0);
    expect(applyJobEvent(jobs, { type: 'clip_added', filename: 'x.wav' })).toBeNull();
    expect(applyJobEvent(jobs, null)).toBeNull();
  });

  it('accepts GET /api/jobs bodies (no type field)', () => {
    const jobs = new Map();
    applyJobEvent(jobs, { id: 'j2', kind: 'analyze', state: 'running', progress: 0.3, message: '' });
    expect(activeJobs(jobs)).toHaveLength(1);
  });

  it('labels progress', () => {
    expect(progressLabel({ state: 'queued', progress: 0 })).toBe('queued');
    expect(progressLabel({ state: 'running', progress: 0.426 })).toBe('43%');
    expect(isFinished('error')).toBe(true);
    expect(isFinished('running')).toBe(false);
  });
});

describe('missingJobs (backend restarted)', () => {
  it('lists active or tracked jobs the backend no longer knows', async () => {
    const { missingJobs } = await import('../src/model/jobs.js');
    const active = new Map([['a', { id: 'a', state: 'running' }], ['b', { id: 'b', state: 'queued' }]]);
    const listed = [{ id: 'b', state: 'running' }, { id: 'z', state: 'done' }];
    expect(missingJobs(active, ['a', 'c'], listed).sort()).toEqual(['a', 'c']);
    expect(missingJobs(new Map(), [], listed)).toEqual([]);
  });
});

describe('missingJobs only judges jobs known before the list request', () => {
  it('ignores jobs that appeared while GET /api/jobs was in flight', async () => {
    const { missingJobs } = await import('../src/model/jobs.js');
    const active = new Map([['old', { id: 'old', state: 'running' }], ['new', { id: 'new', state: 'running' }]]);
    const knownBefore = new Set(['old']);
    expect(missingJobs(active, ['new'], [], knownBefore)).toEqual(['old']);
    expect(missingJobs(active, ['new'], []).sort()).toEqual(['new', 'old']);   // no snapshot: old behaviour
  });
});
