"""Transactional project mutations with candidate validation and optimistic version checks."""

from copy import deepcopy
from math import atan2, cos, pi, sin

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.config import settings
from app.database.session import now, uid
from app.domain.engines import validate
from app.domain.geometry import bounds, wall_frame
from app.domain.kitchen_layout import APPLIANCES, island_units, plan_kitchen
from app.domain.templates import build, footprint, kitchen_modules
from app.services.catalog import catalog_lookup
from app.database.models import (
    AIQuota, ConstructionRule, DesignCandidate, Material, Order, PriceEstimate, Project,
    ProjectVersion, Quote, SupplierOffer, ValidationResult,
)
from app.domain.schemas import FurnitureParameters, Snapshot
from app.core.security import Actor, project_access


def materials_map(db: Session) -> dict:
    """Catalog materials with the sheets in stock: the largest declared stock among the
    material's valid supplier offers (None when no offer declares a stock)."""
    stock: dict[str, float] = {}
    for offer in db.scalars(select(SupplierOffer)):
        if offer.stock_quantity is None or (offer.valid_until and offer.valid_until < now()):
            continue
        stock[offer.material_id] = max(stock.get(offer.material_id, 0), float(offer.stock_quantity))
    return {m.id: {"id": m.id, "name": m.name, "thickness_mm": float(m.thickness_mm),
                   "sheet_width_mm": float(m.sheet_width_mm),
                   "sheet_length_mm": float(m.sheet_length_mm),
                   "grain_required": m.grain_required, "properties": m.properties,
                   "stock_quantity": stock.get(m.id)}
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
                      construction_rules(db), materials_map(db), catalog_lookup(db))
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
    rules, materials, catalog = construction_rules(db), materials_map(db), catalog_lookup(db)
    for wall in walls:
        for offset in range(0, int(wall.length - width) + 1, 50):
            put_on_wall(furniture, wall, offset)
            issues = validate(snapshot, rules, materials, catalog)["issues"]
            if not any(i["severity"] == "error" and i["code"] in PLACEMENT_CODES
                       and i["component_id"] == str(furniture.id) for i in issues):
                return
    put_on_wall(furniture, walls[0], 0)


# Free space between the kitchen run and the island's fronts: 1000-1200 mm is the usual aisle.
ISLAND_AISLES_MM = (1100, 1000, 1200, 900)


def place_island(db: Session, snapshot: Snapshot, furniture) -> None:
    """A kitchen island without a position: parallel to the longest kitchen run, centred on it,
    its fronts facing the run across an aisle and the overhang (the stools) on the far side.
    Without a kitchen it goes in the middle of the room. The first aisle that fits wins."""
    width, _, depth = footprint(furniture)
    runs = [f for f in snapshot.furniture if f.type == "kitchen" and f is not furniture
            and not f.parameters.island]
    if not runs:
        room = snapshot.room
        if room:
            x0, z0, x1, z1 = bounds(room.polygon())
            furniture.position_mm = ((x0 + x1 - width) / 2, 0.0, (z0 + z1 - depth) / 2)
        furniture.rotation_rad = (0.0, 0.0, 0.0)
        return
    run = max(runs, key=lambda f: footprint(f)[0])
    run_width, _, run_depth = footprint(run)
    r = run.rotation_rad[1]
    lx, lz = (cos(r), -sin(r)), (sin(r), cos(r))           # along the run, out into the room
    turned = atan2(sin(r + pi), cos(r + pi))               # the island looks back at the run
    rules, materials, catalog = construction_rules(db), materials_map(db), catalog_lookup(db)
    me = str(furniture.id)

    def put(aisle: float) -> None:
        along = run_width / 2 + width / 2                  # its local x runs the other way
        out = run_depth + aisle + depth                    # its back is the far side
        x, _, z = run.position_mm
        furniture.position_mm = (round(x + lx[0] * along + lz[0] * out), 0.0,
                                 round(z + lx[1] * along + lz[1] * out))
        furniture.rotation_rad = (0.0, round(turned, 6), 0.0)

    for aisle in ISLAND_AISLES_MM:
        put(aisle)
        issues = validate(snapshot, rules, materials, catalog)["issues"]
        if not any(i["severity"] == "error" and i["code"] in PLACEMENT_CODES
                   and i["component_id"] == me for i in issues):
            return
    put(ISLAND_AISLES_MM[0])


