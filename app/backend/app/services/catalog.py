"""Component types and accessories as plain data, for the agent, pricing and templates."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.models import Accessory, ComponentType


def component_types(db: Session) -> dict[str, dict]:
    """Active component types by key (leg_100, fridge, ...)."""
    return {r.key: {"id": r.id, "key": r.key, "name": r.name, "role": r.role,
                    "width_mm": float(r.width_mm), "height_mm": float(r.height_mm),
                    "depth_mm": float(r.depth_mm), "material_id": r.material_id,
                    "color_hex": r.color_hex, "price_minor": r.price_minor,
                    "properties": r.properties or {}}
            for r in db.scalars(select(ComponentType).where(ComponentType.active.is_(True)))}


def accessories(db: Session) -> dict[str, dict]:
    """Active accessories by id, with unit ('piece' or 'm2') and how they are drawn."""
    return {r.id: {"id": r.id, "name": r.name, "category": r.category, "article_code": r.article_code,
                   "price_minor": r.price_minor, "currency": r.currency,
                   "unit": (r.specifications or {}).get("unit", "piece"), "visual": r.visual or {}}
            for r in db.scalars(select(Accessory).where(Accessory.active.is_(True)))}


def catalog_lookup(db: Session) -> dict:
    """Shape used by validation and pricing (engines.part_entry)."""
    return {"accessories": accessories(db), "component_types": component_types(db)}


def catalog_parts_data(db: Session) -> dict:
    return {"component_types": list(component_types(db).values()),
            "accessories": list(accessories(db).values())}
