"""Idempotent demo catalog; rates and construction limits are examples, not industry certification."""

from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import select

from app.database.session import SessionLocal
from app.domain.templates import KITCHEN_MODULES, MODULAR_FAMILIES, MODULAR_SEGMENTS
from app.database.models import (
    Accessory, ComponentType, ConstructionRule, Material, PricingRule, Role, Supplier, SupplierOffer,
)

APPLIANCE = "#A9C8E8"  # pastel blue: a space kept free for a device the client brings
# key, name, role, (w, h, d) mm, material, colour, price (bani/buc)
COMPONENT_TYPES = (
    ("leg_100", "Picior reglabil 100 mm", "leg", (40, 100, 40), None, "#2E2E2C", 800),
    ("leg_wood_710", "Picior masă stejar 45×45, 710 mm", "leg", (45, 710, 45), None, "#B08455", 9500),
    ("leg_hairpin_710", "Picior hairpin metal negru, 710 mm", "leg", (60, 710, 60), None, "#2E2E2C", 6500),
    ("leg_wood_150", "Picior comodă stejar 35×35, 150 mm", "leg", (35, 150, 35), None, "#B08455", 3200),
    ("castor_50", "Rotilă cu frână 50 mm", "leg", (50, 70, 50), None, "#4A4A48", 2500),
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
    # modern kitchen fronts: long bars, brushed brass, handleless Gola profile, smoked glass
    ("handle_bar_320", "Mâner bară lungă 320 mm, negru mat", "handle", 6500, "piece",
     {"color": "#232323", "width_mm": 332, "height_mm": 12, "depth_mm": 32, "metal": True}),
    ("handle_bar_256_brass", "Mâner bară 256 mm, alamă periată", "handle", 7900, "piece",
     {"color": "#B39062", "width_mm": 268, "height_mm": 12, "depth_mm": 30, "metal": True}),
    ("handle_gola_black", "Profil Gola (fără mâner), aluminiu negru", "handle", 9000, "piece",
     {"color": "#1E1E1E", "style": "gola", "height_mm": 25, "depth_mm": 16, "metal": True}),
    ("glass_door_smoked", "Ușă de sticlă fumurie riflată 4 mm", "glass_door", 38000, "m2",
     {"color": "#5B605E", "opacity": 0.5, "thickness_mm": 4}),
    ("rail_oval_chrome", "Bară de haine ovală, crom", "rail", 2500, "piece",
     {"color": "#C9CCCE", "metal": True}),
)

# Boards and worktops: name, thickness, price (bani/sheet), grain, colour, label, kind.
# Matte warm neutrals, sage, anthracite and walnut fronts; stone-look, concrete, black and
# walnut 38 mm worktops (4200 x 640 slabs), the 2026 kitchen palette.
MATERIALS = (
    ("pal_white", 18, 29000, False, "#eeeae1", None, None),
    ("pal_oak", 18, 45000, True, "#b78b59", None, None),
    ("pal_dark_oak", 18, 49000, True, "#64452f", None, None),
    ("hdf_back", 3, 9000, False, "#bb956e", None, None),
    ("blat_38", 38, 60000, False, "#a87b4f", "Blat stejar 38 mm", "countertop"),
    ("pal_alb_mat", 18, 36000, False, "#F1EFEA", "Alb mat super-mat", "board"),
    ("pal_cashmere", 18, 39000, False, "#CBBFAE", "Bej cașmir mat", "board"),
    ("pal_salvie", 18, 41000, False, "#98A68F", "Verde salvie mat", "board"),
    ("pal_antracit", 18, 43000, False, "#3B3C3D", "Antracit mat", "board"),
    ("pal_nuc", 18, 54000, True, "#6F4B33", "Nuc american", "board"),
    ("blat_piatra_alba", 38, 125000, False, "#ECEAE5", "Blat alb aspect piatră 38 mm", "countertop"),
    ("blat_beton", 38, 88000, False, "#9C9A95", "Blat aspect beton mat 38 mm", "countertop"),
    ("blat_negru_mat", 38, 92000, False, "#2C2C2C", "Blat negru mat 38 mm", "countertop"),
    ("blat_nuc", 38, 140000, True, "#6B4A31", "Blat lemn nuc 38 mm", "countertop"),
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
    for name, thickness, price, grain, color, label, kind in MATERIALS:
        material_id = catalog_id(name)
        if not db.get(Material, material_id):
            # Worktops: 4200 x 640 mm slabs (600 mm worktop plus trim); boards: 2800 x 2070 mm.
            slab = kind == "countertop"
            db.add(Material(id=material_id, name=name,
                            type="hdf" if thickness == 3 else "blat" if slab else "pal",
                            decor=name, thickness_mm=thickness,
                            sheet_width_mm=640 if slab else 2070,
                            sheet_length_mm=4200 if slab else 2800, grain_required=grain,
                            properties={"demo": True, "density_kg_m3": 650,
                                        "machining_class": "demo_pal18" if thickness == 18 else "demo_hdf3",
                                        **({"kind": kind} if kind else {}),
                                        **({"display_name": label} if label else {}),
                                        "color": color}))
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
    # Kitchen unit types: catalog rows the shop can edit (names, widths, drawers, appliances);
    # the template builds each from its recipe.
    # Keys are "module_<type>" (the appliance "dishwasher" already owns its key); the unit type
    # the templates use is properties.module.
    for key, spec in KITCHEN_MODULES.items():
        if not db.get(ComponentType, catalog_id("module:" + key)):
            props = {k: v for k, v in spec.items() if k != "name"}
            db.add(ComponentType(id=catalog_id("module:" + key), key="module_" + key,
                                 name=spec["name"],
                                 role="kitchen_module", width_mm=spec["width_mm"],
                                 height_mm=720 if spec["kind"] == "base" else 2200,
                                 depth_mm=560, material_id=None, color_hex=None, price_minor=None,
                                 properties={"demo": True, "module": key, **props}))
    # Modular systems: families and the segments that continue each other (left end, middles,
    # right end, corner), editable rows; the template builds each segment from its interior.
    for key, spec in MODULAR_FAMILIES.items():
        if not db.get(ComponentType, catalog_id("family:" + key)):
            db.add(ComponentType(id=catalog_id("family:" + key), key="family_" + key,
                                 name=spec["name"], role="modular_family", width_mm=2400,
                                 height_mm=spec["height_mm"], depth_mm=spec["depth_mm"],
                                 material_id=None, color_hex=None, price_minor=None,
                                 properties={"demo": True, "family": key,
                                             **{k: v for k, v in spec.items() if k != "name"}}))
    for key, spec in MODULAR_SEGMENTS.items():
        if not db.get(ComponentType, catalog_id("segment:" + key)):
            family = MODULAR_FAMILIES[spec["family"]]
            db.add(ComponentType(id=catalog_id("segment:" + key), key="segment_" + key,
                                 name=spec["name"], role="modular_segment",
                                 width_mm=spec["width_mm"], height_mm=family["height_mm"],
                                 depth_mm=family["depth_mm"], material_id=None, color_hex=None,
                                 price_minor=None,
                                 properties={"demo": True, "segment": key,
                                             **{k: v for k, v in spec.items() if k != "name"}}))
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
