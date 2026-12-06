"""Estimates, customer quotations, orders and accounting exports."""

import logging
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.api.common import AUTH, DB, record_dict
from app.core.security import Actor, project_access
from app.database.models import (
    Asset,
    DocumentationPackage,
    Order,
    Payment,
    PriceEstimate,
    PricingAssessment,
    Project,
    ProjectMember,
    ProjectVersion,
    Quote,
    Role,
    User,
)
from app.domain.schemas import (
    ClientDetails,
    Contract,
    Mutation,
    ReviewInput,
)
from app.services.commercial import accept_quote, create_quote, order_details
from app.services.commercial_docs import furniture_lines, offer_pdf, order_pdf, orders_csv
from app.services.documents import store_asset
from app.services.projects import (
    materials_map,
)

router = APIRouter()


class QuoteInput(Mutation):
    estimate_id: UUID


@router.post("/projects/{project_id}/quotes")
async def issue_quote(project_id: UUID, body: QuoteInput, actor: Actor = AUTH, db: Session = DB):
    quote = create_quote(db, actor, str(project_id), str(body.estimate_id),
                          str(body.expected_version_id), body.idempotency_key)
    if quote.pdf_asset_id:
        return record_dict(quote, {"idempotency_key"})
    user = db.get(User, actor.id)
    content = offer_pdf(quote, db.get(ProjectVersion, quote.version_id),
                        db.get(PriceEstimate, quote.estimate_id), materials_map(db),
                        {"name": user.name if user else "", "email": user.email if user else ""})
    asset = await store_asset(db, str(project_id), quote.version_id, "quote", "application/pdf", content)
    quote.pdf_asset_id = asset.id
    db.commit()
    return record_dict(quote, {"idempotency_key"})


class Acceptance(Contract):
    idempotency_key: str = Field(min_length=8, max_length=200)
    accepted: Literal[True]
    client: ClientDetails | None = None


def confirmation_key(project_id: str, order_id: str) -> str:
    return f"{project_id}/orders/{order_id}/confirmation"


@router.post("/quotes/{quote_id}/accept")
async def accept(quote_id: UUID, body: Acceptance, actor: Actor = AUTH, db: Session = DB):
    order = accept_quote(db, actor, str(quote_id), body.idempotency_key,
                         body.client.model_dump() if body.client else None)
    result = record_dict(order)
    # The order confirmation is the contract's durable record (OUG 34/2014 art. 12). The order
    # itself is already committed: a storage outage must not undo the client's acceptance.
    try:
        quote = db.get(Quote, order.quote_id)
        version = db.get(ProjectVersion, quote.version_id)
        user = db.get(User, order.accepted_by)
        content = order_pdf(order, quote, version, db.get(PriceEstimate, quote.estimate_id),
                            materials_map(db), order.delivery_address or {}, user.email if user else "")
        asset = await store_asset(db, version.project_id, version.id, "order_confirmation",
                                  "application/pdf", content,
                                  confirmation_key(version.project_id, order.id))
        db.commit()
        result["confirmation_asset_id"] = asset.id
    except Exception:
        db.rollback()
        logging.getLogger(__name__).exception("Order confirmation PDF failed for %s", order.id)
        result["confirmation_asset_id"] = None
    return result


@router.get("/projects/{project_id}/quotes")
def list_quotes(project_id: UUID, actor: Actor = AUTH, db: Session = DB):
    project_access(db, actor, str(project_id))
    return [record_dict(q, {"idempotency_key"}) for q in db.scalars(select(Quote).where(Quote.version_id.in_(
        select(ProjectVersion.id).where(ProjectVersion.project_id == str(project_id))))
        .order_by(Quote.created_at.desc()))]


@router.get("/orders/{order_id}")
def get_order(order_id: UUID, actor: Actor = AUTH, db: Session = DB):
    ctx = order_details(db, actor, str(order_id))
    order = ctx["order"]
    confirmation = db.scalar(select(Asset.id).where(
        Asset.storage_key == confirmation_key(ctx["version"].project_id, order.id)))
    return {**record_dict(order, {"delivery_address"}), "version_id": ctx["version"].id,
            "client": order.delivery_address or None, "confirmation_asset_id": confirmation}


