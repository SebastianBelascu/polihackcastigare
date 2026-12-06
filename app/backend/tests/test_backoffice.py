"""Back office: figures, stock against open orders, purchase orders, the firm's confirmation and
the project archive with its generated documents."""

import zipfile
from io import BytesIO

import pytest
from fastapi import HTTPException
from sqlalchemy import select

from app.cli.seed import catalog_id
from app.core.security import Actor
from app.database.models import Inventory, NestingSheet, Order, PriceEstimate, Project, User
from app.database.session import uid
from app.services import backoffice
from app.services.commercial import accept_quote, create_quote, finish_estimate, prepare_estimate
from tests.test_domain import assessment, designed_project


@pytest.fixture
def admin(db):
    from app.database.models import Role, UserRole
    user = User(id=uid(), email="admin@atelier.ro", name="Admin")
    db.add(user)
    db.flush()
    role = db.scalar(select(Role).where(Role.name == "admin"))
    db.add(UserRole(user_id=user.id, role_id=role.id))
    db.commit()
    return Actor(user.id, frozenset({"admin"}))


def ordered(db, actor, client=None):
    project, version = designed_project(db, actor)
    estimate = finish_estimate(db, actor, prepare_estimate(db, actor, project.id, version.id),
                               assessment())
    quote = create_quote(db, actor, project.id, estimate.id, version.id, uid())
    order = accept_quote(db, actor, quote.id, uid(), client or {
        "type": "person", "name": "Ana Pop", "phone": "0722000000", "city": "Cluj-Napoca",
        "street": "Str. Lungă 1"})
    return project, quote, order


def test_staff_only(db, actor):
    with pytest.raises(HTTPException) as exc:
        backoffice.overview(db, actor)
    assert exc.value.status_code == 403


def test_overview_counts_offers_and_orders(db, actor, admin):
    ordered(db, actor)
    project, version = designed_project(db, actor)
    estimate = finish_estimate(db, actor, prepare_estimate(db, actor, project.id, version.id),
                               assessment())
    create_quote(db, actor, project.id, estimate.id, version.id, uid())
    data = backoffice.overview(db, admin, 30)
    assert data["periods"]["week"]["offers"] == 2
    assert data["periods"]["week"]["orders"] == 1
    assert data["periods"]["week"]["conversion_pct"] == 50
    assert data["to_confirm"] == 1 and data["awaiting_client"] == 1
    assert sum(p["offers"] for p in data["series"]["points"]) == 2
    assert data["furniture"][0]["count"] == 2


def test_stock_reserves_for_open_orders_and_purchase_order_restocks(db, actor, admin):
    _, quote, order = ordered(db, actor)
    estimate = db.get(PriceEstimate, quote.estimate_id)
    needed = len(db.scalars(select(NestingSheet).where(
        NestingSheet.nesting_job_id == estimate.nesting_job_id,
        NestingSheet.material_id == catalog_id("pal_white"))).all())
    assert needed > 0
    backoffice.set_stock(db, admin, catalog_id("pal_white"), 1, 2)
    row = next(r for r in backoffice.stock_overview(db, admin)["materials"]
               if r["material_id"] == catalog_id("pal_white"))
    assert row["reserved"] == needed and row["on_hand"] == 1
    assert row["to_order"] == needed + 2 - 1 and row["status"] in {"short", "low"}
    assert row["orders"][0]["order_id"] == order.id

    drafts = backoffice.propose_purchase_orders(db, admin, None)
    po = drafts[0]
    line = next(x for x in po["lines"] if x["material_id"] == catalog_id("pal_white"))
    assert line["sheets"] == needed + 1 and po["status"] == "draft"
    # Proposing again rewrites the supplier's draft instead of adding another.
    assert backoffice.propose_purchase_orders(db, admin, None)[0]["id"] == po["id"]
    with pytest.raises(HTTPException):
        backoffice.purchase_order_action(db, admin, po["id"], "receive")
    backoffice.purchase_order_action(db, admin, po["id"], "send")
    row = next(r for r in backoffice.stock_overview(db, admin)["materials"]
               if r["material_id"] == catalog_id("pal_white"))
    assert row["on_order"] == needed + 1 and row["to_order"] == 0
    backoffice.purchase_order_action(db, admin, po["id"], "receive")
    total = sum(float(i.quantity) for i in db.scalars(select(Inventory).where(
        Inventory.material_id == catalog_id("pal_white"))))
    assert total == 1 + needed + 1

    issued = backoffice.consume_stock(db, order)
    assert issued[catalog_id("pal_white")] == needed


