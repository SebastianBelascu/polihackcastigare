"""Authorized production release and real operational records; no simulated machine execution."""

from decimal import Decimal
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.database.session import now, session_dependency, uid
from app.services.documents import open_blockers, order_context
from app.database.models import (
    ActualProductionCost, DocumentationPackage, Payment, ProductionJob, ProductionOperation,
    TechnicalReview, Asset, Invoice,
)
from app.domain.schemas import Contract
from app.core.security import Actor, current_actor, project_access

router = APIRouter()
DB, AUTH = Depends(session_dependency), Depends(current_actor)


class ReleaseInput(Contract):
    authorized: Literal[True]


@router.post("/documentation/{package_id}/release")
def release_production(package_id: UUID, body: ReleaseInput, actor: Actor = AUTH, db: Session = DB):
    package = db.scalar(select(DocumentationPackage).where(
        DocumentationPackage.id == str(package_id)).with_for_update())
    if not package:
        raise HTTPException(404, "Package not found")
    ctx = order_context(db, actor, package.order_id)
    project_access(db, actor, ctx["version"].project_id, {"technical"})
    prior = db.scalar(select(ProductionJob).where(ProductionJob.package_id == package.id))
    if prior:
        return {"production_job_id": prior.id, "status": prior.status}
    review = db.scalar(select(TechnicalReview).where(TechnicalReview.package_id == package.id)
                       .order_by(TechnicalReview.created_at.desc()))
    if (package.status != "approved" or open_blockers(package.manifest)
            or not review or review.decision != "approved"):
        raise HTTPException(422, "Exact package must have a valid technical approval without blockers")
    paid = db.scalar(select(func.coalesce(func.sum(Payment.amount_minor), 0)).where(
        Payment.order_id == package.order_id, Payment.status == "confirmed",
        Payment.currency == ctx["order"].currency))
    if paid < ctx["order"].deposit_required_minor:
        raise HTTPException(422, "Required payment has not been verified")
    if (ctx["order"].company_review or {}).get("decision") != "accepted":
        raise HTTPException(422, "The firm has not confirmed this order yet")
    job = ProductionJob(id=uid(), order_id=package.order_id, package_id=package.id,
                        input_snapshot={"version_id": ctx["version"].id,
                                        "snapshot": ctx["version"].snapshot,
                                        "manifest": package.manifest},
                        authorized_by=actor.id, authorized_at=now())
    db.add(job)
    # Production takes the order's sheets out of the warehouse (same as the material issue slip).
    from app.services.backoffice import consume_stock
    job.input_snapshot = {**job.input_snapshot, "stock_issued": consume_stock(db, ctx["order"])}
    ctx["order"].status = "production_authorized"
    db.commit()
    return {"production_job_id": job.id, "status": job.status, "machine_started": False}


class OperationInput(Contract):
    type: str = Field(min_length=1, max_length=100)
    status: Literal["planned", "running", "completed", "blocked"]
    quantity: Decimal = Field(gt=0)
    unit: str = Field(min_length=1, max_length=30)
    estimated_person_hours: Decimal | None = Field(default=None, ge=0)
    actual_person_hours: Decimal | None = Field(default=None, ge=0)
    findings: dict = {}


@router.post("/production/{job_id}/operations")
def record_operation(job_id: UUID, body: OperationInput, actor: Actor = AUTH, db: Session = DB):
    job = db.get(ProductionJob, str(job_id))
    if not job:
        raise HTTPException(404, "Production job not found")
    ctx = order_context(db, actor, job.order_id)
    project_access(db, actor, ctx["version"].project_id, {"technical"})
    operation = ProductionOperation(id=uid(), job_id=job.id, **body.model_dump())
    db.add(operation)
    db.commit()
    return {"operation_id": operation.id, "status": operation.status}


class ActualCostInput(Contract):
    operation_id: UUID | None = None
    category: str = Field(min_length=1, max_length=100)
    amount_minor: int = Field(ge=0)
    currency: Literal["RON"] = "RON"
    details: dict = {}