def put_on_wall(furniture, wall, offset: float) -> None:
    position, rotation = wall_frame(wall, offset, footprint(furniture)[0])
    furniture.position_mm, furniture.rotation_rad = position, (0.0, round(rotation, 6), 0.0)


# what another piece does to this one: overlap, or doors that would hit each other
NEIGHBOUR_CODES = {"COLLISION", "DOOR_CLEARANCE"}


def place_near(db: Session, snapshot: Snapshot, furniture, wall, offset: float) -> None:
    """Put the piece on ``wall`` at ``offset``, or, when another piece is in the way there (two
    pieces meeting in a corner, or a neighbour on the same wall), at the nearest offset along the
    same wall where it no longer collides or blocks doors. Stays put when no spot on that wall is
    free; validation then reports the collision."""
    width = footprint(furniture)[0]
    last = max(0.0, wall.length - width)
    start = min(max(0.0, float(offset)), last)
    if len(snapshot.furniture) < 2:
        return put_on_wall(furniture, wall, start)
    rules, materials, catalog = construction_rules(db), materials_map(db), catalog_lookup(db)
    me = str(furniture.id)

    def blocked(at: float) -> bool:
        put_on_wall(furniture, wall, at)
        return any(i["severity"] == "error" and i["code"] in NEIGHBOUR_CODES
                   and i["component_id"] == me and not i["message"].startswith("Insufficient")
                   for i in validate(snapshot, rules, materials, catalog)["issues"])

    if not blocked(start):
        return
    # nearest first: start ± 50, ± 100, ... within the wall
    steps = int(max(start, last - start) // 50) + 1
    for k in range(1, steps + 1):
        for at in (start + 50 * k, start - 50 * k):
            if 0 <= at <= last and not blocked(at):
                return
    put_on_wall(furniture, wall, start)


def wall_of(snapshot: Snapshot, wall_index: int):
    if not snapshot.room:
        raise HTTPException(422, "Confirm the room before placing furniture on a wall")
    room_walls = snapshot.room.walls()
    if not 0 <= wall_index < len(room_walls):
        raise HTTPException(422, f"Wall {wall_index} does not exist; the room has {len(room_walls)} walls")
    return room_walls[wall_index]


def starting_snapshot(db, project_id, version_id, add_to_candidate_id) -> Snapshot:
    """What a new proposal builds on: an earlier valid candidate of this version, or the project."""
    base = db.get(DesignCandidate, str(add_to_candidate_id)) if add_to_candidate_id else None
    if base and base.project_id != project_id:
        raise HTTPException(409, "Candidate to extend belongs to another project")
    if base and base.base_version_id == version_id:
        if base.status != "valid":
            raise HTTPException(422, "Only a valid candidate can be extended; fix it first")
        return Snapshot.model_validate(base.proposed_snapshot)
    # No candidate, or one from an earlier version (an older turn): start from the project.
    return Snapshot.model_validate(exact_version(db, project_id, version_id).snapshot)


def propose_kitchen(db, actor, project_id, version_id, layout: dict, key,
                    add_to_candidate_id: str | None = None):
    """A whole kitchen in one candidate: a run on each wall (straight, L or U) meeting in the
    corners, plus an optional island. The plan is computed (app.domain.kitchen_layout); the
    model only chooses walls, appliances and finishes. Existing kitchen pieces are replaced."""
    from uuid import NAMESPACE_URL, uuid5
    snapshot = starting_snapshot(db, project_id, version_id, add_to_candidate_id)
    if not snapshot.room:
        raise HTTPException(422, "Confirm the room before planning a kitchen")
    if layout.get("replace_kitchen", True):
        snapshot.furniture = [f for f in snapshot.furniture if f.type != "kitchen"]
    try:
        runs = plan_kitchen(snapshot.room.walls(), layout["walls"], layout.get("lengths_mm") or [],
                            set(layout.get("appliances") or APPLIANCES), layout.get("upper", "cabinet"),
                            layout.get("tall_oven", True), snapshot.room.openings)
    except ValueError as e:
        raise HTTPException(422, f"{e}. Fix the layout and call propose_kitchen_layout again.")
    finish = {k: layout.get(k) for k in (
        "material_id", "back_material_id", "worktop_material_id", "front_material_id",
        "upper_front_material_id", "accent_material_id", "handle_id", "door_style",
        "door_accessory_id") if layout.get(k)}
    common = {"height_mm": layout.get("height_mm", 2200), "depth_mm": 600, "shelves": 0,
              "doors": 0, "drawers": 0, **finish}
    catalog = catalog_lookup(db)
    walls = snapshot.room.walls()
    pieces = [(run, {**common, "width_mm": run.width_mm, "modules": run.modules,
                     "worktop_ends_mm": run.worktop_ends_mm}) for run in runs]
    # a rounded worktop corner goes on the runs whose end on that side is free (a base unit,
    # not a corner unit, no worktop joining another run there)
    rounded = layout.get("rounded_end")
    if rounded:
        kinds = {k: v.get("kind") for k, v in kitchen_modules(catalog).items()}
        for run, params in pieces:
            left = rounded["side"] == "left"
            unit = run.modules[0 if left else -1]
            joined = (run.worktop_ends_mm or [0, 0])[0 if left else 1]
            if kinds.get(unit["type"]) == "base" and unit["type"] != "corner_base" and not joined:
                params["rounded_end"] = rounded
    if layout.get("island_width_mm"):
        pieces.append((None, {**common, "width_mm": round(layout["island_width_mm"]),
                              "modules": island_units(layout["island_width_mm"]),
                              "island": True, "overhang_mm": 300}))
    for i, (run, params) in enumerate(pieces):
        furniture_id = str(uuid5(NAMESPACE_URL, f"{project_id}:{key}:{i}"))
        try:
            furniture = build("kitchen", FurnitureParameters.model_validate(params), furniture_id,
                              catalog=catalog)
        except ValueError as e:
            raise HTTPException(422, f"{e}. Fix the layout and call propose_kitchen_layout again.")
        snapshot.furniture.append(furniture)
        if run is not None:
            put_on_wall(furniture, walls[run.wall_index], run.offset_mm)
        else:
            place_island(db, snapshot, furniture)
    return candidate(db, actor, project_id, version_id, snapshot, key)


def propose_add(db, actor, project_id, version_id, parameters, position, key,
                furniture_type: str = "wardrobe", wall_index: int | None = None,
                offset_mm: float | None = None, add_to_candidate_id: str | None = None):
    """New furniture as a candidate. With ``add_to_candidate_id`` the piece is added to an earlier
    valid candidate of the same base version, so several pieces are previewed and confirmed
    together (a whole living room or bedroom in one proposal)."""
    snapshot = starting_snapshot(db, project_id, version_id, add_to_candidate_id)
    # Deterministic ID makes replays produce the same physical furniture identifiers.
    from uuid import NAMESPACE_URL, uuid5
    furniture_id = str(uuid5(NAMESPACE_URL, f"{project_id}:{key}"))
    try:
        furniture = build(furniture_type, FurnitureParameters.model_validate(parameters),
                          furniture_id, catalog=catalog_lookup(db))
    except ValueError as e:
        raise HTTPException(422, f"{e}. Fix the parameters and call propose_furniture again.")
    snapshot.furniture.append(furniture)
    if position is not None:
        furniture.position_mm = tuple(float(v) for v in position)
    elif wall_index is not None:
        place_near(db, snapshot, furniture, wall_of(snapshot, wall_index), offset_mm or 0)
    elif furniture.type == "kitchen" and furniture.parameters.island:
        place_island(db, snapshot, furniture)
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
        place_near(db, snapshot, target, wall_of(snapshot, wall_index), offset_mm or 0)
    else:
        target.position_mm = tuple(float(v) for v in position)
        if rotation_y is not None:
            target.rotation_rad = (0.0, float(rotation_y), 0.0)
    after = (tuple(target.position_mm), target.rotation_rad[1])
    if all(abs(a - b) < 0.5 for a, b in zip(after[0], before[0])) and abs(after[1] - before[1]) < 1e-4:
        raise HTTPException(422, "Furniture is already at this position; nothing to move")
    return candidate(db, actor, project_id, version_id, snapshot, key)


def propose_remove(db, actor, project_id, version_id, furniture_id: str, key):
    """Candidate without one furniture: a new version like any other edit, so undo brings it back."""
    snapshot = Snapshot.model_validate(exact_version(db, project_id, version_id).snapshot)
    kept = [f for f in snapshot.furniture if str(f.id) != str(furniture_id)]
    if len(kept) == len(snapshot.furniture):
        raise HTTPException(404, "Furniture not found in this project version")
    snapshot.furniture = kept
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
                str(furniture.id), furniture.position_mm, furniture, catalog_lookup(db),
            ).model_copy(update={"rotation_rad": furniture.rotation_rad})  # a turned piece stays turned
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
            "pending_interaction": None,
            **offer_state(db, project, version.id)}


