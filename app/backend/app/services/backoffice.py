"""Back office for the firm: activity figures, warehouse stock against open orders, supplier
purchase orders, the firm's confirmation of client-accepted orders and the project archive.

The read models only aggregate records that already exist. Every write is a person's decision,
recorded with who made it and when; nothing here contacts a supplier or a client by itself."""

import zipfile
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from io import BytesIO

import httpx
from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.security import Actor, project_access
from app.database.models import (
    Asset, BOMItem, DocumentationPackage, Inventory, Material, NestingSheet, Order, Payment,
    PriceEstimate, ProductionFile, Project, ProjectMember, ProjectVersion, PurchaseOrder, Quote,
    Role, Supplier, SupplierOffer, User,
)
from app.database.session import now, uid
from app.domain.templates import TEMPLATES
from app.services.commercial_docs import MATERIAL_RO, number
from app.services.xlsx import XLSX_MIME

STAFF_ROLES = {"admin", "commercial", "technical", "designer"}
# Orders that no longer hold material in the warehouse: produced (stock consumed) or rejected.
CLOSED = {"production_authorized", "rejected", "delivered"}
PERIODS = {"week": 7, "month": 30, "quarter": 90, "year": 365}


# ---------------------------------------------------------------------------- access

def require_staff(actor: Actor, roles: set[str] = STAFF_ROLES) -> None:
    if not actor.roles & (roles | {"admin"}):
        raise HTTPException(403, "This page is for the firm's staff")


def project_scope(db: Session, actor: Actor) -> set[str] | None:
    """Projects a staff member may see: all for admins (None), else their staff memberships."""
    if "admin" in actor.roles:
        return None
    return set(db.scalars(select(ProjectMember.project_id).join(Role, Role.id == ProjectMember.role_id)
                          .where(ProjectMember.user_id == actor.id,
                                 Role.name.in_(STAFF_ROLES - {"admin"}))))


def _in_scope(scope: set[str] | None, project_id: str) -> bool:
    return scope is None or project_id in scope


def aware(value: datetime | None) -> datetime | None:
    """SQLite gives naive datetimes back; everything is stored in UTC."""
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


# ---------------------------------------------------------------------------- shared reads

def is_head(quote: Quote) -> bool:
    """One quote per offer: the variants of an offer are folded into the quote heading them."""
    return (quote.variant or {}).get("group_id") in (None, quote.id)


def quote_rows(db: Session, scope: set[str] | None) -> list[tuple[Quote, str]]:
    rows = db.execute(select(Quote, ProjectVersion.project_id)
                      .join(ProjectVersion, ProjectVersion.id == Quote.version_id)
                      .order_by(Quote.created_at.desc())).all()
    return [(q, pid) for q, pid in rows if _in_scope(scope, pid)]


def order_rows(db: Session, scope: set[str] | None):
    rows = db.execute(select(Order, Quote, ProjectVersion, Project)
                      .join(Quote, Quote.id == Order.quote_id)
                      .join(ProjectVersion, ProjectVersion.id == Quote.version_id)
                      .join(Project, Project.id == ProjectVersion.project_id)
                      .order_by(Order.accepted_at.desc())).all()
    return [r for r in rows if _in_scope(scope, r[3].id)]


def review_decision(order: Order) -> str | None:
    return (order.company_review or {}).get("decision")


def order_stage(order: Order) -> str:
    """to_confirm → in_work → production; or rejected by the firm."""
    if order.status == "rejected" or review_decision(order) == "rejected":
        return "rejected"
    if order.status == "production_authorized":
        return "production"
    return "in_work" if review_decision(order) == "accepted" else "to_confirm"


def material_label(material: Material | dict) -> str:
    props = (material.properties if isinstance(material, Material) else material.get("properties")) or {}
    name = material.name if isinstance(material, Material) else material.get("name", "")
    return props.get("display_name") or MATERIAL_RO.get(name, name)


def client_name(order: Order | None, owner: User | None) -> str:
    client = (order.delivery_address if order else None) or {}
    if client.get("type") == "company" and client.get("company_name"):
        return client["company_name"]
    return client.get("name") or (owner.name if owner and owner.name else None) or (
        owner.email if owner else "Client")


