"""Workshop operations, costs and verified accounting records."""

from decimal import Decimal
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.common import AUTH, DB
from app.core.security import Actor, project_access
from app.database.models import (
    ActualProductionCost,
    Asset,
    Invoice,
    Payment,
    ProductionJob,
    ProductionOperation,
)
from app.database.session import now, uid
from app.domain.schemas import Contract
from app.services.commercial import order_details

router = APIRouter()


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
    ctx = order_details(db, actor, job.order_id)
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
    ctx = order_details(db, actor, job.order_id)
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
    ctx = order_details(db, actor, str(order_id))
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
    ctx = order_details(db, actor, str(order_id))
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
