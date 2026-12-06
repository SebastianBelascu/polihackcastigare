"""Version-bound BOM, nesting, assessment and quotation services with frozen rate inputs."""

import logging

from copy import deepcopy
from datetime import timedelta
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import select

from app.database.session import now, uid
from app.domain.engines import (
    calculate_price, derive_bom, derive_parts, money, nest, price_parts, rounded_corner_count,
    sheets_over_stock, validate,
)
from app.database.models import (
    BOM, BOMItem, MaterialOption, NestingJob, NestingPlacement, NestingSheet, Order,
    PriceEstimate, PricingAssessment, PricingRule, Quote, SupplierOffer, LaborEstimateRecord,
    QuoteItem, Project,
)
from app.services.catalog import catalog_lookup
from app.services.projects import construction_rules, exact_version, materials_map
from app.domain.schemas import CommercialAssessment, Snapshot
from app.core.security import project_access


def prepare_estimate(db, actor, project_id: str, version_id: str) -> dict:
    project = project_access(db, actor, project_id)
    if project.current_version_id != version_id:
        raise HTTPException(409, "Cannot estimate a stale project version")
    version = exact_version(db, project_id, version_id)
    snapshot = Snapshot.model_validate(version.snapshot)
    if not snapshot.furniture:
        raise HTTPException(422, "Add furniture before estimating")
    materials = materials_map(db)
    rules = construction_rules(db)
    catalog = catalog_lookup(db)
    validation = validate(snapshot, rules, materials, catalog)
    if validation["status"] != "valid":
        raise HTTPException(422, validation)
    offers = {}
    for offer in db.scalars(select(SupplierOffer).order_by(SupplierOffer.price_minor)):
        valid = not offer.valid_until or offer.valid_until.replace(tzinfo=now().tzinfo) > now()
        if valid and offer.currency == "RON" and offer.unit == "sheet":
            offers.setdefault(offer.material_id, {
                "offer_id": offer.id, "price_minor": offer.price_minor, "currency": offer.currency,
                "stock_quantity": float(offer.stock_quantity) if offer.stock_quantity is not None else None,
            })
    items = derive_bom(snapshot)
    parts = price_parts(derive_parts(snapshot), catalog)
    if any(item["material_id"] not in offers for item in items):
        raise HTTPException(422, "Supplier prices are missing or expired")
    policy = db.scalar(select(PricingRule).where(PricingRule.active.is_(True))
                       .order_by(PricingRule.version.desc()))
    if not policy:
        raise HTTPException(422, "Pricing rules are not configured")
    try:
        packed = plan_nesting(items, offers, materials)
    except ValueError as exc:
        db.rollback()
        raise HTTPException(422, str(exc)) from exc
    option, bom, job = store_bom_and_nesting(db, version_id, items, offers, packed, rules)
    db.commit()
    return {"project_id": project_id, "version_id": version_id, "bom_id": bom.id,
            "material_option_id": option.id, "nesting_job_id": job.id,
            "pricing_rules": policy.rules,
            "summary": {"panel_count": len(items), "sheet_count": len(packed["sheets"]),
                        "utilization": packed["utilization"], "items": items,
                        "parts": parts, "rounded_corners": rounded_corner_count(snapshot)},
            "nesting": packed}


def plan_nesting(items: list[dict], offers: dict, materials: dict) -> dict:
    """Give the BOM rows their ids and nest them; nothing is stored. Raises ValueError when
    panels do not fit a sheet or the plan needs more sheets than the declared stock."""
    for item in items:
        item["id"] = uid()
    packed = nest(items, materials)
    if sheets_over_stock(packed, {k: (v or {}).get("stock_quantity") for k, v in offers.items()}):
        raise ValueError("Insufficient declared supplier stock for this nesting")
    return packed


def store_bom_and_nesting(db, version_id: str, items: list[dict], offers: dict, packed: dict,
                          rules: dict):
    """Persist one material assignment: its BOM rows and the cutting plan they nest into."""
    option = MaterialOption(id=uid(), version_id=version_id,
                            material_assignments={i["component_ref"]: i["material_id"] for i in items},
                            supplier_price_snapshot=offers)
    db.add(option)
    db.flush()
    bom = BOM(id=uid(), version_id=version_id, material_option_id=option.id, rules_snapshot=rules)
    db.add(bom)
    db.flush()
    for item in items:
        db.add(BOMItem(bom_id=bom.id, **item))
    job = NestingJob(id=uid(), bom_id=bom.id, parameters=packed["parameters"],
                     status="complete", utilization=packed["utilization"],
                     waste_metrics={"waste_ratio": 1-packed["utilization"]})
    db.add(job)
    db.flush()
    sheet_ids = []
    for sheet in packed["sheets"]:
        sheet_id = uid()
        sheet_ids.append(sheet_id)
        db.add(NestingSheet(id=sheet_id, nesting_job_id=job.id, geometry={}, **sheet))
    db.flush()
    for placement in packed["placements"]:
        placement = dict(placement)
        sheet_id = sheet_ids[placement.pop("sheet_index")]
        db.add(NestingPlacement(sheet_id=sheet_id, **placement))
    return option, bom, job