def sheets_of(db: Session, estimate: PriceEstimate | None) -> Counter:
    """Whole sheets per material in the cutting plan the order was priced from."""
    if not estimate:
        return Counter()
    return Counter(str(m) for m in db.scalars(select(NestingSheet.material_id).where(
        NestingSheet.nesting_job_id == estimate.nesting_job_id)))


def cheapest_offers(db: Session) -> dict[str, SupplierOffer]:
    offers: dict[str, SupplierOffer] = {}
    for offer in db.scalars(select(SupplierOffer).order_by(SupplierOffer.price_minor)):
        if offer.valid_until and aware(offer.valid_until) < now():
            continue
        offers.setdefault(str(offer.material_id), offer)
    return offers


# ---------------------------------------------------------------------------- overview

def _bucket(day: date, size: str) -> date:
    if size == "day":
        return day
    if size == "week":
        return day - timedelta(days=day.weekday())
    return day.replace(day=1)


def overview(db: Session, actor: Actor, days: int = 30) -> dict:
    require_staff(actor)
    scope = project_scope(db, actor)
    current = now()
    heads = [q for q, _ in quote_rows(db, scope) if is_head(q)]
    orders = [r[0] for r in order_rows(db, scope)]

    def window(n: int) -> dict:
        since = current - timedelta(days=n)
        offered = [q for q in heads if aware(q.created_at) >= since]
        ordered = [o for o in orders if aware(o.accepted_at) >= since and order_stage(o) != "rejected"]
        return {"days": n, "offers": len(offered), "orders": len(ordered),
                "confirmed": sum(1 for o in ordered if review_decision(o) == "accepted"),
                "offered_minor": sum(q.total_minor for q in offered),
                "ordered_minor": sum(o.total_minor for o in ordered),
                "conversion_pct": round(100 * len(ordered) / len(offered)) if offered else None}

    periods = {key: window(n) for key, n in PERIODS.items()}
    periods["all"] = window(365 * 50)

    days = max(7, min(days, 365))
    size = "day" if days <= 31 else "week" if days <= 120 else "month"
    start = (current - timedelta(days=days - 1)).date()
    buckets: dict[date, dict] = {}
    cursor = start
    while cursor <= current.date():
        key = _bucket(cursor, size)
        buckets.setdefault(key, {"start": key.isoformat(), "offers": 0, "orders": 0,
                                 "offered_minor": 0})
        cursor += timedelta(days=1)
    for q in heads:
        day = aware(q.created_at).date()
        if day >= start:
            entry = buckets.get(_bucket(day, size))
            if entry:
                entry["offers"] += 1
                entry["offered_minor"] += q.total_minor
    for o in orders:
        day = aware(o.accepted_at).date()
        if day >= start and order_stage(o) != "rejected":
            entry = buckets.get(_bucket(day, size))
            if entry:
                entry["orders"] += 1

    since = current - timedelta(days=days)
    furniture = Counter()
    for q in heads:
        if aware(q.created_at) >= since:
            for f in (q.specifications_snapshot or {}).get("furniture", []):
                kind = f.get("type", "wardrobe")
                furniture[TEMPLATES.get(kind, {}).get("name", kind)] += 1

    stock = stock_overview(db, actor)
    return {
        "generated_at": current,
        "periods": periods,
        "series": {"days": days, "bucket": size, "points": list(buckets.values())},
        "stages": dict(Counter(order_stage(o) for o in orders)),
        "awaiting_client": sum(1 for q in heads if q.status == "sent"
                               and aware(q.valid_until) > current),
        "to_confirm": sum(1 for o in orders if order_stage(o) == "to_confirm"),
        "stock_alerts": sum(1 for row in stock["materials"] if row["status"] != "ok"),
        "furniture": [{"name": k, "count": v} for k, v in furniture.most_common(6)],
    }


# ---------------------------------------------------------------------------- stock

def demand(db: Session) -> dict[str, list[dict]]:
    """Sheets each open order still needs from the warehouse, per material. Company-wide: stock
    is physical, whoever's project it is."""
    out: dict[str, list[dict]] = defaultdict(list)
    for order, quote, version, project in order_rows(db, None):
        if order.status in CLOSED or order_stage(order) == "rejected":
            continue
        need = sheets_of(db, db.get(PriceEstimate, quote.estimate_id))
        owner = db.get(User, project.user_id)
        for material_id, sheets in need.items():
            out[material_id].append({
                "order_id": order.id, "number": number("CMD", order.id, order.accepted_at),
                "project_id": project.id, "project_name": project.name,
                "client": client_name(order, owner), "stage": order_stage(order),
                "accepted_at": order.accepted_at, "sheets": sheets})
    return out