def project_quotes(db: Session, project_id: str) -> list[Quote]:
    """Every quote of the project, newest first, across all its versions."""
    return db.scalars(select(Quote).where(Quote.version_id.in_(
        select(ProjectVersion.id).where(ProjectVersion.project_id == project_id)))
        .order_by(Quote.created_at.desc())).all()


def offer_heads(quotes: list[Quote]) -> list[Quote]:
    """One quote per offer: variants are folded into the quote that heads their group."""
    return [q for q in quotes if (q.variant or {}).get("group_id") in (None, q.id)]


def project_order(db: Session, project_id: str) -> Order | None:
    return db.scalar(select(Order).join(Quote, Quote.id == Order.quote_id)
                     .join(ProjectVersion, ProjectVersion.id == Quote.version_id)
                     .where(ProjectVersion.project_id == project_id, Order.status != "rejected")
                     .limit(1))


def offer_state(db: Session, project: Project, version_id: str) -> dict:
    """The live offer of the current version and the order, from the database (not from the
    browser that issued them), so a project resumes the same way on any device."""
    order = project_order(db, project.id)
    live = next((q for q in offer_heads(project_quotes(db, project.id))
                 if q.version_id == version_id and q.status == "sent"), None)
    return {"quote_id": live.id if live else None, "order_id": order.id if order else None}


