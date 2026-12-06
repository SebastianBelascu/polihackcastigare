"""Back office routes for the firm's staff: overview, stock and supplier orders, the firm's
confirmation of client-accepted orders, all offers and the project archive (folders)."""

from datetime import date
from typing import Literal
from urllib.parse import quote as urlquote
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import Field
from sqlalchemy.orm import Session

from app.core.security import Actor, current_actor
from app.database.models import PurchaseOrder, Supplier
from app.database.session import session_dependency
from app.domain.schemas import Contract
from app.services import backoffice
from app.services.archive_docs import purchase_order_pdf

router = APIRouter()
DB, AUTH = Depends(session_dependency), Depends(current_actor)


def attachment(name: str, content: bytes, mime: str) -> Response:
    """Content-Disposition with an ASCII fallback and the UTF-8 name (ș, ț) for browsers."""
    ascii_name = name.encode("ascii", "ignore").decode() or "document"
    return Response(content, media_type=mime, headers={
        "Content-Disposition": f"attachment; filename=\"{ascii_name}\"; "
                               f"filename*=UTF-8''{urlquote(name)}",
        "Access-Control-Expose-Headers": "Content-Disposition"})


@router.get("/admin/overview")
def admin_overview(days: int = Query(30, ge=7, le=365), actor: Actor = AUTH, db: Session = DB):
    return backoffice.overview(db, actor, days)


# ---------------------------------------------------------------------------- stock

@router.get("/admin/stock")
def admin_stock(actor: Actor = AUTH, db: Session = DB):
    return backoffice.stock_overview(db, actor)


class StockInput(Contract):
    quantity: float | None = Field(default=None, ge=0, le=100000)
    min_stock: float | None = Field(default=None, ge=0, le=10000)


@router.patch("/admin/stock/{material_id}")
def admin_set_stock(material_id: UUID, body: StockInput, actor: Actor = AUTH, db: Session = DB):
    return backoffice.set_stock(db, actor, str(material_id), body.quantity, body.min_stock)


class PurchaseLine(Contract):
    material_id: UUID
    sheets: float = Field(gt=0, le=10000)


class PurchaseInput(Contract):
    # Omitted: propose from every material whose stock does not cover open orders.
    lines: list[PurchaseLine] | None = Field(default=None, max_length=100)


@router.post("/admin/purchase-orders")
def admin_propose_purchase(body: PurchaseInput, actor: Actor = AUTH, db: Session = DB):
    lines = [line.model_dump(mode="json") for line in body.lines] if body.lines is not None else None
    return backoffice.propose_purchase_orders(db, actor, lines)


class PurchaseAction(Contract):
    note: str = Field(default="", max_length=2000)


@router.post("/admin/purchase-orders/{po_id}/{action}")
def admin_purchase_action(po_id: UUID, action: Literal["send", "receive", "cancel"],
                          body: PurchaseAction, actor: Actor = AUTH, db: Session = DB):
    return backoffice.purchase_order_action(db, actor, str(po_id), action, body.note)


@router.get("/admin/purchase-orders/{po_id}/pdf")
def admin_purchase_pdf(po_id: UUID, actor: Actor = AUTH, db: Session = DB):
    backoffice.require_staff(actor)
    po = db.get(PurchaseOrder, str(po_id))
    if not po:
        raise HTTPException(404, "Purchase order not found")
    supplier = db.get(Supplier, po.supplier_id)
    data = backoffice._po_dict(po, {supplier.id: supplier} if supplier else {})
    return attachment(f"Comanda aprovizionare {data['number']}.pdf",
                      purchase_order_pdf(data, supplier), "application/pdf")


# ---------------------------------------------------------------------------- offers and confirmation

@router.get("/admin/offers")
def admin_offers(actor: Actor = AUTH, db: Session = DB):
    return backoffice.list_offers(db, actor)


class CompanyReview(Contract):
    decision: Literal["accepted", "rejected"]
    note: str = Field(default="", max_length=2000)
    delivery_date: date | None = None


@router.post("/orders/{order_id}/company-review")
def company_review(order_id: UUID, body: CompanyReview, actor: Actor = AUTH, db: Session = DB):
    order = backoffice.review_order(db, actor, str(order_id), body.decision, body.note,
                                    body.delivery_date)
    return {"id": order.id, "status": order.status, "company_review": order.company_review,
            "stage": backoffice.order_stage(order)}


# ---------------------------------------------------------------------------- archive

@router.get("/admin/archive")
def admin_archive(actor: Actor = AUTH, db: Session = DB):
    return backoffice.archive_list(db, actor)


@router.get("/admin/archive/{project_id}")
def admin_folder(project_id: UUID, actor: Actor = AUTH, db: Session = DB):
    return backoffice.folder(db, actor, str(project_id))


@router.get("/admin/archive/{project_id}/generated/{kind}")
def admin_generated(project_id: UUID, kind: str, actor: Actor = AUTH, db: Session = DB):
    name, content = backoffice.render_generated(db, actor, str(project_id), kind)
    return attachment(name, content, "application/pdf")


@router.get("/admin/archive/{project_id}/zip")
async def admin_folder_zip(project_id: UUID, actor: Actor = AUTH, db: Session = DB):
    name, content = await backoffice.folder_zip(db, actor, str(project_id))
    return attachment(name, content, "application/zip")
