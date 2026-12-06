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
    propose_kitchen,
    propose_move as propose_move_candidate,
)
from uuid import UUID

from typing import Literal

from pydantic import Field

from app.domain.schemas import (
    Contract, FurnitureParameters, FurnitureType, Requirements, RoundedEnd, Snapshot,
    TechnicalAssessment,
)
from app.domain.templates import footprint, template_specs
from app.services.catalog import catalog_parts_data
from app.core.security import actor_from_db, project_access

class KitchenLayout(Contract):
    """A whole kitchen: the walls it runs along and the choices; the units are planned for you."""
    walls: list[int] = Field(min_length=1, max_length=3, description=(
        "wall_index of each wall, in order around the room: one wall = straight, two adjacent "
        "walls = L, three = U (the middle one in the middle)"))
    lengths_mm: list[float | None] = Field(default=[], max_length=3, description=(
        "optional length of each run, same order as walls; omitted = as long as fits (the "
        "appliance run up to 4.2 m, the others up to 2.4 m, a U's middle from corner to corner)"))
    appliances: list[Literal["fridge", "oven", "hob", "sink", "dishwasher", "hood"]] = Field(
        default=["fridge", "oven", "hob", "sink", "dishwasher", "hood"])
    tall_oven: bool = Field(default=True, description="oven at eye level in a column with the microwave")
    upper: Literal["cabinet", "niche", "shelves"] = Field(
        default="cabinet", description="above the base units: wall cabinets, an open wooden niche "
                                       "with shorter cabinets above, or open shelves")
    height_mm: float = Field(default=2200, ge=2000, le=2600)
    material_id: UUID = Field(description="body board")
    back_material_id: UUID
    worktop_material_id: UUID = Field(description="a countertop material")
    front_material_id: UUID | None = None
    upper_front_material_id: UUID | None = None
    accent_material_id: UUID | None = Field(default=None, description="niche / open shelves")
    handle_id: UUID | None = None
    door_style: Literal["panel", "glass", "mirror"] = "panel"
    door_accessory_id: UUID | None = Field(default=None, description="glass_door or mirror accessory")
    rounded_end: RoundedEnd | None = Field(default=None, description=(
        "rounded worktop corner at a free end of a run (not at a corner)"))
    island_width_mm: float | None = Field(default=None, ge=1200, le=3000, description=(
        "add an island of this width (base units, worktop with a 300 mm overhang for stools), "
        "placed by the system in front of the appliance run"))
    replace_kitchen: bool = Field(default=True, description="replace the kitchen pieces already there")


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
               "propose_furniture", "propose_kitchen_layout", "propose_component_changes", "propose_move", "validate_candidate",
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
        for f, piece in zip(state.get("furniture", []), snapshot.furniture):
            f["rotation_deg"] = round(degrees(f["rotation_rad"][1]), 1)
            # width x height x depth it really takes (an island includes its overhang)
            f["footprint_mm"] = [round(v) for v in footprint(piece)]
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
    furniture_type: wardrobe, bed, nightstand, dresser, desk, bookcase, tv_unit, kitchen (kitchen:
    parameters.modules left to right from the catalog's kitchen_module types, worktop_material_id,
    upper cabinet|niche|shelves|hood, island + overhang_mm; see templates -> kitchen note),
    modular (parameters.family + segments in parameters.modules: left end, middles, right end or
    a corner, from the catalog's modular_family / modular_segment rows) or custom
    (limits and allowed shelves/doors/drawers per type: get_construction_rules -> templates).
    custom: parameters.parts is the whole piece as boxes {name, role, size_mm [x, y, z],
    position_mm [x, y, z] of the left-bottom-back corner, material_id (a board: thinnest side =
    material thickness, fits one sheet in stock) or catalog_ref (a bought part, e.g. a leg from
    component_types)}; x = width, y = up, z = back to front; parts touch, never overlap, and stand
    on the floor. Any other type: parameters.extra_parts (same boxes, in the template's frame) are
    added to it and lift_mm raises the template body first, e.g. onto legs (up to 400) or
    up the wall for a hung piece (a floating TV unit at 300, an open niche at 1400).
    Dimensions are in mm; material_id and back_material_id are material UUIDs from get_catalog.
    Optional finish from get_catalog accessories: handle_id (category handle) puts a handle on
    every door and drawer; door_style 'glass' or 'mirror' with door_accessory_id (category
    glass_door or mirror); rounded_end {side: left|right, radius_mm 50-300} rounds the front
    corner of the top at the open end (nightstand, dresser, desk, bookcase, tv_unit).
    Two-tone: front_material_id (doors, drawer fronts), upper_front_material_id (kitchen wall
    cabinets), accent_material_id (open niches and shelves, e.g. oak).
    Compartments (bookcase, tv_unit, wardrobe): columns (vertical dividers), column_shelves
    (shelves per column, left to right) and column_widths_mm (relative widths) in parameters.
    Placement: give wall_index (from get_project_state -> room_walls) and optionally offset_mm
    along that wall to stand it with its back on that wall, turned to face the room (if another
    piece is in the way there, it slides along that wall to the nearest free spot). Omit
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
def propose_kitchen_layout(execution_token: str, layout: KitchenLayout,
                           add_to_candidate_id: str | None = None) -> dict:
    """Plan and propose a whole kitchen in one candidate: straight, L (two adjacent walls) or U
    (three walls), optionally with an island. The system lays out every unit: the corner units
    fill the corners and the worktops meet there, the appliances go on the longest run with the
    fridge at its open end, doors in the room are kept free. Use this for any new kitchen or to
    redo one (the existing kitchen pieces are replaced); use propose_furniture only to change a
    single run's units by hand."""
    data = layout.model_dump(mode="json")
    with tool_context(execution_token, "propose_kitchen_layout") as (db, actor, grant):
        record = propose_kitchen(db, actor, grant["project_id"], grant["version_id"], data,
                                 operation_key(grant, "kitchen", {**data, "on": add_to_candidate_id}),
                                 add_to_candidate_id)
        snapshot = record.proposed_snapshot
        # what was built, so the answer can describe it (runs in wall order, then the island)
        result = {"candidate_id": record.id, "status": record.status,
                  "pieces": [{"island": bool(f["parameters"].get("island")),
                              "length_mm": f["parameters"]["width_mm"],
                              "units": [m["type"] for m in f["parameters"]["modules"]]}
                             for f in snapshot["furniture"] if f["type"] == "kitchen"]}
        if record.status != "valid":
            validation = db.scalar(select(ValidationResult).where(
                ValidationResult.candidate_id == record.id))
            result["issues"] = [i["message"] for i in validation.issues if i["severity"] == "error"]
        return result


@mcp.tool()
def propose_component_changes(execution_token: str, changes: ComponentChanges) -> dict:
    """Change only explicitly selected components, or regenerate their parent parameters.
    furniture_parameters is the whole new parameter set of the piece (copy the current one and
    change what was asked, e.g. columns and column_shelves for vertical dividers)."""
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
