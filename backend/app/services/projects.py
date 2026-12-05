"""Transactional project mutations with candidate validation and optimistic version checks."""

from copy import deepcopy

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.config import settings
from app.database.session import now, uid
from app.domain.engines import validate
from app.domain.geometry import wall_frame
from app.domain.templates import build, footprint
from app.database.models import (
    AIQuota, ConstructionRule, DesignCandidate, Material, PriceEstimate, Project,
    ProjectVersion, Quote, ValidationResult,
)
from app.domain.schemas import FurnitureParameters, Snapshot
from app.core.security import Actor, project_access


def materials_map(db: Session) -> dict:
    return {m.id: {"id": m.id, "name": m.name, "thickness_mm": float(m.thickness_mm),
                   "sheet_width_mm": float(m.sheet_width_mm),
                   "sheet_length_mm": float(m.sheet_length_mm),
                   "grain_required": m.grain_required, "properties": m.properties}
            for m in db.scalars(select(Material))}


def construction_rules(db: Session) -> dict:
    rule = db.scalar(select(ConstructionRule).where(ConstructionRule.active.is_(True))
                     .order_by(ConstructionRule.version.desc()))
    if not rule:
        raise HTTPException(422, "No active construction rules; configure catalog first")
    return rule.rules


def exact_version(db: Session, project_id: str, version_id: str) -> ProjectVersion:
    version = db.get(ProjectVersion, version_id)
    if not version or version.project_id != project_id:
        raise HTTPException(404, "Project version not found")
    return version


def create_project(db: Session, actor: Actor, name: str, snapshot: Snapshot) -> Project:
    project = Project(id=uid(), user_id=actor.id, name=name)
    db.add(project)
    db.flush()
    version = ProjectVersion(id=uid(), project_id=project.id, version_number=1,
                             snapshot=snapshot.model_dump(mode="json"), created_by=actor.id,
                             source="user", change_description="Project created")
    db.add(version)
    db.flush()
    project.current_version_id = version.id
    db.add(AIQuota(user_id=actor.id, project_id=project.id,
                   limit_tokens=settings().default_quota_tokens))
    db.commit()
    return project


def candidate(db: Session, actor: Actor, project_id: str, base_version_id: str,
              snapshot: Snapshot, key: str) -> DesignCandidate:
    project = project_access(db, actor, project_id)
    if project.user_id != actor.id:
        project_access(db, actor, project_id, {"designer"})
    existing = db.scalar(select(DesignCandidate).where(DesignCandidate.idempotency_key == key))
    if existing:
        if existing.project_id != project_id:
            raise HTTPException(409, "Idempotency key belongs to another operation")
        if (existing.base_version_id != base_version_id
                or existing.proposed_snapshot != snapshot.model_dump(mode="json")):
            raise HTTPException(409, "Idempotency key reused with different input")
        return existing
    if project.current_version_id != base_version_id:
        raise HTTPException(409, "Project changed; reload its authoritative snapshot")
    exact_version(db, project_id, base_version_id)
    from app.services.catalog import catalog_lookup
    result = validate(snapshot, construction_rules(db), materials_map(db), catalog_lookup(db))
    record = DesignCandidate(id=uid(), project_id=project_id, base_version_id=base_version_id,
                             proposed_snapshot=snapshot.model_dump(mode="json"),
                             status=result["status"], idempotency_key=key)
    db.add(record)
    db.flush()
    db.add(ValidationResult(candidate_id=record.id, scope="preview", **result))
    db.commit()
    return record


def commit(db: Session, actor: Actor, candidate_id: str, description: str,
           source="user", restored_from: str | None = None) -> ProjectVersion:
    record = db.get(DesignCandidate, candidate_id)
    if not record:
        raise HTTPException(404, "Candidate not found")
    project = project_access(db, actor, record.project_id)
    if project.user_id != actor.id:
        project_access(db, actor, record.project_id, {"designer"})
    if record.committed_version_id:
        return exact_version(db, record.project_id, record.committed_version_id)
    if record.status != "valid":
        raise HTTPException(422, "Candidate failed feasibility validation")
    # Revalidate against current catalog/rules, then use a compare-and-swap update.
    result = validate(Snapshot.model_validate(record.proposed_snapshot),
                      construction_rules(db), materials_map(db))
    if result["status"] != "valid":
        raise HTTPException(422, result)
    base = exact_version(db, record.project_id, record.base_version_id)
    new_id = uid()
    locked = db.execute(update(Project).where(Project.id == record.project_id,
                            Project.current_version_id == base.id).values(updated_at=now()))
    if locked.rowcount != 1:
        db.rollback()
        raise HTTPException(409, "Project version changed")
    version = ProjectVersion(id=new_id, project_id=record.project_id,
                             parent_version_id=base.id, version_number=base.version_number + 1,
                             snapshot=deepcopy(record.proposed_snapshot), created_by=actor.id,
                             source=source, restored_from_version_id=restored_from,
                             change_description=description)
    db.add(version)
    db.flush()
    db.execute(update(Project).where(Project.id == record.project_id)
               .values(current_version_id=new_id))
    record.status, record.committed_version_id = "committed", new_id
    accepted_estimates = select(Quote.estimate_id).where(Quote.status == "accepted")
    db.execute(update(PriceEstimate).where(PriceEstimate.version_id == base.id,
                                           PriceEstimate.id.not_in(accepted_estimates))
               .values(status="stale"))
    db.execute(update(Quote).where(Quote.version_id == base.id, Quote.status.in_(["draft", "sent"]))
               .values(status="superseded"))
    db.add(ValidationResult(version_id=new_id, scope="preview", **result))
    db.commit()
    return version


