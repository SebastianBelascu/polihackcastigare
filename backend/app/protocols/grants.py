"""Shared tool permissions and signed execution grants."""

from datetime import timedelta

import jwt
from fastapi import HTTPException

from app.core.config import settings
from app.database.session import now

TOOL_RIGHTS = {
    "design": {"get_project_state", "get_catalog", "get_construction_rules",
               "propose_furniture", "propose_component_changes", "propose_move", "validate_candidate",
               "propose_requirements", "search_similar_projects"},
    "pricing": {"get_project_state", "get_catalog", "get_construction_rules", "get_pricing_context"},
    "documentation_execution": {"get_approved_project", "generate_document_package"},
}


def execution_grant(agent: str, actor_id: str, project_id: str, version_id: str,
                    run_id: str, extra: dict) -> str:
    secret = settings().service_token
    if len(secret) < 32:
        raise HTTPException(503, "Configure SERVICE_TOKEN with at least 32 characters")
    return jwt.encode({"sub": actor_id, "agent": agent, "project_id": project_id,
                       "version_id": version_id, "agent_run_id": run_id, **extra,
                       "exp": now()+timedelta(minutes=10), "aud": "furniture-tools"},
                      secret, algorithm="HS256")


def decode_grant(token: str) -> dict:
    return jwt.decode(token, settings().service_token, algorithms=["HS256"],
                      audience="furniture-tools", options={"require": ["exp", "sub"]})