def _po_dict(po: PurchaseOrder, suppliers: dict[str, Supplier]) -> dict:
    supplier = suppliers.get(po.supplier_id)
    return {"id": po.id, "number": number("CA", po.id, po.created_at), "status": po.status,
            "supplier_id": po.supplier_id, "supplier": supplier.name if supplier else "Furnizor",
            "supplier_contact": (supplier.contact if supplier else None) or {},
            "lines": po.lines, "total_minor": po.total_minor, "currency": po.currency,
            "note": po.note, "created_at": po.created_at, "sent_at": po.sent_at,
            "received_at": po.received_at}


def stock_overview(db: Session, actor: Actor) -> dict:
    require_staff(actor)
    on_hand: dict[str, float] = defaultdict(float)
    locations: dict[str, set] = defaultdict(set)
    updated: dict[str, datetime] = {}
    for row in db.scalars(select(Inventory)):
        on_hand[row.material_id] += float(row.quantity)
        locations[row.material_id].add(row.location)
        if row.updated_at and (row.material_id not in updated or aware(row.updated_at) > updated[row.material_id]):
            updated[row.material_id] = aware(row.updated_at)
    suppliers = {s.id: s for s in db.scalars(select(Supplier))}
    purchase_orders = db.scalars(select(PurchaseOrder).order_by(PurchaseOrder.created_at.desc())
                                 .limit(100)).all()
    on_order: dict[str, float] = defaultdict(float)
    in_draft: dict[str, float] = defaultdict(float)
    for po in purchase_orders:
        for line in po.lines:
            if po.status == "sent":
                on_order[line["material_id"]] += line["sheets"]
            elif po.status == "draft":
                in_draft[line["material_id"]] += line["sheets"]
    offers = cheapest_offers(db)
    needs = demand(db)
    rows = []
    for m in db.scalars(select(Material).order_by(Material.name)):
        reserved = sum(x["sheets"] for x in needs.get(m.id, []))
        physical = on_hand.get(m.id, 0.0)
        incoming = on_order.get(m.id, 0.0)
        minimum = float((m.properties or {}).get("min_stock_sheets", 0) or 0)
        free = physical - reserved
        to_order = max(0.0, reserved + minimum - physical - incoming)
        status = "short" if physical + incoming < reserved else "low" if to_order > 0 else "ok"
        offer = offers.get(m.id)
        supplier = suppliers.get(offer.supplier_id) if offer else None
        rows.append({
            "material_id": m.id, "name": material_label(m), "type": m.type,
            "thickness_mm": float(m.thickness_mm),
            "sheet_mm": [float(m.sheet_length_mm), float(m.sheet_width_mm)],
            "on_hand": physical, "reserved": reserved, "free": free, "on_order": incoming,
            "in_draft": in_draft.get(m.id, 0.0), "min_stock": minimum, "to_order": to_order,
            "status": status, "locations": sorted(locations.get(m.id, [])),
            "updated_at": updated.get(m.id),
            "supplier": {"id": supplier.id, "name": supplier.name, "article_code": offer.article_code,
                         "price_minor": offer.price_minor, "stock": float(offer.stock_quantity)
                         if offer.stock_quantity is not None else None} if offer and supplier else None,
            "orders": sorted(needs.get(m.id, []), key=lambda x: aware(x["accepted_at"])),
        })
    return {"materials": rows,
            "purchase_orders": [_po_dict(po, suppliers) for po in purchase_orders]}