def finish_estimate(db, actor, prepared: dict, assessment: CommercialAssessment):
    project = project_access(db, actor, prepared["project_id"])
    version = exact_version(db, project.id, prepared["version_id"])
    option = db.get(MaterialOption, prepared["material_option_id"])
    if not option or option.version_id != version.id:
        raise HTTPException(409, "Material option does not belong to version")
    assessment_record = PricingAssessment(
        id=uid(), version_id=version.id, material_option_id=option.id,
        nesting_job_id=prepared["nesting_job_id"], result=assessment.model_dump(),
        # Review blocks the quote, so only the agent's measured doubt counts: low confidence or
        # high risk. Its bare requires_review flag (kept in result) flipped at random on the
        # same design and blocked the offer for standard kitchens.
        requires_review=assessment.confidence == "low" or assessment.risk_level == "high",
    )
    db.add(assessment_record)
    db.flush()
    for labor in assessment.labor_estimates:
        db.add(LaborEstimateRecord(assessment_id=assessment_record.id, **labor.model_dump()))
    result = calculate_price(prepared["nesting"], option.supplier_price_snapshot,
                             prepared["summary"]["panel_count"], assessment.model_dump(),
                             prepared["pricing_rules"], version.snapshot["requirements"],
                             prepared["summary"].get("parts", []),
                             prepared["summary"].get("rounded_corners", 0))
    if project.current_version_id != version.id:
        result["status"] = "stale"
    estimate = PriceEstimate(
        id=uid(), version_id=version.id, material_option_id=option.id,
        assessment_id=assessment_record.id, bom_id=prepared["bom_id"],
        nesting_job_id=prepared["nesting_job_id"],
        # Bought parts are frozen with the sheet prices they were quoted with.
        rates_snapshot={**option.supplier_price_snapshot,
                        "parts": prepared["summary"].get("parts", [])},
        pricing_rules_snapshot=prepared["pricing_rules"], **result,
    )
    db.add(estimate)
    db.commit()
    return estimate


def create_quote(db, actor, project_id: str, estimate_id: str, expected_version: str,
                  idempotency_key: str | None = None):
    project = project_access(db, actor, project_id)
    if idempotency_key:
        prior = db.scalar(select(Quote).where(Quote.idempotency_key == idempotency_key))
        if prior:
            if prior.version_id != expected_version or prior.estimate_id != estimate_id:
                raise HTTPException(409, "Quote idempotency key reused with different input")
            exact_version(db, project_id, prior.version_id)
            return prior
    project = db.scalar(select(Project).where(Project.id == project_id).with_for_update()
                        .execution_options(populate_existing=True))
    if project.status == "ordered":
        raise HTTPException(409, "Project already has an order")
    estimate = db.get(PriceEstimate, estimate_id)
    if (not estimate or estimate.version_id != expected_version
            or project.current_version_id != expected_version):
        raise HTTPException(409, "Estimate is not for the current project version")
    version = exact_version(db, project_id, expected_version)
    if estimate.status != "complete":
        raise HTTPException(422, "Final quotes require complete estimates")
    assessment = db.get(PricingAssessment, estimate.assessment_id)
    if assessment.requires_review and assessment.review_status != "approved":
        raise HTTPException(422, "Commercial assessment requires authorized review")
    snapshot = Snapshot.model_validate(version.snapshot)
    if snapshot.room and snapshot.room.measurements_status != "confirmed":
        raise HTTPException(422, "Confirm room measurements before final quotation")
    quote = Quote(id=uid(), version_id=version.id, estimate_id=estimate.id,
                  currency=estimate.currency, subtotal_minor=estimate.subtotal_minor,
                  tax_minor=estimate.tax_minor, total_minor=estimate.total_minor,
                  specifications_snapshot=deepcopy(version.snapshot), valid_until=now()+timedelta(days=14),
                  idempotency_key=idempotency_key)
    db.add(quote)
    db.flush()
    # Shared sheet costs are global; do not invent additive per-cabinet prices.
    db.add(QuoteItem(quote_id=quote.id, description="Mobilier și servicii conform specificațiilor",
                     quantity=1, unit_price_minor=quote.total_minor, total_minor=quote.total_minor))
    db.commit()
    try:
        add_material_variants(db, quote, estimate, version)
    except Exception:  # The offer stands on its own; tiers are an extra the client may skip.
        db.rollback()
        logging.getLogger(__name__).exception("Material variants failed for quote %s", quote.id)
    return quote


