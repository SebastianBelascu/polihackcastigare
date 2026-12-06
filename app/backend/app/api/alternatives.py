"""Finite, explicitly requested material alternatives with global nesting and preliminary prices."""

from copy import deepcopy
from uuid import UUID, uuid5

from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.session import now, session_dependency
from app.domain.engines import calculate_price, derive_bom, nest, rounded_corner_count
from app.database.models import DesignCandidate, PriceEstimate, PricingAssessment, SupplierOffer
from app.services.projects import candidate, commit, exact_version, materials_map, public_snapshot
from app.domain.schemas import Mutation, Snapshot
from app.core.security import Actor, current_actor, project_access

router = APIRouter()


class AlternativeInput(Mutation):
    # Explicit catalog choices prevent silent replacement of user-mandated materials.
    allowed_material_ids: list[UUID] = Field(min_length=1, max_length=3)
    selected_component_ids: list[UUID] = Field(min_length=1, max_length=100)


@router.post("/projects/{project_id}/budget-alternatives")
def budget_alternatives(project_id: UUID, body: AlternativeInput,
                        actor: Actor = Depends(current_actor), db: Session = Depends(session_dependency)):
    project = project_access(db, actor, str(project_id))
    version_id = str(body.expected_version_id)
    if project.current_version_id != version_id:
        raise HTTPException(409, "Alternatives require the current version")
    version = exact_version(db, project.id, version_id)
    original = Snapshot.model_validate(version.snapshot)
    if original.requirements.mandatory_requirements:
        raise HTTPException(422, "Review mandatory requirements explicitly before proposing substitutions")
    estimate = db.scalar(select(PriceEstimate).where(PriceEstimate.version_id == version_id,
                                                    PriceEstimate.status == "complete",
                                                    PriceEstimate.variant_of.is_(None))
                         .order_by(PriceEstimate.created_at.desc()))
    if not estimate:
        raise HTTPException(422, "Calculate a complete estimate before comparing alternatives")
    assessment = db.get(PricingAssessment, estimate.assessment_id)
    mats = materials_map(db)
    offers = deepcopy(estimate.rates_snapshot)
    parts = offers.pop("parts", [])  # bought parts do not change with the board material
    for offer in db.scalars(select(SupplierOffer).where(SupplierOffer.currency == estimate.currency,
                                                       SupplierOffer.unit == "sheet")
                            .order_by(SupplierOffer.price_minor)):
        if offer.valid_until and offer.valid_until.replace(tzinfo=now().tzinfo) <= now():
            continue
        if offer.material_id not in offers:
            offers[offer.material_id] = {"price_minor": offer.price_minor, "offer_id": offer.id}
    selected = {str(c) for c in body.selected_component_ids}
    all_components = {str(c.id): c for f in original.furniture for c in f.components
                      if c.kind == "board"}
    if not selected <= all_components.keys():
        raise HTTPException(409, "Selection is stale")
    results = []
    for material_id in dict.fromkeys(str(m) for m in body.allowed_material_ids):
        mat = mats.get(material_id)
        if not mat or material_id not in offers:
            continue
        # A previous labor assessment is reusable only as a preliminary comparison for
        # explicitly equivalent machining classes. Commit still requires a new assessment.
        machining_class = mat["properties"].get("machining_class")
        if not machining_class or any(
            mats[str(all_components[c].material_id)]["properties"].get("machining_class") != machining_class
            or all_components[c].thickness_mm != mat["thickness_mm"] for c in selected
        ):
            continue
        changed = original.model_copy(deep=True)
        for furniture in changed.furniture:
            for component in furniture.components:
                if str(component.id) in selected:
                    component.material_id = UUID(material_id)
        record = candidate(db, actor, project.id, version_id, changed,
                           f"{body.idempotency_key}:{material_id}")
        if record.status != "valid":
            continue
        items = derive_bom(changed)
        for item in items:
            item["id"] = str(uuid5(UUID(record.id), item["component_ref"]))
        try:
            packed = nest(items, mats)
        except ValueError:
            continue
        price = calculate_price(packed, offers, len(items), assessment.result,
                                 estimate.pricing_rules_snapshot, version.snapshot["requirements"],
                                 parts, rounded_corner_count(changed))
        if price["total_minor"] is None or price["total_minor"] >= estimate.total_minor:
            continue
        amount = original.requirements.budget.amount_minor
        results.append({"candidate_id": record.id, "base_version_id": version_id,
                        "material_id": material_id, "total_minor": price["total_minor"],
                        "currency": estimate.currency, "status": "preliminary_comparison",
                        "savings_minor": estimate.total_minor-price["total_minor"],
                        "within_budget": price["total_minor"] <= amount if amount is not None else None,
                        "requires_reassessment_after_commit": True,
                        "assumptions": ["Same declared machining class; prior labor assessment reused for comparison"]})
    return {"version_id": version_id, "alternatives": sorted(results, key=lambda x: x["total_minor"]),
            "message": "No cheaper compatible candidate found" if not results else "Explicit selection required"}


@router.post("/projects/{project_id}/candidates/{candidate_id}/commit")
def accept_alternative(project_id: UUID, candidate_id: UUID, body: Mutation,
                        actor: Actor = Depends(current_actor), db: Session = Depends(session_dependency)):
    project_access(db, actor, str(project_id))
    record = db.get(DesignCandidate, str(candidate_id))
    if not record or record.project_id != str(project_id):
        raise HTTPException(404, "Candidate not found")
    if record.base_version_id != str(body.expected_version_id):
        raise HTTPException(409, "Candidate version mismatch")
    commit(db, actor, record.id, "User accepted proposed alternative")
    return public_snapshot(db, actor, str(project_id))
