"""Real MCP tools with short-lived execution grants scoped to agent, run and project."""

from contextlib import contextmanager
from datetime import timedelta
import hashlib
from math import degrees, radians
import json

import jwt
from fastapi import HTTPException
from mcp.server.fastmcp import FastMCP
from sqlalchemy import select

from app.core.config import settings
from app.database.session import SessionLocal, now
from app.services.documents import generate_package, order_context
from app.database.models import AgentEvent, AgentRun, DesignCandidate, ValidationResult
from app.services.projects import (
    candidate, construction_rules, exact_version, materials_map, propose_add, propose_edit,
    propose_move as propose_move_candidate,
)
from uuid import UUID

from pydantic import Field

from app.domain.schemas import (
    Contract, FurnitureParameters, FurnitureType, Requirements, Snapshot, TechnicalAssessment,
)
from app.domain.templates import footprint, template_specs
from app.services.catalog import catalog_parts_data
from app.core.security import actor_from_db, project_access

class ComponentChanges(Contract):
    """Exactly one change: a catalog material for the selected components, or new parent parameters."""
    material_id: UUID | None = Field(default=None, description="Material UUID from get_catalog")
    furniture_parameters: FurnitureParameters | None = Field(
        default=None, description="Complete new parameters of the selected furniture (mm, material "
                                  "UUIDs from get_catalog); its type stays the same")


mcp = FastMCP("Furniture domain tools", stateless_http=True, json_response=True,
              streamable_http_path="/")

