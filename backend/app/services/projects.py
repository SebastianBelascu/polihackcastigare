"""Transactional project mutations with candidate validation and optimistic version checks."""

from copy import deepcopy
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.config import settings
from app.database.session import now, uid
from app.domain.engines import validate, wardrobe
from app.database.models import (
    AIQuota, ConstructionRule, DesignCandidate, Material, PriceEstimate, Project,
    ProjectVersion, Quote, ValidationResult,
)
from app.domain.schemas import Snapshot, WardrobeParameters
from app.core.security import Actor, project_access


def materials_map(db: Session) -> dict:
    return {m.id: {"id": m.id, "name": m.name, "thickness_mm": float(m.thickness_mm),
                   "type": m.type, "decor": m.decor,
                   "sheet_width_mm": float(m.sheet_width_mm),
                   "sheet_length_mm": float(m.sheet_length_mm),
                   "grain_required": m.grain_required, "properties": m.properties}
            for m in db.scalars(select(Material))}


def material_images(db: Session, snapshot: dict) -> dict[str, str]:
    material_ids = {component["material_id"] for item in snapshot.get("furniture", [])
                    for component in item["components"]}
    if not material_ids:
        return {}
    rows = db.execute(select(Material.id, Material.properties).where(Material.id.in_(material_ids)))
    return {material_id: url for material_id, props in rows
            if isinstance(url := props.get("image_url"), str) and url}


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
    result = validate(snapshot, construction_rules(db), materials_map(db))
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


def propose_add(db, actor, project_id, version_id, parameters, position, key, *,
                component_materials: dict[str, UUID] | None = None):
    snapshot = Snapshot.model_validate(exact_version(db, project_id, version_id).snapshot)
    # Deterministic ID makes replays produce the same physical furniture identifiers.
    from uuid import NAMESPACE_URL, uuid5
    furniture_id = str(uuid5(NAMESPACE_URL, f"{project_id}:{key}"))
    furniture = wardrobe(WardrobeParameters.model_validate(parameters), furniture_id, position)
    if component_materials:
        components = {component.name: component for component in furniture.components}
        if unknown := component_materials.keys() - components.keys():
            raise HTTPException(422, f"Unknown component names: {', '.join(sorted(unknown))}")
        for name, material_id in component_materials.items():
            components[name].material_id = material_id
    snapshot.furniture.append(furniture)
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
            snapshot.furniture[i] = wardrobe(
                WardrobeParameters.model_validate(changes["furniture_parameters"]),
                str(furniture.id), furniture.position_mm, furniture)
        elif changes.get("material_id"):
            for component in matching:
                component.material_id = UUID(changes["material_id"])
        else:
            raise HTTPException(422, "No supported change supplied")
    if targets != found or not targets:
        raise HTTPException(409, "Selection is missing or stale; select the component again")
    return candidate(db, actor, project_id, version_id, snapshot, key)


def public_snapshot(db: Session, actor: Actor, project_id: str) -> dict:
    project = project_access(db, actor, project_id)
    version = exact_version(db, project_id, project.current_version_id)
    estimate = db.scalar(select(PriceEstimate).where(PriceEstimate.version_id == version.id)
                         .order_by(PriceEstimate.created_at.desc()))
    quota = db.scalar(select(AIQuota).where(AIQuota.project_id == project_id,
                                          AIQuota.user_id == project.user_id))
    validation = db.scalar(select(ValidationResult).where(ValidationResult.version_id == version.id)
                           .order_by(ValidationResult.created_at.desc()))
    return {"project_id": project.id, "name": project.name, "version_id": version.id,
            "version_number": version.version_number, "status": project.status,
            **version.snapshot,
            "material_images": material_images(db, version.snapshot),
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
