"""Deterministic Excel/DXF/PDF artifacts stored privately and tied to accepted order versions."""

import csv
import hashlib
import json
from io import BytesIO, StringIO
from xml.sax.saxutils import escape

import ezdxf
import httpx
from fastapi import HTTPException
from reportlab.lib import colors
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from sqlalchemy import select

from app.core.config import settings
from app.database.session import uid
from app.database.models import (
    Asset, BOMItem, DocumentationPackage, ExecutionAssessment, Order, PriceEstimate,
    ProductionFile, ProjectVersion, Quote, NestingJob, NestingSheet, NestingPlacement,
    Supplier, SupplierOffer,
)
from app.core.security import project_access


def csv_bytes(items: list) -> bytes:
    buffer = StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["component_id", "material_id", "width_mm", "height_mm", "thickness_mm", "quantity"])
    for item in items:
        g = item.geometry
        writer.writerow([item.component_ref, item.material_id, g["width_mm"], g["height_mm"],
                         g["thickness_mm"], item.quantity])
    return buffer.getvalue().encode("utf-8-sig")


BULGE_90 = 0.41421356237  # tan(90° / 4): a quarter-circle arc between two polyline points


def rounded_outline(w: float, h: float, radii: list[float], x0: float = 0) -> list[tuple]:
    """Rectangle (counter-clockwise from the origin) with optional rounded corners, as LWPOLYLINE
    (x, y, bulge) points; a rounded corner becomes an arc from one tangent point to the next."""
    corners = [(0, 0), (w, 0), (w, h), (0, h)]
    radii = list(radii or [0, 0, 0, 0])
    points = []
    for i, (cx, cy) in enumerate(corners):
        r = radii[i] if i < len(radii) else 0
        if not r:
            points.append((x0 + cx, cy, 0))
            continue
        px, py = corners[i - 1]
        nx, ny = corners[(i + 1) % 4]
        ux, uy = (px - cx) / (abs(px - cx) or 1), (py - cy) / (abs(py - cy) or 1)
        vx, vy = (nx - cx) / (abs(nx - cx) or 1), (ny - cy) / (abs(ny - cy) or 1)
        points.append((x0 + cx + ux * r, cy + uy * r, BULGE_90))
        points.append((x0 + cx + vx * r, cy + vy * r, 0))
    return points


def _field(item, name: str):
    return item[name] if isinstance(item, dict) else getattr(item, name)


def _place(points: list[tuple], dx: float, dy: float, rotated: bool, h: float) -> list[tuple]:
    """Move an outline drawn at the origin onto a sheet. A rotated piece turns 90° counter-
    clockwise inside its footprint; rotation keeps the winding, so arc bulges stay valid."""
    if rotated:
        points = [(h - y, x, b) for x, y, b in points]
    return [(dx + x, dy + y, b) for x, y, b in points]