def project_summary(db: Session, project: Project) -> dict:
    """What the project history shows without opening the project: design, room, offers."""
    version = db.get(ProjectVersion, project.current_version_id) if project.current_version_id else None
    snapshot = version.snapshot if version else {}
    room = snapshot.get("room") or None
    quotes = project_quotes(db, project.id)
    heads = offer_heads(quotes)
    # The history also shows an order the firm declined, with its reason.
    order = db.scalar(select(Order).join(Quote, Quote.id == Order.quote_id)
                      .join(ProjectVersion, ProjectVersion.id == Quote.version_id)
                      .where(ProjectVersion.project_id == project.id)
                      .order_by(Order.accepted_at.desc()).limit(1))
    latest = heads[0] if heads else None
    return {"version_number": version.version_number if version else None,
            "furniture": [f.get("name") or f.get("type") for f in snapshot.get("furniture", [])],
            "room": {"width_mm": room.get("width_mm"), "depth_mm": room.get("depth_mm"),
                     "height_mm": room.get("height_mm"),
                     "confirmed": room.get("measurements_status") == "confirmed"} if room else None,
            "offers": len(heads),
            "latest_quote": {"id": latest.id, "status": latest.status, "currency": latest.currency,
                             "total_minor": latest.total_minor, "created_at": latest.created_at,
                             "variants": max(1, sum(1 for q in quotes if (q.variant or {})
                                                    .get("group_id") == latest.id))}
            if latest else None,
            "order": {"id": order.id, "status": order.status, "total_minor": order.total_minor,
                      "currency": order.currency, "accepted_at": order.accepted_at,
                      "company_review": order.company_review}
            if order else None}
