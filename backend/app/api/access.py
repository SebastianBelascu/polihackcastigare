"""Project AI usage and quota access requests."""

from uuid import UUID

from fastapi import APIRouter, HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.api.common import AUTH, DB, record_dict
from app.core.security import Actor, project_access
from app.database.models import (
    AIAccessRequest,
    AIQuota,
    AIQuotaAdjustment,
)
from app.database.session import now
from app.domain.schemas import (
    AccessRequestInput,
    ReviewInput,
)
from app.services.projects import (
    public_snapshot,
)

router = APIRouter()


@router.get("/projects/{project_id}/ai-usage")
def ai_usage(project_id: UUID, actor: Actor = AUTH, db: Session = DB):
    return public_snapshot(db, actor, str(project_id))["ai_usage"]


@router.post("/projects/{project_id}/ai-access-requests")
def request_access(project_id: UUID, body: AccessRequestInput, actor: Actor = AUTH, db: Session = DB):
    project = project_access(db, actor, str(project_id))
    quota = db.scalar(select(AIQuota).where(AIQuota.project_id == project.id, AIQuota.user_id == project.user_id))
    record = AIAccessRequest(quota_id=quota.id, requested_by=actor.id, **body.model_dump())
    db.add(record)
    db.commit()
    return record_dict(record)


@router.post("/ai-access-requests/{access_id}/review")
def review_access(access_id: UUID, body: ReviewInput, actor: Actor = AUTH, db: Session = DB):
    record = db.scalar(select(AIAccessRequest).where(AIAccessRequest.id == str(access_id)).with_for_update())
    if not record:
        raise HTTPException(404, "Request not found")
    quota = db.get(AIQuota, record.quota_id)
    project_access(db, actor, quota.project_id, {"designer"})
    if record.requested_by == actor.id:
        raise HTTPException(403, "Cannot approve your own quota request")
    if record.status != "pending":
        return record_dict(record)
    record.status, record.reviewed_by, record.reviewed_at = body.decision, actor.id, now()
    if body.decision == "approved":
        db.execute(update(AIQuota).where(AIQuota.id == quota.id)
                   .values(limit_tokens=AIQuota.limit_tokens+record.requested_tokens))
        db.add(AIQuotaAdjustment(quota_id=quota.id, access_request_id=record.id, actor_id=actor.id,
                                 delta_tokens=record.requested_tokens, reason=body.comments))
    db.commit()
    return record_dict(record)