def set_stock(db: Session, actor: Actor, material_id: str, quantity: float | None,
              min_stock: float | None) -> dict:
    """Inventory count from the warehouse (and the minimum to keep). Sets, does not add."""
    require_staff(actor, {"commercial", "technical"})
    material = db.get(Material, material_id)
    if not material:
        raise HTTPException(404, "Material not found")
    if quantity is not None:
        rows = db.scalars(select(Inventory).where(Inventory.material_id == material_id)
                          .order_by(Inventory.location).with_for_update()).all()
        if not rows:
            db.add(Inventory(id=uid(), material_id=material_id, quantity=quantity, unit="sheet",
                             location="Depozit", updated_at=now()))
        else:
            others = sum(float(r.quantity) for r in rows[1:])
            rows[0].quantity = max(0.0, quantity - others)
            rows[0].updated_at = now()
    if min_stock is not None:
        material.properties = {**(material.properties or {}), "min_stock_sheets": min_stock}
    db.commit()
    return stock_overview(db, actor)


def add_stock(db: Session, material_id: str, sheets: float) -> None:
    row = db.scalar(select(Inventory).where(Inventory.material_id == material_id)
                    .order_by(Inventory.location).with_for_update())
    if row:
        row.quantity = float(row.quantity) + sheets
        row.updated_at = now()
    else:
        db.add(Inventory(id=uid(), material_id=material_id, quantity=max(0.0, sheets),
                         unit="sheet", location="Depozit", updated_at=now()))


def consume_stock(db: Session, order: Order) -> dict[str, int]:
    """Production start takes the order's sheets out of the warehouse (the material issue slip
    lists the same quantities). The count never goes below zero."""
    quote = db.get(Quote, order.quote_id)
    need = sheets_of(db, db.get(PriceEstimate, quote.estimate_id))
    for material_id, sheets in need.items():
        add_stock(db, material_id, -sheets)
        row = db.scalar(select(Inventory).where(Inventory.material_id == material_id)
                        .order_by(Inventory.location))
        if row and float(row.quantity) < 0:
            row.quantity = 0
    return dict(need)


# ---------------------------------------------------------------------------- purchase orders