# ---------- offer variants: the same design in other body materials ----------

TIER_LABELS = {1: ["Varianta ta"], 2: ["Economic", "Premium"], 3: ["Economic", "Standard", "Premium"]}


def material_kind(material: dict) -> str:
    """board (carcass and fronts), back, countertop or metal; same rule as the client app."""
    return (material.get("properties") or {}).get("kind") or (
        "back" if float(material["thickness_mm"]) <= 4 else "board")


def interchangeable(a: dict, b: dict) -> bool:
    """Same thickness and declared machining class: the geometry stays valid and the labour
    assessment of one applies to the other (the rule the budget alternatives use)."""
    machining = (a.get("properties") or {}).get("machining_class")
    return (abs(float(a["thickness_mm"]) - float(b["thickness_mm"])) < 0.01 and bool(machining)
            and machining == (b.get("properties") or {}).get("machining_class"))


def body_materials(snapshot: dict, materials: dict) -> list[str]:
    return sorted({str(c["material_id"]) for f in snapshot.get("furniture", [])
                   for c in f.get("components", [])
                   if c.get("kind", "board") == "board" and str(c.get("material_id")) in materials
                   and material_kind(materials[str(c["material_id"])]) == "board"})


def swap_materials(snapshot: dict, swaps: dict[str, str]) -> dict:
    """The design with its body boards in other materials; backs, worktops and parts stay."""
    out = deepcopy(snapshot)
    for furniture in out.get("furniture", []):
        params = furniture.get("parameters") or {}
        if str(params.get("material_id")) in swaps:
            params["material_id"] = swaps[str(params["material_id"])]
        for c in furniture.get("components", []):
            if c.get("kind", "board") == "board" and str(c.get("material_id")) in swaps:
                c["material_id"] = swaps[str(c["material_id"])]
    return out


def material_swaps(snapshot: dict, materials: dict, offers: dict) -> list[dict]:
    """Uniform alternatives: every body board in one other catalog board it can replace,
    cheapest sheet first. Materials without a current offer or marked unavailable are skipped."""
    body = body_materials(snapshot, materials)
    options = []
    for material_id, material in materials.items():
        props = material.get("properties") or {}
        if (material_kind(material) != "board" or props.get("available") is False
                or material_id not in offers):
            continue
        swaps = {b: material_id for b in body
                 if b != material_id and interchangeable(materials[b], material)}
        if swaps:
            options.append({"material_id": material_id, "swaps": swaps,
                            "sheet_price_minor": offers[material_id]["price_minor"]})
    return sorted(options, key=lambda o: o["sheet_price_minor"])


def price_swap(db, base: PriceEstimate, version, swaps: dict, materials: dict):
    """Price the design with swapped body materials from the base estimate's frozen supplier
    prices, assessment and rules. Pure: returns (snapshot, items, nesting, price) or None."""
    snapshot = swap_materials(version.snapshot, swaps)
    model = Snapshot.model_validate(snapshot)
    offers = {k: v for k, v in (base.rates_snapshot or {}).items() if k != "parts"}
    items = derive_bom(model)
    if any(item["material_id"] not in offers for item in items):
        return None
    try:
        packed = plan_nesting(items, offers, materials)
    except ValueError:
        return None
    assessment = db.get(PricingAssessment, base.assessment_id).result
    price = calculate_price(packed, offers, len(items), assessment, base.pricing_rules_snapshot,
                            snapshot["requirements"], (base.rates_snapshot or {}).get("parts", []),
                            rounded_corner_count(model))
    return (snapshot, items, packed, price) if price["status"] == "complete" else None


