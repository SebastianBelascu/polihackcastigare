"""Deterministic CSV/DXF/PDF artifacts stored privately and tied to accepted order versions."""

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
from app.database.models import (
    Asset,
    BOMItem,
    DocumentationPackage,
    ExecutionAssessment,
    NestingJob,
    NestingPlacement,
    NestingSheet,
    Order,
    PriceEstimate,
    ProductionFile,
    Supplier,
    SupplierOffer,
)
from app.database.session import uid
from app.services.commercial import order_details


def csv_bytes(items: list) -> bytes:
    buffer = StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["component_id", "material_id", "width_mm", "height_mm", "thickness_mm", "quantity"])
    for item in items:
        g = item.geometry
        writer.writerow([item.component_ref, item.material_id, g["width_mm"], g["height_mm"],
                         g["thickness_mm"], item.quantity])
    return buffer.getvalue().encode("utf-8-sig")


def dxf_bytes(items: list) -> bytes:
    document = ezdxf.new("R2010")
    document.units = 4  # DXF units: millimeters.
    space = document.modelspace()
    offset = 0
    for item in items:
        w, h = item.geometry["width_mm"], item.geometry["height_mm"]
        layer = "P_" + item.component_ref.replace("-", "")
        document.layers.new(layer)
        space.add_lwpolyline([(offset, 0), (offset+w, 0), (offset+w, h), (offset, h)],
                             close=True, dxfattribs={"layer": layer})
        space.add_text(f"{item.component_ref} t={item.geometry['thickness_mm']} mm",
                       dxfattribs={"height": 12, "layer": layer}).dxf.insert = (offset, -20)
        offset += w + 100
    output = StringIO()
    document.write(output)
    return output.getvalue().encode("utf-8")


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
    details = order_details(db, actor, order_id)
    estimate = db.get(PriceEstimate, details["quote"].estimate_id)
    items = db.scalars(select(BOMItem).where(BOMItem.bom_id == estimate.bom_id)).all()
    # This template has no approved hardware drilling/tolerance specifications yet.
    blockers = ["Hardware drilling specifications and joint tolerances need technical definition"]
    if estimate.pricing_rules_snapshot.get("demo"):
        blockers.append("Demo construction rules and allowances require specialist verification")
    return {**details,
            "estimate": estimate, "items": items, "blockers": blockers}


def open_blockers(manifest: dict) -> list[str]:
    """Blockers a technician has not yet resolved. The deterministic blocker list stays in the
    manifest unchanged; each resolution records who checked it, when and what they checked."""
    resolved = {r["blocker"] for r in manifest.get("resolutions", [])}
    return [b for b in manifest.get("blockers", []) if b not in resolved]


def order_sheet_rates(db, estimate) -> dict:
    rates = {}
    for material_id, snapshot in estimate.rates_snapshot.items():
        rate = dict(snapshot)
        if "supplier_id" not in rate and rate.get("offer_id"):
            offer = db.get(SupplierOffer, rate["offer_id"])
            if offer:
                rate.update(supplier_id=offer.supplier_id, article_code=offer.article_code)
        rates[material_id] = rate
    return rates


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
    from app.services.commercial_docs import bom_csv, cut_list_csv, production_report_pdf
    from app.services.projects import materials_map
    sheets = db.scalars(select(NestingSheet).where(NestingSheet.nesting_job_id == package.nesting_job_id)).all()
    materials = materials_map(db)
    order, version, client = ctx["order"], ctx["version"], ctx["order"].delivery_address or {}
    offers = order_sheet_rates(db, ctx["estimate"])
    suppliers = {s.id: s for s in db.scalars(select(Supplier))}
    outputs = [
        ("bom", "text/csv", bom_csv(order, sheets, materials, offers, suppliers)),
        ("cut_list", "text/csv", cut_list_csv(order, version, ctx["items"], materials, client)),
        ("dxf", "application/dxf", dxf_bytes(ctx["items"])),
        ("report", "application/pdf", production_report_pdf(
            order, version, ctx["items"], materials, client, assessment, blockers)),
    ]
    nesting = {"job_id": package.nesting_job_id,
               "parameters": db.get(NestingJob, package.nesting_job_id).parameters,
               "sheets": [{"id": s.id, "material_id": s.material_id,
                           "width_mm": float(s.width_mm), "length_mm": float(s.length_mm),
                           "placements": [{"bom_item_id": p.bom_item_id,
                                           "instance_number": p.instance_number,
                                           "position_mm": p.position_mm,
                                           "rotation_rad": float(p.rotation_rad)}
                                          for p in db.scalars(select(NestingPlacement).where(
                                              NestingPlacement.sheet_id == s.id))]} for s in sheets]}
    outputs.append(("nesting", "application/json", json.dumps(nesting).encode()))
    for kind, mime, content in outputs:
        asset = await store_asset(db, ctx["version"].project_id, ctx["version"].id,
                                  kind, mime, content,
                                  f"{ctx['version'].project_id}/orders/{order_id}/{package.id}/{kind}")
        db.add(ProductionFile(package_id=package.id, asset_id=asset.id, type=kind))
    db.commit()
    return package
