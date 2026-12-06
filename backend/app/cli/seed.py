"""Idempotent demo catalog; rates and construction limits are examples, not industry certification."""

from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import select

from app.database.session import SessionLocal
from app.database.models import ConstructionRule, Material, PricingRule, Role, Supplier, SupplierOffer


def catalog_id(name: str) -> str:
    return str(uuid5(NAMESPACE_URL, "furniture-demo:" + name))


def seed(db):
    for role in ("client", "designer", "commercial", "technical", "admin"):
        if not db.scalar(select(Role).where(Role.name == role)):
            db.add(Role(name=role, permissions={"description": f"Application role: {role}"}))
    supplier_id = catalog_id("supplier")
    if not db.get(Supplier, supplier_id):
        db.add(Supplier(id=supplier_id, name="Demo supplier — illustrative data", contact={}))
        db.flush()
    for name, display_name, thickness, price, grain in (
        ("pal_white", "PAL alb", 18, 29000, False),
        ("pal_oak", "PAL stejar natur", 18, 45000, True),
        ("pal_dark_oak", "PAL stejar închis", 18, 49000, True),
        ("hdf_back", "HDF spate", 3, 9000, False),
    ):
        material_id = catalog_id(name)
        material = db.get(Material, material_id)
        if material:
            properties = material.properties or {}
            if material.name == name and properties.get("demo") and not properties.get("display_name"):
                material.properties = {**properties, "display_name": display_name}
        else:
            db.add(Material(id=material_id, name=name, type="hdf" if thickness == 3 else "pal",
                            decor=name, thickness_mm=thickness, sheet_width_mm=2070,
                            sheet_length_mm=2800, grain_required=grain,
                            properties={"demo": True, "display_name": display_name, "density_kg_m3": 650,
                                        "machining_class": "demo_pal18" if thickness == 18 else "demo_hdf3",
                                        "color": {
                                "pal_white": "#eeeae1", "pal_oak": "#b78b59",
                                "pal_dark_oak": "#64452f", "hdf_back": "#bb956e"}[name]}))
            db.flush()
            db.add(SupplierOffer(id=catalog_id(name+":offer"), supplier_id=supplier_id,
                                 material_id=material_id, article_code=name, price_minor=price,
                                 stock_quantity=100))
    if not db.scalar(select(ConstructionRule)):
        db.add(ConstructionRule(furniture_type="wardrobe", version=1, active=True, rules={
            "demo": True, "min_width_mm": 300, "max_width_mm": 2000,
            "min_height_mm": 400, "max_height_mm": 2600,
            "min_depth_mm": 250, "max_depth_mm": 800,
            "max_shelf_span_mm": 1000, "min_compartment_height_mm": 100,
            "door_clearance_mm": 600,
        }))
    if not db.scalar(select(PricingRule)):
        db.add(PricingRule(version=1, active=True, rules={
            "demo": True, "markup": "0.30", "tax_rate": "0.00",
            "cutting_per_panel_minor": 500, "assembly_per_panel_minor": 600,
            "labor_hour_minor": 10000, "hardware_per_panel_minor": 300,
            "edge_banding_per_panel_minor": 400, "packaging_per_panel_minor": 100,
            "shipping_minor": 15000, "installation_minor": 20000,
            "allowance_pricing": True, "payment_required": False,
            "notes": "Demo per-panel allowances; configure actual shop rates before commercial use",
        }))
    db.commit()


if __name__ == "__main__":
    with SessionLocal() as db:
        seed(db)
