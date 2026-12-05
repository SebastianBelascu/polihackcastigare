"""Real MCP tools with short-lived execution grants scoped to agent, run and project."""

from contextlib import contextmanager
from datetime import timedelta
import hashlib
import json
from urllib.parse import urlsplit
from uuid import UUID

import jwt
from fastapi import HTTPException
from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from sqlalchemy import select

from app.core.config import settings
from app.database.session import SessionLocal, now
from app.services.documents import generate_package, order_context
from app.database.models import AgentEvent, AgentRun, DesignCandidate, ValidationResult
from app.services.projects import (
    candidate, construction_rules, exact_version, materials_map, propose_add, propose_edit,
)
from app.domain.schemas import Requirements, Snapshot
from app.core.security import actor_from_db, project_access

mcp = FastMCP("Furniture domain tools", stateless_http=True, json_response=True,
              streamable_http_path="/", transport_security=TransportSecuritySettings(
                  enable_dns_rebinding_protection=True,
                  allowed_hosts=["127.0.0.1:*", "localhost:*", "[::1]:*",
                                 urlsplit(settings().mcp_base_url).netloc],
                  allowed_origins=["http://127.0.0.1:*", "http://localhost:*", "http://[::1]:*"],
              ))

TOOL_RIGHTS = {
    "design": {"get_project_state", "get_catalog", "get_construction_rules",
               "propose_furniture", "propose_component_changes", "validate_candidate",
               "propose_requirements", "search_similar_projects"},
    "pricing": {"get_project_state", "get_catalog", "get_construction_rules", "get_pricing_context"},
    "documentation_execution": {"get_approved_project", "generate_document_package"},
}


def execution_grant(agent: str, actor_id: str, project_id: str, version_id: str,
                    run_id: str, extra: dict) -> str:
    if not settings().service_token or len(settings().service_token) < 32:
        raise HTTPException(503, "Configure SERVICE_TOKEN with at least 32 characters")
    return jwt.encode({"sub": actor_id, "agent": agent, "project_id": project_id,
                       "version_id": version_id, "agent_run_id": run_id, **extra,
                       "exp": now()+timedelta(minutes=10), "aud": "furniture-tools"},
                      settings().service_token, algorithm="HS256")


@contextmanager
def tool_context(token: str, name: str):
    try:
        grant = jwt.decode(token, settings().service_token, algorithms=["HS256"],
                           audience="furniture-tools", options={"require": ["exp", "sub"]})
    except jwt.PyJWTError as exc:
        raise ValueError("Invalid execution grant") from exc
    if name not in TOOL_RIGHTS.get(grant["agent"], set()):
        raise ValueError("Tool not permitted for this agent")
    with SessionLocal() as db:
        actor = actor_from_db(db, grant["sub"])
        project_access(db, actor, grant["project_id"])
        run = db.get(AgentRun, grant["agent_run_id"])
        if not run or run.status != "running":
            raise ValueError("Agent run is no longer active")
        db.add(AgentEvent(workflow_run_id=run.workflow_run_id, agent_run_id=run.id,
                          protocol="MCP", event_type=name,
                          payload={"version_id": grant["version_id"]}))
        db.commit()
        yield db, actor, grant


@mcp.tool()
def get_project_state(execution_token: str) -> dict:
    """Read exact authorized design version, never an arbitrary latest snapshot."""
    with tool_context(execution_token, "get_project_state") as (db, actor, grant):
        version = exact_version(db, grant["project_id"], grant["version_id"])
        return {"version_id": version.id, **version.snapshot,
                "selected_component_ids": grant.get("selected_component_ids", [])}


@mcp.tool()
def get_catalog(execution_token: str) -> dict:
    """List configured materials with thickness, decor, and available swatch URLs."""
    with tool_context(execution_token, "get_catalog") as (db, _, grant):
        return materials_map(db)


@mcp.tool()
def get_construction_rules(execution_token: str) -> dict:
    """Retrieve actual configured limits for supported parametric wardrobes."""
    with tool_context(execution_token, "get_construction_rules") as (db, _, grant):
        return construction_rules(db)


@mcp.tool()
def propose_furniture(execution_token: str, parameters: dict,
                      position_mm: list[float] | None = None,
                      component_materials: dict[str, UUID] | None = None) -> dict:
    """Create a wardrobe candidate. Map component names to catalog material IDs to override their finish.

    Names are left, right, bottom, top, back, shelf_1 and up, or door_1 and up.
    """
    payload = {"parameters": parameters, "position": position_mm}
    if component_materials:
        payload["component_materials"] = {
            name: str(material_id) for name, material_id in component_materials.items()
        }
    with tool_context(execution_token, "propose_furniture") as (db, actor, grant):
        record = propose_add(db, actor, grant["project_id"], grant["version_id"], parameters,
                             position_mm or [0, 0, 0], operation_key(grant, "create", payload),
                             component_materials=component_materials)
        return {"candidate_id": record.id, "status": record.status}