def dxf_bytes(items: list, nesting: dict | None = None, materials: dict | None = None) -> bytes:
    """Piece outlines in millimetres. With a nesting plan, each sheet is drawn with every piece
    instance at its planned position and rotation, so the drawing is the cutting plan; without
    one, every instance (``quantity`` of each BOM row) is laid out in a row."""
    document = ezdxf.new("R2010")
    document.units = 4  # DXF units: millimeters.
    space = document.modelspace()
    for name, color in (("PLACI", 8), ("ETICHETE", 7)):
        document.layers.add(name, color=color)

    def layer_of(item) -> str:
        layer = "P_" + str(_field(item, "component_ref")).replace("-", "")
        if layer not in document.layers:
            document.layers.add(layer)
        return layer

    def piece(item, dx: float, dy: float, rotated: bool, label: str):
        g = _field(item, "geometry")
        w, h = float(g["width_mm"]), float(g["height_mm"])
        radii = (_field(item, "specifications") or {}).get("corner_radii_mm") or []
        layer = layer_of(item)
        space.add_lwpolyline(_place(rounded_outline(w, h, radii), dx, dy, rotated, h),
                             format="xyb", close=True, dxfattribs={"layer": layer})
        size = min(40.0, max(8.0, min(w, h) / 6))
        space.add_text(label, height=size, dxfattribs={"layer": "ETICHETE"}).set_placement(
            (dx + size, dy + size))

    def name_of(item) -> str:
        spec = _field(item, "specifications") or {}
        return spec.get("name") or str(_field(item, "component_ref"))[:8]

    def label(item, instance: int, rotated: bool) -> str:
        g = _field(item, "geometry")
        quantity = int(_field(item, "quantity") or 1)
        count = f" #{instance}/{quantity}" if quantity > 1 else ""
        return (f"{name_of(item)}{count} {_num(g['width_mm'])}x{_num(g['height_mm'])}"
                f"x{_num(g['thickness_mm'])}{' R' if rotated else ''}")

    by_id = {str(_field(i, "id")): i for i in items}
    sheets = (nesting or {}).get("sheets") or []
    if sheets:
        # One row of sheets per material, in the order the plan lists them.
        rows: dict[str, list[dict]] = {}
        for sheet in sheets:
            rows.setdefault(str(sheet["material_id"]), []).append(sheet)
        y0 = 0.0
        for material_id, row in rows.items():
            name = (materials or {}).get(material_id, {})
            name = (name.get("properties") or {}).get("display_name") or name.get("name") \
                or material_id[:8]
            x0, tallest = 0.0, 0.0
            for index, sheet in enumerate(row, 1):
                sw, sl = float(sheet["width_mm"]), float(sheet["length_mm"])
                space.add_lwpolyline([(x0, y0), (x0 + sw, y0), (x0 + sw, y0 + sl), (x0, y0 + sl)],
                                     close=True, dxfattribs={"layer": "PLACI"})
                used = 0.0
                for p in sheet.get("placements", []):
                    item = by_id.get(str(p["bom_item_id"]))
                    if item is None:
                        continue
                    g = _field(item, "geometry")
                    used += float(g["width_mm"]) * float(g["height_mm"])
                    rotated = abs(float(p.get("rotation_rad") or 0)) > 0.1
                    x, y = (float(v) for v in p["position_mm"])
                    piece(item, x0 + x, y0 + y, rotated,
                          label(item, int(p.get("instance_number") or 1), rotated))
                space.add_text(f"{name} - placa {index}/{len(row)} - {sw:.0f}x{sl:.0f} mm - "
                               f"{len(sheet.get('placements', []))} piese - "
                               f"utilizare {used / (sw * sl):.0%}", height=60,
                               dxfattribs={"layer": "ETICHETE"}).set_placement((x0, y0 + sl + 40))
                x0 += sw + 400
                tallest = max(tallest, sl)
            y0 += tallest + 800
    else:
        offset = 0.0
        for item in items:
            g = _field(item, "geometry")
            for instance in range(1, int(_field(item, "quantity") or 1) + 1):
                piece(item, offset, 0.0, False, label(item, instance, False))
                offset += float(g["width_mm"]) + 100
    output = StringIO()
    document.write(output)
    return output.getvalue().encode("utf-8")


def _num(value) -> str:
    value = float(value)
    return str(int(value)) if value.is_integer() else f"{value:g}"