def test_firm_confirms_or_declines_and_a_declined_project_can_order_again(db, actor, admin):
    project, quote, order = ordered(db, actor)
    # The client cannot confirm their own order for the firm.
    with pytest.raises(HTTPException) as exc:
        backoffice.review_order(db, actor, order.id, "accepted", "", None)
    assert exc.value.status_code == 403
    with pytest.raises(HTTPException) as exc:
        backoffice.review_order(db, admin, order.id, "rejected", "", None)
    assert exc.value.status_code == 422
    backoffice.review_order(db, admin, order.id, "rejected", "Nu avem PAL stejar până în martie", None)
    assert db.get(Order, order.id).status == "rejected"
    assert db.get(Project, project.id).status == "design_review"
    assert backoffice.overview(db, admin)["stages"] == {"rejected": 1}
    # A new offer of the same project can become an order.
    version = db.get(Project, project.id).current_version_id
    estimate = finish_estimate(db, actor, prepare_estimate(db, actor, project.id, version),
                               assessment())
    second = create_quote(db, actor, project.id, estimate.id, version, uid())
    again = accept_quote(db, actor, second.id, uid())
    assert again.id != order.id
    from datetime import date
    backoffice.review_order(db, admin, again.id, "accepted", "", date(2027, 1, 15))
    assert db.get(Order, again.id).company_review["delivery_date"] == "2027-01-15"
    with pytest.raises(HTTPException) as exc:
        backoffice.review_order(db, admin, again.id, "rejected", "Prea târziu", None)
    assert exc.value.status_code == 409
    offers = backoffice.list_offers(db, admin)
    assert {o["stage"] for o in offers} == {"accepted"}
    assert any(o["order"]["stage"] == "in_work" for o in offers)


def test_archive_folder_and_generated_documents(db, actor, admin, monkeypatch):
    project, quote, order = ordered(db, actor, {
        "type": "company", "name": "Ana Pop", "phone": "0722000000", "city": "Cluj-Napoca",
        "street": "Str. Lungă 1", "company_name": "Mobila Ana SRL", "cui": "RO12345674"})
    folders = backoffice.archive_list(db, admin)
    entry = next(f for f in folders if f["project_id"] == project.id)
    assert entry["client"] == "Mobila Ana SRL" and entry["order"]["stage"] == "to_confirm"
    tree = backoffice.folder(db, admin, project.id)
    generated = [f["kind"] for s in tree["sections"] for f in s["files"] if f["source"] == "generated"]
    assert set(generated) == set(backoffice.GENERATED)
    for kind in backoffice.GENERATED:
        name, content = backoffice.render_generated(db, admin, project.id, kind)
        assert content.startswith(b"%PDF-") and name.endswith(".pdf")

    async def no_storage(asset):
        return b"stored"
    monkeypatch.setattr(backoffice, "asset_bytes", no_storage)
    import asyncio
    name, content = asyncio.run(backoffice.folder_zip(db, admin, project.id))
    names = zipfile.ZipFile(BytesIO(content)).namelist()
    assert name.endswith(".zip") and any("Fișă de montaj" in n for n in names)

    # A project without an order has only its summary to generate.
    bare, _ = designed_project(db, actor)
    tree = backoffice.folder(db, admin, bare.id)
    assert [f["kind"] for s in tree["sections"] for f in s["files"]] == ["fisa-proiect"]
    with pytest.raises(HTTPException):
        backoffice.render_generated(db, admin, bare.id, "fisa-montaj")


def test_purchase_order_pdf(db, admin):
    from app.services.archive_docs import purchase_order_pdf
    from app.database.models import Supplier
    po = backoffice.propose_purchase_orders(db, admin, [
        {"material_id": catalog_id("pal_oak"), "sheets": 3}])[0]
    supplier = db.get(Supplier, po["supplier_id"])
    assert purchase_order_pdf(po, supplier).startswith(b"%PDF-")
    assert po["total_minor"] == 3 * 45000
