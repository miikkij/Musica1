from fastapi import APIRouter, HTTPException

from composer.server.services import jobs

router = APIRouter(prefix="/api/jobs", tags=["jobs"])


@router.get("")
def list_jobs():
    """All known jobs, newest first (running, queued and the last finished ones)."""
    return [job.to_dict() for job in jobs.list_jobs()]


@router.get("/{job_id}")
def get_job(job_id: str):
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    return job.to_dict()


@router.post("/{job_id}/cancel")
def cancel_job(job_id: str):
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    cancelled = jobs.cancel(job_id)
    return {"id": job_id, "cancelled": cancelled, "state": job.state}
