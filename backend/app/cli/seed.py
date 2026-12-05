"""Idempotent demo catalog; rates and construction limits are examples, not industry certification."""

from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import select

from app.database.session import SessionLocal
from app.database.models import (
    Accessory, ComponentType, ConstructionRule, Material, PricingRule, Role, Supplier, SupplierOffer,
)

APPLIANCE = "#A9C8E8"  # pastel blue: a space kept free for a device the client brings
# key, name, role, (w, h, d) mm, material, colour, price (bani/buc)
COMPONENT_TYPES = (
    ("leg_100", "Picior reglabil 100 mm", "leg", (40, 100, 40), None, "#2E2E2C", 800),
    ("plinth_100", "Plintă 100 mm", "plinth", (1000, 100, 18), "pal_white", None, None),
    ("countertop_38", "Blat 38 mm", "countertop", (600, 38, 600), "blat_38", None, None),
    ("fridge", "Frigider (loc rezervat)", "appliance", (600, 1850, 600), None, APPLIANCE, None),
    ("oven", "Cuptor încorporabil", "appliance", (595, 595, 560), None, APPLIANCE, None),
    ("hob", "Plită", "appliance", (590, 50, 510), None, APPLIANCE, None),
    ("dishwasher", "Mașină de spălat vase", "appliance", (600, 820, 560), None, APPLIANCE, None),
    ("sink", "Chiuvetă", "appliance", (780, 180, 480), None, APPLIANCE, None),
    ("hood", "Hotă", "appliance", (600, 350, 480), None, APPLIANCE, None),
    ("microwave", "Cuptor cu microunde", "appliance", (595, 380, 400), None, APPLIANCE, None),
)
# key, name, category, price (bani), unit, visual
ACCESSORIES = (
    ("handle_bar_128", "Mâner bară 128 mm, negru mat", "handle", 3500, "piece",
     {"color": "#2E2E2C", "width_mm": 140, "height_mm": 12, "depth_mm": 32, "metal": True}),
    ("handle_bar_160", "Mâner bară 160 mm, inox", "handle", 4500, "piece",
     {"color": "#B9BCBE", "width_mm": 172, "height_mm": 12, "depth_mm": 32, "metal": True}),
    ("knob_30", "Buton rotund 30 mm, alamă", "handle", 1800, "piece",
     {"color": "#B08D57", "width_mm": 30, "height_mm": 30, "depth_mm": 26, "metal": True}),
    ("glass_door_4", "Ușă de sticlă securizată 4 mm", "glass_door", 32000, "m2",
     {"color": "#CFE3E8", "opacity": 0.35, "thickness_mm": 4}),
    ("glass_shelf_6", "Raft de sticlă securizată 6 mm", "glass_panel", 25000, "m2",
     {"color": "#D6E8EC", "opacity": 0.4, "thickness_mm": 6}),
    ("mirror_4", "Oglindă 4 mm lipită pe ușă", "mirror", 20000, "m2",
     {"color": "#E3E9EC", "thickness_mm": 4}),
)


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
    for name, thickness, price, grain in (
        ("pal_white", 18, 29000, False), ("pal_oak", 18, 45000, True),
        ("pal_dark_oak", 18, 49000, True), ("hdf_back", 3, 9000, False),
        ("blat_38", 38, 60000, False),
    ):
        material_id = catalog_id(name)
        if not db.get(Material, material_id):
            # Worktops: 4200 x 640 mm slabs (600 mm worktop plus trim); boards: 2800 x 2070 mm.
            slab = name == "blat_38"
            db.add(Material(id=material_id, name=name,
                            type="hdf" if thickness == 3 else "blat" if slab else "pal",
                            decor=name, thickness_mm=thickness,
                            sheet_width_mm=640 if slab else 2070,
                            sheet_length_mm=4200 if slab else 2800, grain_required=grain,
                            properties={"demo": True, "density_kg_m3": 650,
                                        "machining_class": "demo_pal18" if thickness == 18 else "demo_hdf3",
                                        **({"kind": "countertop", "display_name": "Blat stejar 38 mm"}
                                           if slab else {}),
                                        "color": {
                                "pal_white": "#eeeae1", "pal_oak": "#b78b59",
                                "pal_dark_oak": "#64452f", "hdf_back": "#bb956e",
                                "blat_38": "#a87b4f"}[name]}))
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
            "shipping_minor": 15000, "installation_minor": 20000, "rounded_corner_minor": 2500,
            "allowance_pricing": True, "payment_required": False,
            "notes": "Demo per-panel allowances; configure actual shop rates before commercial use",
        }))
    for key, name, role, (w, h, d), material, color, price in COMPONENT_TYPES:
        if not db.get(ComponentType, catalog_id("part:" + key)):
            db.add(ComponentType(id=catalog_id("part:" + key), key=key, name=name, role=role,
                                 width_mm=w, height_mm=h, depth_mm=d,
                                 material_id=catalog_id(material) if material else None,
                                 color_hex=color, price_minor=price, properties={"demo": True}))
    for key, name, category, price, unit, visual in ACCESSORIES:
        if not db.get(Accessory, catalog_id("accessory:" + key)):
            db.add(Accessory(id=catalog_id("accessory:" + key), supplier_id=supplier_id,
                             manufacturer="Demo", article_code=key, name=name, category=category,
                             price_minor=price, specifications={"unit": unit, "demo": True},
                             compatibility_rules={}, drilling_template={}, visual=visual))
    # Rounded corners are a CNC operation with its own rate: add it as a new pricing version.
    active = db.scalar(select(PricingRule).where(PricingRule.active.is_(True))
                       .order_by(PricingRule.version.desc()))
    if active and "rounded_corner_minor" not in active.rules:
        active.active = False
        db.add(PricingRule(version=active.version + 1, active=True,
                           rules={**active.rules, "rounded_corner_minor": 2500}))
    db.commit()


if __name__ == "__main__":
    with SessionLocal() as db:
        seed(db)