TOOL_RIGHTS = {
    "design": {"get_project_state", "get_catalog", "get_construction_rules",
               "propose_furniture", "propose_component_changes", "propose_move", "validate_candidate",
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
        state = {"version_id": version.id, **version.snapshot,
                 "selected_component_ids": grant.get("selected_component_ids", [])}
        snapshot = Snapshot.model_validate(version.snapshot)
        if snapshot.room:
            state["room_walls"] = room_walls(snapshot)
        for f in state.get("furniture", []):
            f["rotation_deg"] = round(degrees(f["rotation_rad"][1]), 1)
        return state


def room_walls(snapshot: Snapshot) -> list[dict]:
    """Walls described for the agent: where they are, how long, which way they face, openings."""
    out = []
    for w in snapshot.room.walls():
        out.append({"wall_index": w.index, "from_mm": [round(v) for v in w.a],
                    "to_mm": [round(v) for v in w.b], "length_mm": round(w.length),
                    "direction_deg": w.angle_deg,
                    "openings": [o.model_dump() for o in snapshot.room.openings
                                 if o.wall_index == w.index]})
    return out


@mcp.tool()
def get_catalog(execution_token: str) -> dict:
    """Catalog: materials (by UUID, with thickness and decor), component_types (legs, plinth,
    worktop, appliance placeholders such as fridge/oven/hob with their standard sizes) and
    accessories with prices (handles, glass doors and shelves, mirrors; unit 'piece' or 'm2')."""
    with tool_context(execution_token, "get_catalog") as (db, _, grant):
        return {"materials": materials_map(db), **catalog_parts_data(db)}


@mcp.tool()
def get_construction_rules(execution_token: str) -> dict:
    """Configured construction rules plus every supported furniture template (bed, nightstand,
    dresser, desk, bookcase, TV unit, wardrobe, kitchen): dimension limits, allowed shelves/doors/drawers
    and sensible defaults."""
    with tool_context(execution_token, "get_construction_rules") as (db, _, grant):
        rules = construction_rules(db)
        return {**rules, "templates": template_specs(rules)}


@mcp.tool()
def propose_furniture(execution_token: str, parameters: FurnitureParameters,
                      furniture_type: FurnitureType = "wardrobe",
                      position_mm: list[float] | None = None,
                      wall_index: int | None = None, offset_mm: float | None = None,
                      add_to_candidate_id: str | None = None) -> dict:
    """Create and validate one new piece of furniture as a candidate; does not commit the design.
    Several pieces in one proposal: pass the previous valid candidate_id as add_to_candidate_id;
    the result contains every piece so far, return the last candidate_id.
    furniture_type: wardrobe, bed, nightstand, dresser, desk, bookcase, tv_unit or kitchen (kitchen:
    parameters.modules left to right, worktop_material_id; see templates -> kitchen note) (limits and
    allowed shelves/doors/drawers per type: get_construction_rules -> templates).
    Dimensions are in mm; material_id and back_material_id are material UUIDs from get_catalog.
    Optional finish from get_catalog accessories: handle_id (category handle) puts a handle on
    every door and drawer; door_style 'glass' or 'mirror' with door_accessory_id (category
    glass_door or mirror); rounded_end {side: left|right, radius_mm 50-300} rounds the front
    corner of the top at the open end (nightstand, dresser, desk, bookcase, tv_unit).
    Placement: give wall_index (from get_project_state -> room_walls) and optionally offset_mm
    along that wall to stand it with its back on that wall, turned to face the room. Omit
    position_mm and wall_index to place it automatically in the first free spot on a wall."""
    # Typed parameters give the model the exact schema; services keep receiving plain JSON.
    parameters = parameters.model_dump(mode="json")
    with tool_context(execution_token, "propose_furniture") as (db, actor, grant):
        record = propose_add(db, actor, grant["project_id"], grant["version_id"], parameters,
                             position_mm, operation_key(grant, "create", {
                                 "type": furniture_type, "parameters": parameters,
                                 "position": position_mm, "wall": wall_index,
                                 "offset": offset_mm, "on": add_to_candidate_id}),
                             furniture_type, wall_index, offset_mm, add_to_candidate_id)
        result = {"candidate_id": record.id, "status": record.status}
        if record.status != "valid":
            validation = db.scalar(select(ValidationResult).where(
                ValidationResult.candidate_id == record.id))
            result["issues"] = [i["message"] for i in validation.issues if i["severity"] == "error"]
        return result


@mcp.tool()
def propose_component_changes(execution_token: str, changes: ComponentChanges) -> dict:
    """Change only explicitly selected components, or regenerate their parent parameters."""
    changes = changes.model_dump(mode="json", exclude_none=True)
    with tool_context(execution_token, "propose_component_changes") as (db, actor, grant):
        record = propose_edit(db, actor, grant["project_id"], grant["version_id"],
                              grant.get("selected_component_ids", []), changes,
                              operation_key(grant, "edit", changes))
        return {"candidate_id": record.id, "status": record.status,
                "requires_confirmation": bool(changes.get("furniture_parameters"))}


@mcp.tool()
def propose_move(execution_token: str, furniture_id: UUID,
                 position_mm: list[float] | None = Field(default=None, min_length=3, max_length=3),
                 rotation_deg: float | None = None, wall_index: int | None = None,
                 offset_mm: float | None = None) -> dict:
    """Move (and optionally turn) one piece of furniture; does not commit the design.
    Easiest: wall_index (get_project_state -> room_walls) plus offset_mm along that wall puts its
    back on that wall, facing the room. Or give position_mm = [x, y, z] in mm, the furniture's
    back-left-bottom corner in the room plan (y = 0 on the floor), and optionally rotation_deg,
    the turn about the vertical axis through that corner (0 = front facing +z).
    The candidate is validated (inside the room, no collisions, clearance in front of doors,
    room doors and windows kept free)."""
    if position_mm is None and wall_index is None:
        raise ValueError("Give wall_index or position_mm")
    with tool_context(execution_token, "propose_move") as (db, actor, grant):
        record = propose_move_candidate(
            db, actor, grant["project_id"], grant["version_id"], str(furniture_id), position_mm,
            operation_key(grant, "move", {"furniture_id": str(furniture_id), "position": position_mm,
                                          "rotation": rotation_deg, "wall": wall_index,
                                          "offset": offset_mm}),
            radians(rotation_deg) if rotation_deg is not None else None, wall_index, offset_mm)
        result = {"candidate_id": record.id, "status": record.status}
        if record.status != "valid":
            # Give the agent what it needs to correct the position itself.
            snapshot = Snapshot.model_validate(record.proposed_snapshot)
            moved = next(f for f in snapshot.furniture if str(f.id) == str(furniture_id))
            validation = db.scalar(select(ValidationResult).where(ValidationResult.candidate_id == record.id))
            result["issues"] = validation.issues if validation else []
            if snapshot.room:
                width = footprint(moved)[0]
                # Free length on every wall: offset_mm may go from 0 to this value.
                result["allowed_offset_mm"] = {w["wall_index"]: max(0, w["length_mm"] - round(width))
                                               for w in room_walls(snapshot)}
        return result


def operation_key(grant, action, payload):
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
    return f"{grant['agent_run_id']}:{action}:{digest}"


@mcp.tool()
def propose_requirements(execution_token: str, requirements: Requirements) -> dict:
    """Persist a candidate for confirmed requirements/budget; user approval is still required."""
    requirements = requirements.model_dump(mode="json")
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
async def generate_document_package(execution_token: str, assessment: TechnicalAssessment) -> dict:
    """Generate real preliminary CSV, DXF and PDF files for the accepted version.
    Call it once, after get_approved_project, with your structured technical assessment."""
    with tool_context(execution_token, "generate_document_package") as (db, actor, grant):
        package = await generate_package(db, actor, grant["order_id"], assessment.model_dump())
        return {"package_id": package.id, "status": package.status, **package.manifest}