def nesting_plan(db, nesting_job_id: str | None) -> dict | None:
    """The stored cutting plan of a nesting job: sheets with their piece placements."""
    if not nesting_job_id:
        return None
    job = db.get(NestingJob, nesting_job_id)
    sheets = db.scalars(select(NestingSheet).where(NestingSheet.nesting_job_id == nesting_job_id)
                        .order_by(NestingSheet.id)).all()
    placements: dict[str, list] = {}
    for p in db.scalars(select(NestingPlacement).where(
            NestingPlacement.sheet_id.in_([s.id for s in sheets]))):
        placements.setdefault(p.sheet_id, []).append(p)
    return {"job_id": nesting_job_id, "parameters": job.parameters if job else {},
            "sheets": [{"id": s.id, "material_id": s.material_id,
                        "width_mm": float(s.width_mm), "length_mm": float(s.length_mm),
                        "placements": [{"bom_item_id": p.bom_item_id,
                                        "instance_number": p.instance_number,
                                        "position_mm": p.position_mm,
                                        "rotation_rad": float(p.rotation_rad)}
                                       for p in sorted(placements.get(s.id, []),
                                                       key=lambda p: (p.position_mm[1],
                                                                      p.position_mm[0]))]}
                       for s in sheets]}


def pdf_bytes(title: str, paragraphs: list[str], rows: list[list] | None = None) -> bytes:
    output = BytesIO()
    styles = getSampleStyleSheet()
    story = [Paragraph(escape(title), styles["Title"]), Spacer(1, 16)]
    for text in paragraphs:
        story.extend([Paragraph(escape(str(text)), styles["BodyText"]), Spacer(1, 8)])
    if rows:
        table = Table([[Paragraph(escape(str(cell)), styles["BodyText"]) for cell in row]
                       for row in rows], repeatRows=1)
        table.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.3, colors.grey)]))
        story.append(table)
    SimpleDocTemplate(output).build(story)
    return output.getvalue()


async def store_asset(db, project_id, version_id, kind, mime_type, content: bytes,
                      storage_key: str | None = None) -> Asset:
    cfg = settings()
    if not cfg.supabase_url or not cfg.supabase_service_role_key:
        raise HTTPException(503, "Supabase Storage is not configured")
    key = storage_key or f"{project_id}/{version_id}/{uid()}/{kind}"
    existing = db.scalar(select(Asset).where(Asset.storage_key == key))
    if existing:
        return existing
    url = f"{cfg.supabase_url}/storage/v1/object/{cfg.supabase_storage_bucket}/{key}"
    async with httpx.AsyncClient(timeout=60) as client:
        response = await client.post(url, content=content, headers={
            "Authorization": f"Bearer {cfg.supabase_service_role_key}",
            "apikey": cfg.supabase_service_role_key, "Content-Type": mime_type,
            "x-upsert": "true",
        })
        response.raise_for_status()
    asset = Asset(id=uid(), project_id=project_id, version_id=version_id, type=kind,
                  storage_key=key, mime_type=mime_type, file_size=len(content),
                  checksum=hashlib.sha256(content).hexdigest(), asset_metadata={})
    db.add(asset)
    db.flush()
    return asset


async def signed_url(asset: Asset) -> str:
    cfg = settings()
    async with httpx.AsyncClient(timeout=30) as client:
        response = await client.post(
            f"{cfg.supabase_url}/storage/v1/object/sign/{cfg.supabase_storage_bucket}/{asset.storage_key}",
            headers={"Authorization": f"Bearer {cfg.supabase_service_role_key}",
                     "apikey": cfg.supabase_service_role_key}, json={"expiresIn": 300})
        response.raise_for_status()
    return cfg.supabase_url.rstrip("/") + "/storage/v1" + response.json()["signedURL"]


def order_context(db, actor, order_id: str) -> dict:
    order = db.get(Order, order_id)
    if not order:
        raise HTTPException(404, "Order not found")
    quote = db.get(Quote, order.quote_id)
    version = db.get(ProjectVersion, quote.version_id)
    project_access(db, actor, version.project_id)
    estimate = db.get(PriceEstimate, quote.estimate_id)
    items = db.scalars(select(BOMItem).where(BOMItem.bom_id == estimate.bom_id)).all()
    # This template has no approved hardware drilling/tolerance specifications yet.
    blockers = ["Hardware drilling specifications and joint tolerances need technical definition"]
    if estimate.pricing_rules_snapshot.get("demo"):
        blockers.append("Demo construction rules and allowances require specialist verification")
    return {"order": order, "quote": quote, "version": version,
            "estimate": estimate, "items": items, "blockers": blockers}


