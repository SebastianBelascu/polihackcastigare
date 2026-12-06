"""Version-bound BOM, nesting, assessment and quotation services with frozen rate inputs."""

from collections import Counter
from copy import deepcopy
from datetime import timedelta
from decimal import Decimal

from fastapi import HTTPException
from sqlalchemy import select

from app.core.security import project_access
from app.database.models import (
    BOM,
    BOMItem,
    LaborEstimateRecord,
    MaterialOption,
    NestingJob,
    NestingPlacement,
    NestingSheet,
    Order,
    PriceEstimate,
    PricingAssessment,
    PricingRule,
    Project,
    ProjectVersion,
    Quote,
    QuoteItem,
    SupplierOffer,
)
from app.database.session import now, uid
from app.domain.engines import calculate_price, derive_bom, money, nest, validate
from app.domain.schemas import CommercialAssessment, Snapshot
from app.services.projects import construction_rules, exact_version, materials_map


def current_sheet_offers(db, currency: str):
    timestamp = now()
    query = select(SupplierOffer).where(SupplierOffer.currency == currency,
                                       SupplierOffer.unit == "sheet").order_by(SupplierOffer.price_minor)
    for offer in db.scalars(query):
        expires = offer.valid_until
        if expires is None or (expires if expires.tzinfo else expires.replace(tzinfo=timestamp.tzinfo)) > timestamp:
            yield offer


def select_sheet_rates(db, sheet_counts: Counter, currency: str) -> dict:
    rates, known_materials = {}, set()
    for offer in current_sheet_offers(db, currency):
        material_id = offer.material_id
        if material_id not in sheet_counts or material_id in rates:
            continue
        known_materials.add(material_id)
        if offer.stock_quantity is not None and offer.stock_quantity < sheet_counts[material_id]:
            continue
        rates[material_id] = {
            "offer_id": offer.id, "price_minor": offer.price_minor, "currency": offer.currency,
            "stock_quantity": float(offer.stock_quantity) if offer.stock_quantity is not None else None,
            "supplier_id": offer.supplier_id, "article_code": offer.article_code,
        }
    if sheet_counts.keys() - known_materials:
        raise HTTPException(422, "Supplier prices are missing or expired")
    if sheet_counts.keys() - rates.keys():
        raise HTTPException(422, "Insufficient declared supplier stock for this nesting")
    return rates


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
    validation = validate(snapshot, rules, materials)
    if validation["status"] != "valid":
        raise HTTPException(422, validation)
    items = derive_bom(snapshot)
    for item in items:
        item["id"] = uid()
    try:
        packed = nest(items, materials)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    offers = select_sheet_rates(db, Counter(sheet["material_id"] for sheet in packed["sheets"]), "RON")
    policy = db.scalar(select(PricingRule).where(PricingRule.active.is_(True))
                       .order_by(PricingRule.version.desc()))
    if not policy:
        raise HTTPException(422, "Pricing rules are not configured")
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
    db.commit()
    return {"project_id": project_id, "version_id": version_id, "bom_id": bom.id,
            "material_option_id": option.id, "nesting_job_id": job.id,
            "pricing_rules": policy.rules,
            "summary": {"panel_count": len(items), "sheet_count": len(sheet_ids),
                        "utilization": packed["utilization"], "items": items},
            "nesting": packed}


def finish_estimate(db, actor, prepared: dict, assessment: CommercialAssessment):
    project = project_access(db, actor, prepared["project_id"])
    version = exact_version(db, project.id, prepared["version_id"])
    option = db.get(MaterialOption, prepared["material_option_id"])
    if not option or option.version_id != version.id:
        raise HTTPException(409, "Material option does not belong to version")
    assessment_record = PricingAssessment(
        id=uid(), version_id=version.id, material_option_id=option.id,
        nesting_job_id=prepared["nesting_job_id"], result=assessment.model_dump(),
        requires_review=assessment.requires_review or assessment.confidence == "low"
        or assessment.risk_level == "high",
    )
    db.add(assessment_record)
    db.flush()
    for labor in assessment.labor_estimates:
        db.add(LaborEstimateRecord(assessment_id=assessment_record.id, **labor.model_dump()))
    result = calculate_price(prepared["nesting"], option.supplier_price_snapshot,
                             prepared["summary"]["panel_count"], assessment.model_dump(),
                             prepared["pricing_rules"], version.snapshot["requirements"])
    if project.current_version_id != version.id:
        result["status"] = "stale"
    estimate = PriceEstimate(
        id=uid(), version_id=version.id, material_option_id=option.id,
        assessment_id=assessment_record.id, bom_id=prepared["bom_id"],
        nesting_job_id=prepared["nesting_job_id"], rates_snapshot=option.supplier_price_snapshot,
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
    return quote


def order_details(db, actor, order_id: str) -> dict:
    order = db.get(Order, order_id)
    if not order:
        raise HTTPException(404, "Order not found")
    quote = db.get(Quote, order.quote_id)
    version = db.get(ProjectVersion, quote.version_id)
    project_access(db, actor, version.project_id)
    return {"order": order, "quote": quote, "version": version}


def accept_quote(db, actor, quote_id: str, key: str, client: dict | None = None) -> Order:
    quote = db.get(Quote, quote_id)
    if not quote:
        raise HTTPException(404, "Quote not found")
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
                      .where(ProjectVersion.project_id == project.id).limit(1))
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
    project.status = "ordered"
    db.commit()
    return order