def propose_purchase_orders(db: Session, actor: Actor, lines: list[dict] | None) -> list[dict]:
    """Draft one purchase order per supplier (cheapest current offer per material): from the
    lines given, or from every material whose stock does not cover open orders plus minimum.
    A supplier's existing draft is rewritten instead of piling up drafts."""
    require_staff(actor, {"commercial"})
    if lines is None:
        lines = [{"material_id": r["material_id"], "sheets": r["to_order"]}
                 for r in stock_overview(db, actor)["materials"] if r["to_order"] > 0]
    offers = cheapest_offers(db)
    per_supplier: dict[str, list[dict]] = defaultdict(list)
    for line in lines:
        sheets = int(-(-float(line["sheets"]) // 1))  # whole sheets, rounded up
        if sheets <= 0:
            continue
        offer = offers.get(str(line["material_id"]))
        material = db.get(Material, str(line["material_id"]))
        if not material:
            raise HTTPException(404, "Material not found")
        if not offer:
            raise HTTPException(422, f"No supplier offer for {material_label(material)}")
        per_supplier[offer.supplier_id].append({
            "material_id": material.id, "name": material_label(material),
            "article_code": offer.article_code, "thickness_mm": float(material.thickness_mm),
            "sheet_mm": [float(material.sheet_length_mm), float(material.sheet_width_mm)],
            "sheets": sheets, "unit_price_minor": offer.price_minor,
            "total_minor": offer.price_minor * sheets})
    if not per_supplier:
        raise HTTPException(422, "Nothing to order: stock covers every open order")
    suppliers = {s.id: s for s in db.scalars(select(Supplier))}
    out = []
    for supplier_id, supplier_lines in per_supplier.items():
        po = db.scalar(select(PurchaseOrder).where(PurchaseOrder.supplier_id == supplier_id,
                                                   PurchaseOrder.status == "draft"))
        if not po:
            po = PurchaseOrder(id=uid(), supplier_id=supplier_id, created_by=actor.id,
                               status="draft", created_at=now())
            db.add(po)
        po.lines = supplier_lines
        po.total_minor = sum(x["total_minor"] for x in supplier_lines)
        db.flush()
        out.append(_po_dict(po, suppliers))
    db.commit()
    return out


PO_TRANSITIONS = {"send": ({"draft"}, "sent"), "receive": ({"sent"}, "received"),
                  "cancel": ({"draft", "sent"}, "cancelled")}


def purchase_order_action(db: Session, actor: Actor, po_id: str, action: str,
                          note: str = "") -> dict:
    """send: a person sent it to the supplier; receive: the sheets arrived (added to stock)."""
    require_staff(actor, {"commercial", "technical"} if action == "receive" else {"commercial"})
    if action not in PO_TRANSITIONS:
        raise HTTPException(404, "Unknown action")
    po = db.scalar(select(PurchaseOrder).where(PurchaseOrder.id == po_id).with_for_update())
    if not po:
        raise HTTPException(404, "Purchase order not found")
    allowed, target = PO_TRANSITIONS[action]
    if po.status == target:
        return _po_dict(po, {s.id: s for s in db.scalars(select(Supplier))})
    if po.status not in allowed:
        raise HTTPException(409, f"A {po.status} purchase order cannot be {target}")
    po.status = target
    if note:
        po.note = note
    if target == "sent":
        po.sent_at = now()
    if target == "received":
        po.received_at = now()
        for line in po.lines:
            add_stock(db, line["material_id"], float(line["sheets"]))
    db.commit()
    return _po_dict(po, {s.id: s for s in db.scalars(select(Supplier))})


# ---------------------------------------------------------------------------- the firm's confirmation

def review_order(db: Session, actor: Actor, order_id: str, decision: str, note: str,
                 delivery_date: date | None) -> Order:
    """The firm confirms (or declines) an order the client accepted online. Production can only
    start after a confirmation; a declined order frees the project for a new offer."""
    order = db.scalar(select(Order).where(Order.id == order_id).with_for_update())
    if not order:
        raise HTTPException(404, "Order not found")
    quote = db.get(Quote, order.quote_id)
    version = db.get(ProjectVersion, quote.version_id)
    # Commercial staff of the project or an admin; the client who accepted cannot confirm.
    project = project_access(db, actor, version.project_id, {"commercial"})
    current = review_decision(order)
    if current == decision:
        return order
    if current or order.status in CLOSED:
        raise HTTPException(409, "This order was already decided")
    if decision == "rejected" and len(note.strip()) < 5:
        raise HTTPException(422, "Write the reason for the client (at least 5 characters)")
    user = db.get(User, actor.id)
    order.company_review = {"decision": decision, "note": note.strip(),
                            "delivery_date": delivery_date.isoformat() if delivery_date else None,
                            "by": actor.id, "by_email": user.email if user else None,
                            "at": now().isoformat()}
    if decision == "rejected":
        order.status = "rejected"
        project.status = "design_review"
    db.commit()
    return order


# ---------------------------------------------------------------------------- offers

QUOTE_STAGE = {"sent": "awaiting_client", "accepted": "accepted", "superseded": "superseded",
               "stale": "expired", "rejected": "rejected"}


def list_offers(db: Session, actor: Actor) -> list[dict]:
    require_staff(actor)
    scope = project_scope(db, actor)
    rows = quote_rows(db, scope)
    groups: dict[str, list[Quote]] = defaultdict(list)
    for q, _ in rows:
        groups[(q.variant or {}).get("group_id") or q.id].append(q)
    orders = {o.quote_id: o for o in db.scalars(select(Order))}
    projects = {p.id: p for p in db.scalars(select(Project))}
    users: dict[str, User | None] = {}
    current = now()
    out = []
    for q, pid in rows:
        if not is_head(q):
            continue
        group = sorted(groups[q.id], key=lambda x: (x.variant or {}).get("rank", 0))
        order = next((orders[x.id] for x in group if x.id in orders), None)
        chosen = next((x for x in group if order and x.id == order.quote_id), None)
        project = projects.get(pid)
        owner = users.setdefault(project.user_id, db.get(User, project.user_id)) if project else None
        stage = QUOTE_STAGE.get(q.status, q.status)
        if order:
            stage = "accepted"
        elif q.status == "sent" and aware(q.valid_until) <= current:
            stage = "expired"
        totals = [x.total_minor for x in group]
        out.append({
            "id": q.id, "number": number("OF", q.id, q.created_at), "project_id": pid,
            "project_name": project.name if project else "Proiect", "stage": stage,
            "client": client_name(order, owner), "client_email": owner.email if owner else None,
            "created_at": q.created_at, "valid_until": q.valid_until, "currency": q.currency,
            "total_minor": (chosen or q).total_minor, "min_minor": min(totals), "max_minor": max(totals),
            "variants": [{"quote_id": x.id, "label": (x.variant or {}).get("label") or "Ofertă",
                          "total_minor": x.total_minor, "status": x.status,
                          "pdf_asset_id": x.pdf_asset_id} for x in group],
            "pdf_asset_id": (chosen or q).pdf_asset_id,
            "furniture": [f.get("name") or TEMPLATES.get(f.get("type", ""), {}).get("name", "Corp")
                          for f in (q.specifications_snapshot or {}).get("furniture", [])],
            "order": {"id": order.id, "stage": order_stage(order), "accepted_at": order.accepted_at,
                      "company_review": order.company_review, "total_minor": order.total_minor,
                      "chosen": (chosen.variant or {}).get("label") if chosen else None}
            if order else None,
        })
    return out


# ---------------------------------------------------------------------------- archive

def visible_project(db: Session, actor: Actor, project_id: str) -> Project:
    require_staff(actor)
    scope = project_scope(db, actor)
    project = db.get(Project, project_id)
    if not project or not _in_scope(scope, project.id):
        raise HTTPException(404, "Project not found")
    return project


def project_order_any(db: Session, project_id: str) -> Order | None:
    """The project's order, a firm-declined one included (newest first)."""
    return db.scalar(select(Order).join(Quote, Quote.id == Order.quote_id)
                     .join(ProjectVersion, ProjectVersion.id == Quote.version_id)
                     .where(ProjectVersion.project_id == project_id)
                     .order_by(Order.accepted_at.desc()).limit(1))


def archive_list(db: Session, actor: Actor) -> list[dict]:
    require_staff(actor)
    scope = project_scope(db, actor)
    files = Counter(db.scalars(select(Asset.project_id)))
    offers = Counter(pid for q, pid in quote_rows(db, scope) if is_head(q))
    out = []
    for project in db.scalars(select(Project).order_by(Project.updated_at.desc())):
        if not _in_scope(scope, project.id):
            continue
        order = project_order_any(db, project.id)
        owner = db.get(User, project.user_id)
        generated = 1 + (len(GENERATED) - 1 if order else 0)
        out.append({
            "project_id": project.id, "name": project.name, "status": project.status,
            "created_at": project.created_at, "updated_at": project.updated_at,
            "client": client_name(order, owner), "client_email": owner.email if owner else None,
            "city": ((order.delivery_address if order else None) or {}).get("city"),
            "offers": offers.get(project.id, 0), "files": files.get(project.id, 0) + generated,
            "order": {"id": order.id, "number": number("CMD", order.id, order.accepted_at),
                      "stage": order_stage(order), "total_minor": order.total_minor,
                      "accepted_at": order.accepted_at} if order else None,
        })
    return out


# The documents the archive writes on request from the stored data (never cached).
GENERATED = {
    "fisa-proiect": ("Fișa proiectului", "Rezumatul dosarului: client, versiuni, oferte, comandă", False),
    "fisa-montaj": ("Fișă de montaj", "Pentru echipa de montaj: produse, accesorii, pași, verificări", False),
    "pv-predare": ("Proces-verbal de predare-primire", "Se semnează la livrare; de aici curge garanția", False),
    "garantie": ("Certificat de garanție și instrucțiuni", "Pentru client: garanție, condiții, întreținere", False),
    "bon-consum": ("Bon de consum materiale", "Intern: plăci, cant și accesorii scoase din gestiune", True),
}
GENERATED_ORDER_ONLY = {"fisa-montaj", "pv-predare", "garantie", "bon-consum"}

ASSET_NAMES = {
    "quote": ("Ofertă de preț", "pdf"), "order_confirmation": ("Confirmare de comandă", "pdf"),
    "bom": ("Lista de materiale", None), "cut_list": ("Lista de debitare", None),
    "dxf": ("Plan de debitare", "dxf"), "report": ("Raport tehnic de producție", "pdf"),
    "nesting": ("Plan de nesting", "json"), "upload": ("Fișier încărcat", None),
}
MIME_EXT = {"application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png",
            "model/gltf-binary": "glb", "text/csv": "csv", XLSX_MIME: "xlsx", "application/dxf": "dxf",
            "application/json": "json"}


def _asset_file(asset: Asset, label: str, internal: bool = False, note: str | None = None) -> dict:
    ext = ASSET_NAMES.get(asset.type, (None, None))[1] or MIME_EXT.get(asset.mime_type, "bin")
    return {"id": asset.id, "name": f"{label}.{ext}", "source": "asset", "asset_id": asset.id,
            "kind": asset.type, "mime": asset.mime_type, "size": asset.file_size,
            "created_at": asset.created_at, "internal": internal, "note": note}


def folder_context(db: Session, project: Project) -> dict:
    """Everything the folder and its generated documents are built from."""
    from app.services.projects import materials_map
    order = project_order_any(db, project.id)
    quote = db.get(Quote, order.quote_id) if order else None
    version = db.get(ProjectVersion, quote.version_id if quote else project.current_version_id) \
        if (quote or project.current_version_id) else None
    estimate = db.get(PriceEstimate, quote.estimate_id) if quote else None
    package = db.scalar(select(DocumentationPackage).where(DocumentationPackage.order_id == order.id)
                        .order_by(DocumentationPackage.created_at.desc())) if order else None
    return {
        "project": project, "owner": db.get(User, project.user_id), "order": order,
        "quote": quote, "version": version, "estimate": estimate, "package": package,
        "quotes": db.scalars(select(Quote).where(Quote.version_id.in_(
            select(ProjectVersion.id).where(ProjectVersion.project_id == project.id)))
            .order_by(Quote.created_at.desc())).all(),
        "versions": db.scalar(select(func.count()).select_from(ProjectVersion)
                              .where(ProjectVersion.project_id == project.id)) or 0,
        "items": db.scalars(select(BOMItem).where(BOMItem.bom_id == estimate.bom_id)).all()
        if estimate else [],
        "sheets": db.scalars(select(NestingSheet).where(
            NestingSheet.nesting_job_id == estimate.nesting_job_id)).all() if estimate else [],
        "payments": db.scalars(select(Payment).where(Payment.order_id == order.id)).all()
        if order else [],
        "materials": materials_map(db), "offers": cheapest_offers(db),
        "client": (order.delivery_address if order else None) or {},
    }


def folder(db: Session, actor: Actor, project_id: str) -> dict:
    project = visible_project(db, actor, project_id)
    ctx = folder_context(db, project)
    order = ctx["order"]
    assets = {a.id: a for a in db.scalars(select(Asset).where(Asset.project_id == project.id))}
    used: set[str] = set()

    offers = []
    for q in ctx["quotes"]:
        asset = assets.get(q.pdf_asset_id) if q.pdf_asset_id else None
        if not asset:
            continue
        used.add(asset.id)
        label = (q.variant or {}).get("label")
        offers.append(_asset_file(asset, f"Oferta {number('OF', q.id, q.created_at)}"
                                         + (f" - {label}" if label and len(label) < 40 else ""),
                                  note={"accepted": "acceptată", "superseded": "neleasă",
                                        "sent": "trimisă"}.get(q.status, q.status)))

    order_files = []
    if order:
        for a in assets.values():
            if a.type == "order_confirmation":
                used.add(a.id)
                order_files.append(_asset_file(a, f"Confirmare comanda {number('CMD', order.id, order.accepted_at)}"))
        for pay in ctx["payments"]:
            asset = assets.get((pay.verification_evidence or {}).get("asset_id"))
            if asset:
                used.add(asset.id)
                order_files.append(_asset_file(asset, f"Dovada plata {pay.provider_reference}",
                                               internal=True, note=f"{pay.amount_minor / 100:.2f} lei"))

    production = []
    if ctx["package"]:
        for f in db.scalars(select(ProductionFile).where(ProductionFile.package_id == ctx["package"].id)):
            asset = assets.get(f.asset_id)
            if asset:
                used.add(asset.id)
                production.append(_asset_file(asset, ASSET_NAMES.get(f.type, (f.type,))[0],
                                              internal=True,
                                              note="preliminar" if f.validation_status == "preliminary" else None))

    def generated(kind: str) -> dict:
        title, note, internal = GENERATED[kind]
        return {"id": kind, "name": f"{title}.pdf", "source": "generated", "kind": kind,
                "mime": "application/pdf", "size": None, "created_at": None,
                "internal": internal, "note": note}

    handover = [generated(k) for k in ("fisa-montaj", "pv-predare", "garantie")] if order else []
    if order:
        production.append(generated("bon-consum"))
    client_files = [_asset_file(a, f"{ASSET_NAMES['upload'][0]} {i}")
                    for i, a in enumerate(sorted((a for a in assets.values()
                                                  if a.type == "upload" and a.id not in used),
                                                 key=lambda a: aware(a.created_at)), 1)]

    owner = ctx["owner"]
    return {
        "project_id": project.id, "name": project.name, "status": project.status,
        "created_at": project.created_at, "updated_at": project.updated_at,
        "client": client_name(order, owner), "client_email": owner.email if owner else None,
        "client_details": ctx["client"] or None, "versions": ctx["versions"],
        "order": {"id": order.id, "number": number("CMD", order.id, order.accepted_at),
                  "stage": order_stage(order), "total_minor": order.total_minor,
                  "accepted_at": order.accepted_at, "company_review": order.company_review}
        if order else None,
        "sections": [s for s in (
            {"key": "proiect", "title": "Dosar", "files": [generated("fisa-proiect")]},
            {"key": "oferte", "title": "Oferte", "files": offers},
            {"key": "comanda", "title": "Comandă și plăți", "files": order_files},
            {"key": "productie", "title": "Producție (intern)", "files": production},
            {"key": "montaj", "title": "Montaj, predare și garanție", "files": handover},
            {"key": "client", "title": "Fișiere de la client", "files": client_files},
        ) if s["files"] or s["key"] in {"oferte"}],
    }


def render_generated(db: Session, actor: Actor, project_id: str, kind: str) -> tuple[str, bytes]:
    from app.services import archive_docs
    project = visible_project(db, actor, project_id)
    if kind not in GENERATED:
        raise HTTPException(404, "Unknown document")
    ctx = folder_context(db, project)
    if kind in GENERATED_ORDER_ONLY and not ctx["order"]:
        raise HTTPException(404, "This project has no order yet")
    render = {"fisa-proiect": archive_docs.project_sheet_pdf,
              "fisa-montaj": archive_docs.installation_sheet_pdf,
              "pv-predare": archive_docs.handover_pdf, "garantie": archive_docs.warranty_pdf,
              "bon-consum": archive_docs.consumption_pdf}[kind]
    return f"{GENERATED[kind][0]}.pdf", render(ctx)


async def asset_bytes(asset: Asset) -> bytes:
    cfg = settings()
    if not cfg.supabase_url or not cfg.supabase_service_role_key:
        raise HTTPException(503, "Supabase Storage is not configured")
    async with httpx.AsyncClient(timeout=60) as client:
        response = await client.get(
            f"{cfg.supabase_url}/storage/v1/object/{cfg.supabase_storage_bucket}/{asset.storage_key}",
            headers={"Authorization": f"Bearer {cfg.supabase_service_role_key}",
                     "apikey": cfg.supabase_service_role_key})
        response.raise_for_status()
    return response.content


def zip_name(text: str) -> str:
    """Folder and file names that unpack the same on Windows and macOS."""
    return "".join("-" if c in '<>:"/\\|?*' else c for c in text).strip() or "fisier"


async def folder_zip(db: Session, actor: Actor, project_id: str) -> tuple[str, bytes]:
    tree = folder(db, actor, project_id)
    output = BytesIO()
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for index, section in enumerate(tree["sections"], 1):
            base = f"{index:02d} {zip_name(section['title'])}"
            names: Counter = Counter()
            for f in section["files"]:
                name = zip_name(f["name"])
                names[name] += 1
                if names[name] > 1:
                    stem, _, ext = name.rpartition(".")
                    name = f"{stem} ({names[name]}).{ext}"
                if f["source"] == "generated":
                    _, content = render_generated(db, actor, project_id, f["kind"])
                else:
                    try:
                        content = await asset_bytes(db.get(Asset, f["asset_id"]))
                    except (httpx.HTTPError, HTTPException):
                        content = "Fișierul nu a putut fi descărcat din stocare.".encode()
                        name += ".lipsa.txt"
                archive.writestr(f"{base}/{name}", content)
    return f"Dosar {zip_name(tree['name'])}.zip", output.getvalue()