def open_blockers(manifest: dict) -> list[str]:
    """Blockers a technician has not yet resolved. The deterministic blocker list stays in the
    manifest unchanged; each resolution records who checked it, when and what they checked."""
    resolved = {r["blocker"] for r in manifest.get("resolutions", [])}
    return [b for b in manifest.get("blockers", []) if b not in resolved]


async def generate_package(db, actor, order_id: str, assessment: dict) -> DocumentationPackage:
    ctx = order_context(db, actor, order_id)
    # Lock the order: two concurrent runs must not both create a package.
    db.scalar(select(Order).where(Order.id == order_id).with_for_update())
    existing = db.scalar(select(DocumentationPackage).where(
        DocumentationPackage.order_id == order_id).order_by(DocumentationPackage.created_at.desc()))
    # A package is reused unless technical review rejected it: then a new one is generated.
    if existing and existing.status != "rejected":
        return existing
    blockers = list(dict.fromkeys(ctx["blockers"] + assessment["blockers"]))
    evaluation = ExecutionAssessment(
        id=uid(), order_id=order_id, status="preliminary", findings=assessment["findings"],
        blockers=blockers, assumptions=assessment["assumptions"], operation_plan=assessment["operation_plan"])
    db.add(evaluation)
    db.flush()
    package = DocumentationPackage(
        id=uid(), order_id=order_id, execution_assessment_id=evaluation.id,
        bom_id=ctx["estimate"].bom_id, nesting_job_id=ctx["estimate"].nesting_job_id,
        manifest={"version_id": ctx["version"].id, "blockers": blockers,
                  "explanation": assessment["explanation"], "production_authorized": False})
    db.add(package)
    db.flush()
    from app.services.commercial_docs import bom_xlsx, cut_list_xlsx, production_report_pdf
    from app.services.xlsx import XLSX_MIME
    from app.services.projects import materials_map
    sheets = db.scalars(select(NestingSheet).where(NestingSheet.nesting_job_id == package.nesting_job_id)).all()
    materials = materials_map(db)
    order, version, client = ctx["order"], ctx["version"], ctx["order"].delivery_address or {}
    # Cheapest current offer per material prices the bill of materials.
    offers: dict = {}
    for offer in db.scalars(select(SupplierOffer).order_by(SupplierOffer.price_minor)):
        offers.setdefault(str(offer.material_id), offer)
    suppliers = {s.id: s for s in db.scalars(select(Supplier))}
    # Bought parts (handles, glass, mirrors, legs) at the prices frozen in the estimate.
    parts = (ctx["estimate"].rates_snapshot or {}).get("parts", [])
    # The DXF is drawn from the same cutting plan the price and the BOM sheet count came from.
    nesting = nesting_plan(db, package.nesting_job_id)
    outputs = [
        ("bom", XLSX_MIME, bom_xlsx(order, sheets, materials, offers, suppliers,
                                    parts=parts, snapshot=version.snapshot)),
        ("cut_list", XLSX_MIME, cut_list_xlsx(order, version, ctx["items"], materials, client,
                                              nesting)),
        ("dxf", "application/dxf", dxf_bytes(ctx["items"], nesting, materials)),
        ("report", "application/pdf", production_report_pdf(
            order, version, ctx["items"], materials, client, assessment, blockers, parts)),
    ]
    outputs.append(("nesting", "application/json", json.dumps(nesting).encode()))
    for kind, mime, content in outputs:
        asset = await store_asset(db, ctx["version"].project_id, ctx["version"].id,
                                  kind, mime, content,
                                  f"{ctx['version'].project_id}/orders/{order_id}/{package.id}/{kind}")
        db.add(ProductionFile(package_id=package.id, asset_id=asset.id, type=kind))
    db.commit()
    return package
