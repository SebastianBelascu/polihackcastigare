"""Atomic token reservations with conservative settlement on uncertain provider failures."""

from fastapi import HTTPException
from sqlalchemy import select, update

from app.database.session import SessionLocal, now, uid
from app.database.models import AIQuota, AIUsageLog, Project


def reserve(project_id: str, agent_run_id: str, model: str, tokens: int) -> str:
    with SessionLocal() as db:
        owner = db.get(Project, project_id).user_id
        quota = db.scalar(select(AIQuota).where(AIQuota.project_id == project_id,
                                              AIQuota.user_id == owner))
        if not quota:
            raise HTTPException(429, "quota_exhausted")
        result = db.execute(update(AIQuota).where(
            AIQuota.id == quota.id,
            AIQuota.used_tokens + AIQuota.reserved_tokens + tokens <= AIQuota.limit_tokens,
        ).values(reserved_tokens=AIQuota.reserved_tokens + tokens))
        if result.rowcount != 1:
            raise HTTPException(429, "quota_exhausted")
        log = AIUsageLog(id=uid(), quota_id=quota.id, agent_run_id=agent_run_id,
                         request_id=uid(), model=model, reserved_tokens=tokens)
        db.add(log)
        db.commit()
        return log.id


def settle(log_id: str, input_tokens: int | None, output_tokens: int | None):
    with SessionLocal() as db:
        log = db.scalar(select(AIUsageLog).where(AIUsageLog.id == log_id).with_for_update())
        if log.status != "reserved":
            return
        # A timeout may happen after provider execution: charge the reservation conservatively.
        actual = input_tokens + output_tokens if input_tokens is not None else log.reserved_tokens
        db.execute(update(AIQuota).where(AIQuota.id == log.quota_id).values(
            reserved_tokens=AIQuota.reserved_tokens-log.reserved_tokens,
            used_tokens=AIQuota.used_tokens+actual))
        log.input_tokens, log.output_tokens = input_tokens, output_tokens
        log.status = "settled"
        log.metering_status = "actual" if input_tokens is not None else "conservative"
        log.reconciled_at = now()
        db.commit()