def add_material_variants(db, quote: Quote, estimate: PriceEstimate, version) -> list[Quote]:
    """Up to two more quotes for the same version, each the design in other body materials and
    each with its own BOM, cutting plan and price. Together with the design they are labelled
    Economic / Standard / Premium by total; the client accepts exactly one of them."""
    materials = materials_map(db)
    if Snapshot.model_validate(version.snapshot).requirements.mandatory_requirements:
        options = []  # Stated requirements may name the material: offer the design only.
    else:
        options = material_swaps(version.snapshot, materials,
                                 {k: v for k, v in (estimate.rates_snapshot or {}).items()
                                  if k != "parts"})
    if len(options) > 2:
        options = [options[0], options[-1]]  # The cheapest and the dearest alternative.
    rules = db.get(BOM, estimate.bom_id).rules_snapshot
    group = [{"quote": quote, "swaps": {}, "total": quote.total_minor}]
    for option in options:
        priced = price_swap(db, estimate, version, option["swaps"], materials)
        if not priced:
            continue
        snapshot, items, packed, price = priced
        offers = {k: v for k, v in estimate.rates_snapshot.items() if k != "parts"}
        material_option, bom, job = store_bom_and_nesting(db, version.id, items, offers,
                                                          packed, rules)
        variant_estimate = PriceEstimate(
            id=uid(), version_id=version.id, material_option_id=material_option.id,
            assessment_id=estimate.assessment_id, bom_id=bom.id, nesting_job_id=job.id,
            rates_snapshot=deepcopy(estimate.rates_snapshot),
            pricing_rules_snapshot=deepcopy(estimate.pricing_rules_snapshot),
            variant_of=estimate.id, **price)
        db.add(variant_estimate)
        db.flush()
        variant = Quote(id=uid(), version_id=version.id, estimate_id=variant_estimate.id,
                        currency=variant_estimate.currency,
                        subtotal_minor=variant_estimate.subtotal_minor,
                        tax_minor=variant_estimate.tax_minor,
                        total_minor=variant_estimate.total_minor,
                        specifications_snapshot=snapshot, valid_until=quote.valid_until)
        db.add(variant)
        db.flush()
        db.add(QuoteItem(quote_id=variant.id, description="Mobilier și servicii conform specificațiilor",
                         quantity=1, unit_price_minor=variant.total_minor,
                         total_minor=variant.total_minor))
        group.append({"quote": variant, "swaps": option["swaps"], "total": variant.total_minor})
    group.sort(key=lambda g: g["total"])
    labels = TIER_LABELS[len(group)]
    for rank, (entry, label) in enumerate(zip(group, labels)):
        q = entry["quote"]
        q.variant = {"group_id": quote.id, "rank": rank, "label": label,
                     "design": q.id == quote.id, "swaps": entry["swaps"],
                     "body_material_ids": body_materials(q.specifications_snapshot, materials)}
    db.commit()
    return [g["quote"] for g in group]


def quote_group(db, quote: Quote) -> list[Quote]:
    """The offer variants a quote belongs to, cheapest first (just the quote if it has none)."""
    group_id = (quote.variant or {}).get("group_id")
    if not group_id:
        return [quote]
    siblings = db.scalars(select(Quote).where(Quote.version_id == quote.version_id)).all()
    group = [q for q in siblings if (q.variant or {}).get("group_id") == group_id]
    return sorted(group, key=lambda q: q.variant.get("rank", 0))


def accept_quote(db, actor, quote_id: str, key: str, client: dict | None = None) -> Order:
    quote = db.get(Quote, quote_id)
    if not quote:
        raise HTTPException(404, "Quote not found")
    from app.database.models import ProjectVersion
    version = db.get(ProjectVersion, quote.version_id)
    project = project_access(db, actor, version.project_id)
    if project.user_id != actor.id:
        raise HTTPException(403, "Only the project owner may accept this quote")
    # Lock project before quote, matching design commit's lock order and preventing
    # acceptance racing with a newer version or a simultaneous quote acceptance.
    project = db.scalar(select(Project).where(Project.id == project.id).with_for_update()
                        .execution_options(populate_existing=True))
    quote = db.scalar(select(Quote).where(Quote.id == quote_id).with_for_update()
                      .execution_options(populate_existing=True))
    existing = db.scalar(select(Order).where(Order.quote_id == quote.id))
    if existing:
        return existing
    # One order per project: another accepted quote of the same project blocks this one.
    other = db.scalar(select(Order.id).join(Quote, Quote.id == Order.quote_id)
                      .join(ProjectVersion, ProjectVersion.id == Quote.version_id)
                      .where(ProjectVersion.project_id == project.id,
                             Order.status != "rejected").limit(1))
    if other or project.status == "ordered":
        raise HTTPException(409, "Project already has an order")
    if (quote.status != "sent" or quote.valid_until.replace(tzinfo=now().tzinfo) <= now()
            or project.current_version_id != quote.version_id):
        raise HTTPException(409, "Quote expired, superseded or not current")
    estimate = db.get(PriceEstimate, quote.estimate_id)
    if estimate.status != "complete":
        raise HTTPException(409, "Quote estimate is no longer complete")
    order = Order(id=uid(), quote_id=quote.id, accepted_by=actor.id,
                  total_minor=quote.total_minor, currency=quote.currency, idempotency_key=key,
                  delivery_address=client or {},
                  deposit_required_minor=(money(Decimal(quote.total_minor) * Decimal(str(
                      estimate.pricing_rules_snapshot.get("deposit_ratio", "1"))))
                      if estimate.pricing_rules_snapshot.get("payment_required") else 0))
    db.add(order)
    quote.status = "accepted"
    # Choosing one variant declines the others of the same offer.
    for sibling in quote_group(db, quote):
        if sibling.id != quote.id and sibling.status == "sent":
            sibling.status = "superseded"
    project.status = "ordered"
    db.commit()
    return order