def visible_orders(db: Session, actor: Actor, staff_only: bool = False):
    """(order, quote, version, project) rows the actor may see: every order for admins, orders of
    projects where they are commercial/technical staff, and (unless staff_only) their own."""
    query = (select(Order, Quote, ProjectVersion, Project).join(Quote, Quote.id == Order.quote_id)
             .join(ProjectVersion, ProjectVersion.id == Quote.version_id)
             .join(Project, Project.id == ProjectVersion.project_id)
             .order_by(Order.accepted_at.desc()))
    if "admin" not in actor.roles:
        staff = (select(ProjectMember.project_id).join(Role, Role.id == ProjectMember.role_id)
                 .where(ProjectMember.user_id == actor.id,
                        Role.name.in_(["commercial", "technical"])))
        allowed = Project.id.in_(staff)
        query = query.where(allowed if staff_only else or_(allowed, Project.user_id == actor.id))
    return db.execute(query).all()


def paid_minor(db: Session, order_id: str) -> int:
    return sum(p.amount_minor for p in db.scalars(select(Payment).where(
        Payment.order_id == order_id, Payment.status == "confirmed")))


@router.get("/orders")
def list_orders(actor: Actor = AUTH, db: Session = DB):
    """Orders list for the workshop (and a client's own orders)."""
    out = []
    for order, quote, version, project in visible_orders(db, actor):
        package = db.scalar(select(DocumentationPackage).where(
            DocumentationPackage.order_id == order.id).order_by(DocumentationPackage.created_at.desc()))
        out.append({**record_dict(order, {"delivery_address", "idempotency_key"}),
                    "version_id": version.id, "project_id": project.id, "project_name": project.name,
                    "client": order.delivery_address or None, "paid_minor": paid_minor(db, order.id),
                    "package_id": package.id if package else None,
                    "package_status": package.status if package else None,
                    "confirmation_asset_id": db.scalar(select(Asset.id).where(
                        Asset.storage_key == confirmation_key(project.id, order.id)))})
    return out


@router.get("/accounting/orders.csv")
def export_orders(actor: Actor = AUTH, db: Session = DB):
    """Orders export for the accountant: client identity (CUI for companies), VAT split and
    deposit status. Admins see every order; commercial and technical staff see their projects."""
    rows = visible_orders(db, actor, staff_only=True)
    if not rows and "admin" not in actor.roles and not actor.roles & {"commercial", "technical"}:
        raise HTTPException(403, "This export requires a commercial, technical or admin role")
    materials = materials_map(db)
    entries = []
    for order, quote, version, _ in sorted(rows, key=lambda row: row[0].accepted_at):
        paid = paid_minor(db, order.id)
        entries.append({"order": order, "quote": quote, "client": order.delivery_address,
                        "estimate": db.get(PriceEstimate, quote.estimate_id),
                        "products": [f"{line['name']} {line['size']}" for line in
                                     furniture_lines(version.snapshot, materials)],
                        "paid_minor": paid, "status": order.status})
    return Response(orders_csv(entries), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="comenzi.csv"'})


@router.post("/assessments/{assessment_id}/review")
def commercial_review(assessment_id: UUID, body: ReviewInput, actor: Actor = AUTH, db: Session = DB):
    record = db.get(PricingAssessment, str(assessment_id))
    if not record:
        raise HTTPException(404, "Assessment not found")
    version = db.get(ProjectVersion, record.version_id)
    project_access(db, actor, version.project_id, {"commercial"})
    record.review_status = body.decision
    db.commit()
    return {"assessment_id": record.id, "review_status": record.review_status}


@router.get("/projects/{project_id}/estimates")
def estimates(project_id: UUID, actor: Actor = AUTH, db: Session = DB):
    project = project_access(db, actor, str(project_id))
    records = db.scalars(select(PriceEstimate).where(PriceEstimate.version_id.in_(
        select(ProjectVersion.id).where(ProjectVersion.project_id == project.id)))
        .order_by(PriceEstimate.created_at.desc())).all()
    return [{"id": e.id, "version_id": e.version_id, "status": e.status,
             "total_minor": e.total_minor, "subtotal_minor": e.subtotal_minor,
             "tax_minor": e.tax_minor, "currency": e.currency} for e in records]
