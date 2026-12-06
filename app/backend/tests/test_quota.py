"""Quota settlement, execution-grant authorization and privilege-boundary regression tests."""

import pytest
from fastapi import HTTPException
from sqlalchemy import select

from app.core.config import settings
from app.database.session import uid
from app.database.models import (
    AIQuota, AIUsageLog, AgentRun, AgentSession, ChatThread, WorkflowRun,
)
from app.services.projects import create_project
from app.services.quota import reserve, settle
from app.domain.schemas import Snapshot
from app.protocols.mcp import execution_grant, tool_context


def agent_execution(db, actor):
    project = create_project(db, actor, "Quota", Snapshot())
    thread = ChatThread(id=uid(), project_id=project.id, user_id=actor.id, langgraph_thread_id=uid())
    db.add(thread)
    db.flush()
    workflow = WorkflowRun(id=uid(), thread_id=thread.id, version_id=project.current_version_id)
    session = AgentSession(id=uid(), thread_id=thread.id, agent_name="design")
    db.add_all([workflow, session])
    db.flush()
    run = AgentRun(id=uid(), workflow_run_id=workflow.id, session_id=session.id,
                   version_id=project.current_version_id, idempotency_key=uid())
    db.add(run)
    db.commit()
    return project, run


def test_quota_reservation_reconciliation_and_duplicate_settlement(db, actor):
    project, run = agent_execution(db, actor)
    quota = db.scalar(select(AIQuota).where(AIQuota.project_id == project.id))
    quota.limit_tokens = 1000
    db.commit()
    log = reserve(project.id, run.id, "test", 800)
    with pytest.raises(HTTPException) as exc:
        reserve(project.id, run.id, "test", 300)
    assert exc.value.status_code == 429
    settle(log, 100, 50)
    settle(log, 100, 50)
    db.refresh(quota)
    assert quota.used_tokens == 150 and quota.reserved_tokens == 0
    failed = reserve(project.id, run.id, "test", 500)
    settle(failed, None, None)
    db.refresh(quota)
    assert quota.used_tokens == 650
    assert db.get(AIUsageLog, failed).metering_status == "conservative"


def test_agent_cannot_use_another_roles_tools(db, actor, monkeypatch):
    project, run = agent_execution(db, actor)
    monkeypatch.setattr(settings(), "service_token", "x"*48)
    grant = execution_grant("design", actor.id, project.id, project.current_version_id, run.id, {})
    with pytest.raises(ValueError, match="not permitted"):
        with tool_context(grant, "generate_document_package"):
            pytest.fail("Design agent must not gain technical execution privileges")
    with tool_context(grant, "get_project_state") as (_, principal, data):
        assert principal.id == actor.id and data["project_id"] == project.id
    run.status = "completed"
    db.commit()
    with pytest.raises(ValueError, match="no longer active"):
        with tool_context(grant, "get_project_state"):
            pytest.fail("Completed execution grants must stop working")