PLACEMENT_CODES = {"ROOM_BOUNDS", "DOOR_CLEARANCE", "COLLISION", "BLOCKS_DOOR", "COVERS_WINDOW",
                   "NEGATIVE_POSITION"}


def place_on_walls(db: Session, snapshot: Snapshot, furniture) -> None:
    """Stand the piece with its back against a wall, front towards the room: the longest walls
    first, sliding 50 mm at a time, first spot without collisions or blocked doors. Falls back to
    the start of the longest wall; validation then reports why it does not fit."""
    room = snapshot.room
    if not room:
        furniture.position_mm, furniture.rotation_rad = (0.0, 0.0, 0.0), (0.0, 0.0, 0.0)
        return
    width = footprint(furniture)[0]
    walls = sorted(room.walls(), key=lambda w: -w.length)
    rules, materials = construction_rules(db), materials_map(db)
    for wall in walls:
        for offset in range(0, int(wall.length - width) + 1, 50):
            put_on_wall(furniture, wall, offset)
            issues = validate(snapshot, rules, materials)["issues"]
            if not any(i["severity"] == "error" and i["code"] in PLACEMENT_CODES
                       and i["component_id"] == str(furniture.id) for i in issues):
                return
    put_on_wall(furniture, walls[0], 0)


def put_on_wall(furniture, wall, offset: float) -> None:
    position, rotation = wall_frame(wall, offset, footprint(furniture)[0])
    furniture.position_mm, furniture.rotation_rad = position, (0.0, round(rotation, 6), 0.0)


def wall_of(snapshot: Snapshot, wall_index: int):
    if not snapshot.room:
        raise HTTPException(422, "Confirm the room before placing furniture on a wall")
    room_walls = snapshot.room.walls()
    if not 0 <= wall_index < len(room_walls):
        raise HTTPException(422, f"Wall {wall_index} does not exist; the room has {len(room_walls)} walls")
    return room_walls[wall_index]


def propose_add(db, actor, project_id, version_id, parameters, position, key,
                furniture_type: str = "wardrobe", wall_index: int | None = None,
                offset_mm: float | None = None, add_to_candidate_id: str | None = None):
    """New furniture as a candidate. With ``add_to_candidate_id`` the piece is added to an earlier
    valid candidate of the same base version, so several pieces are previewed and confirmed
    together (a whole living room or bedroom in one proposal)."""
    if add_to_candidate_id:
        base = db.get(DesignCandidate, str(add_to_candidate_id))
        if not base or base.project_id != project_id or base.base_version_id != version_id:
            raise HTTPException(409, "Candidate to extend is not from this project version")
        if base.status != "valid":
            raise HTTPException(422, "Only a valid candidate can be extended; fix it first")
        snapshot = Snapshot.model_validate(base.proposed_snapshot)
    else:
        snapshot = Snapshot.model_validate(exact_version(db, project_id, version_id).snapshot)
    # Deterministic ID makes replays produce the same physical furniture identifiers.
    from uuid import NAMESPACE_URL, uuid5
    furniture_id = str(uuid5(NAMESPACE_URL, f"{project_id}:{key}"))
    furniture = build(furniture_type, FurnitureParameters.model_validate(parameters), furniture_id)
    snapshot.furniture.append(furniture)
    if position is not None:
        furniture.position_mm = tuple(float(v) for v in position)
    elif wall_index is not None:
        put_on_wall(furniture, wall_of(snapshot, wall_index), offset_mm or 0)
    else:
        place_on_walls(db, snapshot, furniture)
    return candidate(db, actor, project_id, version_id, snapshot, key)