@mcp.tool()
def propose_component_changes(execution_token: str, changes: dict) -> dict:
    """Change only explicitly selected components, or regenerate their parent parameters."""
    with tool_context(execution_token, "propose_component_changes") as (db, actor, grant):
        record = propose_edit(db, actor, grant["project_id"], grant["version_id"],
                              grant.get("selected_component_ids", []), changes,
                              operation_key(grant, "edit", changes))
        return {"candidate_id": record.id, "status": record.status,
                "requires_confirmation": bool(changes.get("furniture_parameters"))}


def operation_key(grant, action, payload):
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
    return f"{grant['agent_run_id']}:{action}:{digest}"


@mcp.tool()
def propose_requirements(execution_token: str, requirements: dict) -> dict:
    """Persist a candidate for confirmed requirements/budget; user approval is still required."""
    with tool_context(execution_token, "propose_requirements") as (db, actor, grant):
        snapshot = Snapshot.model_validate(exact_version(db, grant["project_id"], grant["version_id"]).snapshot)
        snapshot.requirements = Requirements.model_validate(requirements)
        record = candidate(db, actor, grant["project_id"], grant["version_id"], snapshot,
                           operation_key(grant, "requirements", requirements))
        return {"candidate_id": record.id, "status": record.status}


@mcp.tool()
def search_similar_projects(execution_token: str, furniture_type: str = "wardrobe") -> list[dict]:
    """Return up to five authorized historical snapshots; never fabricate shop evidence."""
    from app.database.models import Project, ProjectMember, ProjectVersion
    from sqlalchemy import or_
    with tool_context(execution_token, "search_similar_projects") as (db, actor, grant):
        allowed = select(ProjectMember.project_id).where(ProjectMember.user_id == actor.id)
        projects = db.scalars(select(Project).where(or_(Project.user_id == actor.id,
                                                        Project.id.in_(allowed))).limit(20)).all()
        results = []
        for project in projects:
            if project.id == grant["project_id"]:
                continue
            version = db.get(ProjectVersion, project.current_version_id)
            furniture = [f for f in version.snapshot.get("furniture", []) if f["type"] == furniture_type]
            if furniture:
                results.append({"project_id": project.id, "version_id": version.id,
                                "furniture": furniture, "source": "authorized_project"})
            if len(results) == 5:
                break
        return results


@mcp.tool()
def validate_candidate(execution_token: str, candidate_id: str) -> dict:
    """Read persisted feasibility findings for a candidate in this exact project/version."""
    with tool_context(execution_token, "validate_candidate") as (db, _, grant):
        candidate = db.get(DesignCandidate, candidate_id)
        if (not candidate or candidate.project_id != grant["project_id"]
                or candidate.base_version_id != grant["version_id"]):
            raise ValueError("Candidate is not part of this execution")
        result = db.scalar(select(ValidationResult).where(ValidationResult.candidate_id == candidate.id))
        return {"status": result.status, "issues": result.issues}


@mcp.tool()
def get_pricing_context(execution_token: str) -> dict:
    """Read verified BOM, nesting and rate inputs supplied by the workflow."""
    with tool_context(execution_token, "get_pricing_context") as (db, __, grant):
        return db.get(AgentRun, grant["agent_run_id"]).result["input"]


@mcp.tool()
def get_approved_project(execution_token: str) -> dict:
    """Read accepted order snapshot and deterministic manufacturing blockers."""
    with tool_context(execution_token, "get_approved_project") as (db, actor, grant):
        ctx = order_context(db, actor, grant["order_id"])
        if ctx["version"].id != grant["version_id"]:
            raise ValueError("Accepted version mismatch")
        return {"version_id": ctx["version"].id, "snapshot": ctx["version"].snapshot,
                "blockers": ctx["blockers"], "bom_id": ctx["estimate"].bom_id}


@mcp.tool()
async def generate_document_package(execution_token: str, assessment: dict) -> dict:
    """Generate real preliminary CSV, DXF and PDF files for the accepted version."""
    from app.domain.schemas import TechnicalAssessment
    assessment = TechnicalAssessment.model_validate(assessment)
    with tool_context(execution_token, "generate_document_package") as (db, actor, grant):
        package = await generate_package(db, actor, grant["order_id"], assessment.model_dump())
        return {"package_id": package.id, "status": package.status, **package.manifest}
