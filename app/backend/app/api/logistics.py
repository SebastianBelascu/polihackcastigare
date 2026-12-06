"""Deterministic flat-panel packaging and configured shipping quotations, without carrier dispatch."""

from decimal import Decimal, ROUND_CEILING
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.session import session_dependency, uid
from app.domain.engines import derive_bom, money
from app.database.models import Material, ShippingProvider, ShippingQuote
from app.services.projects import exact_version
from app.domain.schemas import Contract, Snapshot
from app.core.security import Actor, current_actor, project_access

router = APIRouter()


class ShippingInput(Contract):
    version_id: UUID
    provider_id: UUID
    declared_distance_km: Decimal = Field(ge=0, le=10000)


@router.post("/projects/{project_id}/shipping-quotes")
def shipping_quote(project_id: UUID, body: ShippingInput,
                   actor: Actor = Depends(current_actor), db: Session = Depends(session_dependency)):
    project_access(db, actor, str(project_id))
    version = exact_version(db, str(project_id), str(body.version_id))
    provider = db.get(ShippingProvider, str(body.provider_id))
    if not provider:
        raise HTTPException(404, "Shipping provider not found")
    config = provider.service_config
    required = {"base_minor", "per_kg_minor", "per_km_minor", "max_weight_kg", "max_length_mm"}
    if not required <= config.keys():
        raise HTTPException(422, "Incomplete shipping provider configuration")
    items = derive_bom(Snapshot.model_validate(version.snapshot))
    if not items:
        raise HTTPException(422, "No physical panels to package")
    weight, widths, lengths, stack = Decimal(0), [], [], Decimal(0)
    for item in items:
        material = db.get(Material, item["material_id"])
        density = material.properties.get("density_kg_m3")
        if density is None:
            raise HTTPException(422, "Material density is missing; package weight is unknown")
        g = item["geometry"]
        w, h, t = [Decimal(str(g[k])) for k in ("width_mm", "height_mm", "thickness_mm")]
        weight += w*h*t*Decimal(str(density))/Decimal(1000000000)
        widths.append(min(w, h))
        lengths.append(max(w, h))
        stack += t
    package = {"method": "flat_panel_stack", "weight_kg": str(weight),
               "width_mm": str(max(widths)+40), "length_mm": str(max(lengths)+40),
               "height_mm": str(stack+40), "distance_source": "user_declared",
               "distance_km": str(body.declared_distance_km),
               "excludes": ["hardware weight", "protective packaging weight"],
               "status": "preliminary"}
    if weight > Decimal(str(config["max_weight_kg"])) or max(lengths)+40 > Decimal(str(config["max_length_mm"])):
        raise HTTPException(422, "Preliminary package exceeds carrier limits; split packaging is required")
    amount = (Decimal(str(config["base_minor"]))
              + weight.to_integral_value(rounding=ROUND_CEILING)*Decimal(str(config["per_kg_minor"]))
              + body.declared_distance_km*Decimal(str(config["per_km_minor"])))
    result = ShippingQuote(id=uid(), version_id=version.id, provider_id=provider.id,
                           package_specifications=package, service_type="configured_preliminary",
                           price_minor=money(amount), currency="RON")
    db.add(result)
    db.commit()
    return {"shipping_quote_id": result.id, "price_minor": result.price_minor,
            "currency": result.currency, "package": package, "carrier_booking_created": False}


@router.get("/shipping-providers")
def shipping_providers(actor: Actor = Depends(current_actor), db: Session = Depends(session_dependency)):
    return [{"id": p.id, "name": p.name} for p in db.scalars(select(ShippingProvider))]