def propose_move(db, actor, project_id, version_id, furniture_id: str, position, key,
                 rotation_y: float | None = None, wall_index: int | None = None,
                 offset_mm: float | None = None):
    """Candidate with one furniture moved (absolute position and optional turn, or a wall and an
    offset along it); feasibility is checked by the normal validation of the candidate."""
    snapshot = Snapshot.model_validate(exact_version(db, project_id, version_id).snapshot)
    target = next((f for f in snapshot.furniture if str(f.id) == str(furniture_id)), None)
    if target is None:
        raise HTTPException(404, "Furniture not found in this project version")
    before = (tuple(target.position_mm), target.rotation_rad[1])
    if wall_index is not None:
        put_on_wall(target, wall_of(snapshot, wall_index), offset_mm or 0)
    else:
        target.position_mm = tuple(float(v) for v in position)
        if rotation_y is not None:
            target.rotation_rad = (0.0, float(rotation_y), 0.0)
    after = (tuple(target.position_mm), target.rotation_rad[1])
    if all(abs(a - b) < 0.5 for a, b in zip(after[0], before[0])) and abs(after[1] - before[1]) < 1e-4:
        raise HTTPException(422, "Furniture is already at this position; nothing to move")
    return candidate(db, actor, project_id, version_id, snapshot, key)


def propose_edit(db, actor, project_id, version_id, component_ids, changes, key):
    snapshot = Snapshot.model_validate(exact_version(db, project_id, version_id).snapshot)
    targets = set(component_ids)
    found = set()
    for i, furniture in enumerate(snapshot.furniture):
        matching = [c for c in furniture.components if str(c.id) in targets]
        if not matching:
            continue
        found.update(str(c.id) for c in matching)
        if changes.get("furniture_parameters"):
            snapshot.furniture[i] = build(
                furniture.type, FurnitureParameters.model_validate(changes["furniture_parameters"]),
                str(furniture.id), furniture.position_mm, furniture)
        elif changes.get("material_id"):
            from uuid import UUID
            if any(c.kind != "board" for c in matching):
                raise HTTPException(422, "Only boards take a sheet material; glass, mirrors, "
                                         "handles and appliances come from the catalog")
            for component in matching:
                component.material_id = UUID(changes["material_id"])
        elif changes.get("position_mm") is not None or changes.get("rotation_rad") is not None:
            # Component positions are local to the furniture: moving it moves every panel.
            if changes.get("position_mm") is not None:
                furniture.position_mm = tuple(float(v) for v in changes["position_mm"])
            if changes.get("rotation_rad") is not None:
                furniture.rotation_rad = tuple(float(v) for v in changes["rotation_rad"])
        else:
            raise HTTPException(422, "No supported change supplied")
    if targets != found or not targets:
        raise HTTPException(409, "Selection is missing or stale; select the component again")
    return candidate(db, actor, project_id, version_id, snapshot, key)


def public_snapshot(db: Session, actor: Actor, project_id: str) -> dict:
    project = project_access(db, actor, project_id)
    version = exact_version(db, project_id, project.current_version_id)
    estimate = db.scalar(select(PriceEstimate).where(PriceEstimate.version_id == version.id,
                                                    PriceEstimate.variant_of.is_(None))
                         .order_by(PriceEstimate.created_at.desc()))
    quota = db.scalar(select(AIQuota).where(AIQuota.project_id == project_id,
                                          AIQuota.user_id == project.user_id))
    validation = db.scalar(select(ValidationResult).where(ValidationResult.version_id == version.id)
                           .order_by(ValidationResult.created_at.desc()))
    return {"project_id": project.id, "name": project.name, "version_id": version.id,
            "version_number": version.version_number, "status": project.status,
            **version.snapshot,
            "validation": {"status": validation.status, "issues": validation.issues}
            if validation else {"status": "pending", "issues": []},
            "estimate": {"id": estimate.id, "status": estimate.status,
                         "version_id": estimate.version_id, "total_minor": estimate.total_minor,
                         "currency": estimate.currency,
                         "demo": bool(estimate.pricing_rules_snapshot.get("demo")),
                         "pricing_basis": "configured_allowances" if estimate.pricing_rules_snapshot.get(
                             "allowance_pricing") else "configured_operations",
                         "budget_difference_minor": (
                             estimate.total_minor - version.snapshot["requirements"]["budget"]["amount_minor"]
                             if estimate.total_minor is not None and version.snapshot["requirements"][
                                 "budget"]["amount_minor"] is not None else None)}
            if estimate else {"status": "pending"},
            "ai_usage": {"used_tokens": quota.used_tokens, "reserved_tokens": quota.reserved_tokens,
                         "limit_tokens": quota.limit_tokens,
                         "status": "available" if quota.used_tokens + quota.reserved_tokens <
                         quota.limit_tokens else "quota_exhausted"} if quota else None,
            "pending_interaction": None}