@router.post("/production/{job_id}/costs")
def record_actual_cost(job_id: UUID, body: ActualCostInput, actor: Actor = AUTH, db: Session = DB):
    job = db.get(ProductionJob, str(job_id))
    if not job:
        raise HTTPException(404, "Production job not found")
    ctx = order_context(db, actor, job.order_id)
    project_access(db, actor, ctx["version"].project_id, {"commercial", "technical"})
    if body.operation_id:
        operation = db.get(ProductionOperation, str(body.operation_id))
        if not operation or operation.job_id != job.id:
            raise HTTPException(409, "Operation belongs to a different production job")
    values = body.model_dump(exclude={"operation_id"})
    cost = ActualProductionCost(id=uid(), job_id=job.id,
                               operation_id=str(body.operation_id) if body.operation_id else None, **values)
    db.add(cost)
    db.commit()
    return {"cost_id": cost.id}


class AccountingPayment(Contract):
    verified: Literal[True]
    bank_reference: str = Field(min_length=4, max_length=200)
    amount_minor: int = Field(gt=0)
    evidence_asset_id: UUID


@router.post("/orders/{order_id}/accounting/payments")
def record_verified_payment(order_id: UUID, body: AccountingPayment,
                             actor: Actor = AUTH, db: Session = DB):
    """Record staff-verified bank evidence; this endpoint never initiates a payment."""
    ctx = order_context(db, actor, str(order_id))
    project_access(db, actor, ctx["version"].project_id, {"commercial"})
    asset = db.get(Asset, str(body.evidence_asset_id))
    if not asset or asset.project_id != ctx["version"].project_id:
        raise HTTPException(404, "Payment evidence must belong to this project")
    previous = db.scalar(select(Payment).where(Payment.provider_reference == body.bank_reference))
    if previous:
        if previous.order_id != str(order_id) or previous.amount_minor != body.amount_minor:
            raise HTTPException(409, "Bank reference was already recorded with different data")
        return {"payment_id": previous.id, "status": previous.status}
    payment = Payment(id=uid(), order_id=str(order_id), provider_reference=body.bank_reference,
                      amount_minor=body.amount_minor, currency=ctx["order"].currency,
                      status="confirmed", confirmed_at=now(), verification_evidence={
                          "source": "staff_verified_bank_document", "asset_id": asset.id,
                          "verified_by": actor.id})
    db.add(payment)
    db.commit()
    return {"payment_id": payment.id, "status": payment.status, "payment_initiated": False}


class AccountingInvoice(Contract):
    external_invoice_id: str = Field(min_length=1, max_length=200)
    type: Literal["deposit", "final"]
    amount_minor: int = Field(gt=0)
    pdf_asset_id: UUID


@router.post("/orders/{order_id}/accounting/invoices")
def record_invoice(order_id: UUID, body: AccountingInvoice, actor: Actor = AUTH, db: Session = DB):
    """Attach an externally issued invoice; no fictitious fiscal document is generated."""
    ctx = order_context(db, actor, str(order_id))
    project_access(db, actor, ctx["version"].project_id, {"commercial"})
    asset = db.get(Asset, str(body.pdf_asset_id))
    if not asset or asset.project_id != ctx["version"].project_id or asset.mime_type != "application/pdf":
        raise HTTPException(422, "Invoice must reference an authorized project PDF")
    previous = db.scalar(select(Invoice).where(Invoice.external_invoice_id == body.external_invoice_id))
    if previous:
        if previous.order_id != str(order_id):
            raise HTTPException(409, "Invoice identifier belongs to another order")
        return {"invoice_id": previous.id}
    invoice = Invoice(id=uid(), order_id=str(order_id), external_invoice_id=body.external_invoice_id,
                      type=body.type, amount_minor=body.amount_minor,
                      currency=ctx["order"].currency, pdf_asset_id=asset.id)
    db.add(invoice)
    db.commit()
    return {"invoice_id": invoice.id, "externally_issued": True}
