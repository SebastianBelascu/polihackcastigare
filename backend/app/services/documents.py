"""Deterministic CSV/DXF/PDF artifacts stored privately and tied to accepted order versions."""

import csv
import hashlib
import json
from collections import defaultdict
from io import BytesIO, StringIO
from math import isclose, pi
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


def dxf_bytes(items: list[BOMItem], nesting: dict) -> bytes:
    document = ezdxf.new("R2010")
    document.units = 4  # DXF units: millimeters.
    space = document.modelspace()
    document.layers.new("SHEETS", dxfattribs={"color": 8})
    document.layers.new("CUT", dxfattribs={"color": 7})
    document.layers.new("LABELS", dxfattribs={"color": 3})
    items_by_id = {item.id: item for item in items}
    remaining = {(item.id, instance) for item in items for instance in range(1, item.quantity + 1)}

    def rectangle(x, y, width, height, layer):
        space.add_lwpolyline([(x, y), (x + width, y), (x + width, y + height), (x, y + height)],
                             close=True, dxfattribs={"layer": layer})

    offset = 0.0
    for sheet_index, sheet in enumerate(nesting["sheets"], start=1):
        sheet_width, sheet_height = sheet["width_mm"], sheet["length_mm"]
        rectangle(offset, 0, sheet_width, sheet_height, "SHEETS")
        space.add_text(f"Sheet {sheet_index} / {sheet['id']} / material {sheet['material_id']}",
                       dxfattribs={"height": 12, "layer": "LABELS"}).dxf.insert = (offset, -20)
        for placement in sheet["placements"]:
            key = placement["bom_item_id"], placement["instance_number"]
            if key not in remaining:
                raise HTTPException(409, "Nesting contains an unexpected or duplicate BOM instance")
            remaining.remove(key)
            item = items_by_id[key[0]]
            if item.material_id != sheet["material_id"]:
                raise HTTPException(409, "Nesting places a panel on the wrong material")
            w, h = item.geometry["width_mm"], item.geometry["height_mm"]
            rotation = placement["rotation_rad"]
            if isclose(rotation, pi / 2, abs_tol=1e-8):
                w, h = h, w
            elif not isclose(rotation, 0, abs_tol=1e-8):
                raise HTTPException(409, "DXF export supports only 0 and 90 degree nesting rotations")
            x, y = placement["position_mm"]
            rectangle(offset + x, y, w, h, "CUT")
            space.add_text(f"{item.component_ref} #{key[1]} t={item.geometry['thickness_mm']} mm",
                           dxfattribs={"height": 12, "layer": "LABELS"}).dxf.insert = (offset + x, y + 2)
        offset += sheet_width + 100
    if remaining:
        raise HTTPException(409, "Nesting is missing BOM instances")

    output = StringIO()
    document.write(output)
    return output.getvalue().encode("utf-8")


def saved_nesting(db, job_id: str, bom_id: str) -> dict:
    job = db.get(NestingJob, job_id)
    if not job or job.bom_id != bom_id or job.status != "complete":
        raise HTTPException(409, "A completed nesting plan is required for this BOM")
    sheets = db.scalars(select(NestingSheet).where(NestingSheet.nesting_job_id == job_id)
                        .order_by(NestingSheet.material_id, NestingSheet.id)).all()
    placements_by_sheet = defaultdict(list)
    placements = db.scalars(select(NestingPlacement).join(NestingSheet).where(
        NestingSheet.nesting_job_id == job_id).order_by(NestingPlacement.bom_item_id,
                                                      NestingPlacement.instance_number))
    for placement in placements:
        placements_by_sheet[placement.sheet_id].append({
            "bom_item_id": placement.bom_item_id, "instance_number": placement.instance_number,
            "position_mm": placement.position_mm, "rotation_rad": float(placement.rotation_rad),
        })
    return {"job_id": job.id, "parameters": job.parameters,
            "sheets": [{"id": sheet.id, "material_id": sheet.material_id,
                        "width_mm": float(sheet.width_mm), "length_mm": float(sheet.length_mm),
                        "placements": placements_by_sheet[sheet.id]} for sheet in sheets]}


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


async def generate_package(db, actor, order_id: str, assessment: dict) -> DocumentationPackage:
    ctx = order_context(db, actor, order_id)
    existing = db.scalar(select(DocumentationPackage).where(
        DocumentationPackage.order_id == order_id).order_by(DocumentationPackage.created_at.desc()))
    if existing:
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
    nesting = saved_nesting(db, package.nesting_job_id, package.bom_id)
    outputs = [
        ("bom", "text/csv", csv_bytes(ctx["items"])),
        ("cut_list", "text/csv", csv_bytes(ctx["items"])),
        ("dxf", "application/dxf", dxf_bytes(ctx["items"], nesting)),
        ("report", "application/pdf", pdf_bytes("Preliminary manufacturing report", [
            f"Version: {ctx['version'].id}", assessment["explanation"],
            "Not an executable CNC program; technical review required.",
            *[f"BLOCKER: {b}" for b in blockers], *assessment["operation_plan"]])),
    ]
    outputs.append(("nesting", "application/json", json.dumps(nesting).encode()))
    for kind, mime, content in outputs:
        asset = await store_asset(db, ctx["version"].project_id, ctx["version"].id,
                                  kind, mime, content,
                                  f"{ctx['version'].project_id}/orders/{order_id}/{kind}")
        db.add(ProductionFile(package_id=package.id, asset_id=asset.id, type=kind))
    db.commit()
    return package
