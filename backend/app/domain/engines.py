"""Deterministic panel geometry, feasibility, nesting and integer-money calculations."""

from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP
from math import pi
from uuid import UUID, uuid5

from rectpack import MaxRectsBssf, newPacker

from app.domain.geometry import (
    EPS, convex_inside, convex_overlap, footprint_rect, local_rect, opening_zone,
)
from app.domain.schemas import Component, Furniture, Snapshot, WardrobeParameters
from app.domain.templates import (
    DRAWER_FRONT_MM, ROUNDABLE, TEMPLATES, T as BOARD, bays, drawer_zone, footprint,
    kitchen_issues, kitchen_warnings, limits,
    shelf_zone_top,
)


def wardrobe(parameters: WardrobeParameters, furniture_id: str, position=(0, 0, 0),
             previous: Furniture | None = None) -> Furniture:
    """Regenerate dependent panels, preserving IDs and per-panel material overrides."""
    p = parameters
    w, h, d = p.width_mm, p.height_mm, p.depth_mm
    t, back = 18, 3  # Supported template is explicitly tied to 18 mm / 3 mm materials.
    parts = []
    old = {str(c.id): c for c in previous.components} if previous else {}

    def panel(key, kind, width, height, thickness, origin, rotation=(0, 0, 0), material=None):
        cid = uuid5(UUID(furniture_id), key)
        material = material or p.material_id
        previous_material = (previous.parameters.back_material_id if kind == "back"
                             else previous.parameters.material_id) if previous else None
        if (str(cid) in old and previous and material == previous_material
                and old[str(cid)].material_id is not None):
            material = old[str(cid)].material_id
        parts.append(Component(
            id=cid, type=kind, name=key, outline_mm=[(0, 0), (width, 0),
                                                   (width, height), (0, height)],
            thickness_mm=thickness, position_mm=origin, rotation_rad=rotation,
            material_id=material,
        ))

    # Local XY panel extrusion along Z; rotations place boards in the cabinet frame.
    panel("left", "side", d, h, t, (t, 0, 0), (0, -pi / 2, 0))
    panel("right", "side", d, h, t, (w, 0, 0), (0, -pi / 2, 0))
    panel("bottom", "horizontal", w - 2*t, d, t, (t, t, 0), (pi / 2, 0, 0))
    panel("top", "horizontal", w - 2*t, d, t, (t, h, 0), (pi / 2, 0, 0))
    panel("back", "back", w, h, back, (0, 0, 0), material=p.back_material_id)
    for i in range(p.shelves):
        y = t + (h - 2*t) * (i + 1) / (p.shelves + 1)
        panel(f"shelf_{i+1}", "shelf", w - 2*t, d - back, t,
              (t, y, back), (pi / 2, 0, 0))
    for i in range(p.doors):
        door_w = (w - (p.doors + 1)*2) / p.doors
        panel(f"door_{i+1}", "door", door_w, h - 4, t,
              (2 + i*(door_w + 2), 2, d))
    from app.domain.templates import finish
    return Furniture(id=UUID(furniture_id), parameters=p, position_mm=position,
                     components=finish(furniture_id, p, parts))


def validate(snapshot: Snapshot, rules: dict, materials: dict, catalog: dict | None = None) -> dict:
    """Apply configured template limits and room/cabinet constraints. The room is a polygon and
    furniture may turn about the vertical axis, so placement checks use oriented footprints.
    ``catalog`` ({"accessories": {id: ...}, "component_types": {key: ...}}) checks bought parts."""
    issues = []

    def issue(code, message, target=None, severity="error"):
        issues.append({"code": code, "message": message,
                       "component_id": target, "severity": severity})

    boxes = []
    for f in snapshot.furniture:
        p = f.parameters
        target = str(f.id)
        template = TEMPLATES[f.type]
        for axis, (low, high) in limits(f.type, rules).items():
            value = getattr(p, axis + "_mm")
            if not low <= value <= high:
                issue("DIMENSION_LIMIT", f"{axis}: {value} mm is outside configured limits "
                      f"({low}-{high} mm for {template['name']})", target)
        for option in ("shelves", "doors", "drawers"):
            low, high = template[option]
            if not low <= getattr(p, option) <= high:
                issue("TEMPLATE_OPTION", f"{template['name']}: {option} must be between "
                      f"{low} and {high}", target)
        if p.rounded_end and f.type not in ROUNDABLE:
            issue("TEMPLATE_OPTION", f"{template['name']}: a rounded end is not available", target)
        if f.rotation_rad[0] or f.rotation_rad[2]:
            issue("UNSUPPORTED_ROTATION", "Furniture can only turn about the vertical axis", target)
        if f.type == "kitchen":
            for message in kitchen_issues(p):
                issue("TEMPLATE_RULE", message, target)
            for message in kitchen_warnings(p):
                issue("KITCHEN_LAYOUT", message, target, severity="warning")
        elif p.modules or p.worktop_material_id:
            issue("TEMPLATE_OPTION", f"{template['name']}: modules are for kitchens only", target)
        # Shelf and drawer rules of the bedroom templates; kitchen units are checked above.
        if f.type != "kitchen":
            bay_count = bays(f.type, p.width_mm)
            span = (p.width_mm - 2*BOARD - (bay_count - 1)*BOARD) / bay_count
            if p.shelves and span > rules["max_shelf_span_mm"]:
                issue("SHELF_SPAN", "Shelf span exceeds the configured construction rule", target)
            if p.shelves and (shelf_zone_top(p) - BOARD) / (p.shelves + 1) < rules["min_compartment_height_mm"]:
                issue("COMPARTMENT_HEIGHT", "Too many shelves for the available height", target)
            elif f.type == "wardrobe" and (p.height_mm - 36) < rules["min_compartment_height_mm"]:
                issue("COMPARTMENT_HEIGHT", "Too many shelves for the available height", target)
            if p.drawers:
                zone = drawer_zone(p)
                if zone < p.height_mm and p.height_mm - zone < 200:
                    issue("DRAWER_HEIGHT", f"{p.drawers} drawers of {DRAWER_FRONT_MM} mm leave too "
                          "little height for the doors or shelves below", target)
                if zone / p.drawers < 100:
                    issue("DRAWER_HEIGHT", "Drawer fronts would be lower than 100 mm", target)
        x, y, z = f.position_mm
        fw, fh, fd = footprint(f)
        rot = f.rotation_rad[1]
        plan = footprint_rect(fw, fd, f.position_mm, rot, inset=EPS)
        clearance = (local_rect(EPS, fd, fw - EPS, fd + rules["door_clearance_mm"] - EPS,
                                f.position_mm, rot)
                     if f.type == "kitchen" or p.doors or p.drawers else None)
        if y < 0 or (not snapshot.room and min(x, z) < 0):
            issue("NEGATIVE_POSITION", "Furniture must remain inside room coordinates", target)
        if snapshot.room:
            r = snapshot.room
            room_plan = r.polygon()
            if not convex_inside(plan, room_plan) or y + fh > r.height_mm:
                issue("ROOM_BOUNDS", "Furniture does not fit in the confirmed space", target)
            if clearance and not convex_inside(clearance, room_plan):
                issue("DOOR_CLEARANCE", "Insufficient configured clearance in front of doors", target)
            room_walls = r.walls()
            for o in r.openings:
                wall = room_walls[o.wall_index]
                keep_out = opening_zone(wall, o.offset_mm, o.width_mm,
                                        o.width_mm if o.type == "door" else 300)
                if not convex_overlap(plan, keep_out):
                    continue
                if o.type == "door":
                    issue("BLOCKS_DOOR", "Furniture blocks the room door", target)
                elif y + fh > (o.sill_mm if o.sill_mm is not None else 900):
                    issue("COVERS_WINDOW", "Furniture covers the window", target)
        for other, other_id, (oy0, oy1), other_clearance in boxes:
            if convex_overlap(plan, other) and y < oy1 and y + fh > oy0:
                issue("COLLISION", f"Furniture overlaps {other_id}", target)
            if clearance and convex_overlap(clearance, other):
                issue("DOOR_CLEARANCE", f"Doors would hit {other_id}", target)
            if other_clearance and convex_overlap(other_clearance, plan):
                issue("DOOR_CLEARANCE", f"Blocks the doors of {other_id}", target)
        boxes.append((plan, target, (y, y + fh), clearance))
        for c in f.components:
            if c.kind == "board":
                mat = materials.get(str(c.material_id))
                if mat is None:
                    issue("UNKNOWN_MATERIAL", "Material not found in authorized catalog", str(c.id))
                elif float(mat["thickness_mm"]) != c.thickness_mm:
                    issue("MATERIAL_THICKNESS", "Material thickness is incompatible with panel",
                          str(c.id))
            elif catalog is not None and c.catalog_ref and not part_entry(catalog, c.catalog_ref):
                issue("UNKNOWN_PART", "Part not found in the active catalog", str(c.id))
            if c.corner_radii_mm:
                xs, ys = [q[0] for q in c.outline_mm], [q[1] for q in c.outline_mm]
                if max(c.corner_radii_mm) > min(max(xs) - min(xs), max(ys) - min(ys)) / 2:
                    issue("CORNER_RADIUS", "Corner radius is larger than half the panel", str(c.id))
            if any(v < 0 for point in c.outline_mm for v in point):
                issue("INVALID_PANEL", "Panel outline cannot have negative dimensions", str(c.id))
            if (max(p[0] for p in c.outline_mm) <= min(p[0] for p in c.outline_mm)
                    or max(p[1] for p in c.outline_mm) <= min(p[1] for p in c.outline_mm)):
                issue("EMPTY_PANEL", "Panel must have positive width and height", str(c.id))
    if snapshot.room and snapshot.room.measurements_status != "confirmed":
        issue("UNCONFIRMED_ROOM", "Room measurements require confirmation", severity="warning")
    errors = any(i["severity"] == "error" for i in issues)
    return {"status": "invalid" if errors else "valid", "issues": issues,
            "rules_snapshot": rules}


def derive_bom(snapshot: Snapshot) -> list[dict]:
    """One BOM row per board cut from sheet material; never infer quantities from chat.
    Bought parts are listed by derive_parts, appliances are the client's and not listed."""
    return [{"component_ref": str(c.id), "material_id": str(c.material_id), "quantity": 1,
             "geometry": {"width_mm": c.outline_mm[1][0], "height_mm": c.outline_mm[2][1],
                          "thickness_mm": c.thickness_mm},
             "specifications": {"name": c.name, "type": c.type,
                                "edge_banding": c.edge_banding, "drillings": c.drillings,
                                **({"corner_radii_mm": c.corner_radii_mm}
                                   if any(c.corner_radii_mm) else {})}}
            for f in snapshot.furniture for c in f.components if c.kind == "board"]


def part_entry(catalog: dict, ref: str) -> dict | None:
    return catalog.get("accessories", {}).get(ref) or catalog.get("component_types", {}).get(ref)


def derive_parts(snapshot: Snapshot) -> list[dict]:
    """Bought parts grouped by catalog reference: pieces and glass/mirror area."""
    lines: dict[str, dict] = {}
    for f in snapshot.furniture:
        for c in f.components:
            if c.kind in ("board", "appliance") or not c.catalog_ref:
                continue
            xs, ys = [q[0] for q in c.outline_mm], [q[1] for q in c.outline_mm]
            area = (max(xs) - min(xs)) * (max(ys) - min(ys)) / 1e6
            line = lines.setdefault(c.catalog_ref, {"catalog_ref": c.catalog_ref, "kind": c.kind,
                                                   "pieces": 0, "area_m2": 0.0,
                                                   "component_refs": []})
            line["pieces"] += 1
            line["area_m2"] = round(line["area_m2"] + area, 4)
            line["component_refs"].append(str(c.id))
    return list(lines.values())


def rounded_corner_count(snapshot: Snapshot) -> int:
    return sum(1 for f in snapshot.furniture for c in f.components
               for r in c.corner_radii_mm if r > 0)


def price_parts(parts: list[dict], catalog: dict) -> list[dict]:
    """Freeze the catalog price of every bought part; unknown prices stay None (missing)."""
    priced = []
    for line in parts:
        entry = part_entry(catalog, line["catalog_ref"]) or {}
        unit = entry.get("unit", "piece")
        quantity = line["area_m2"] if unit == "m2" else line["pieces"]
        price = entry.get("price_minor")
        priced.append({**line, "name": entry.get("name", line["catalog_ref"]),
                       "article_code": entry.get("article_code") or entry.get("key"), "unit": unit,
                       "quantity": quantity, "unit_price_minor": price,
                       "total_minor": (money(Decimal(str(quantity)) * Decimal(str(price)))
                                       if price is not None else None)})
    return priced


def nest(items: list[dict], materials: dict, kerf=4, margin=10) -> dict:
    """Heuristic rectangular packing; grain-required sheets conservatively forbid rotation."""
    groups = defaultdict(list)
    for item in items:
        groups[item["material_id"]].append(item)
    sheets, placements = [], []
    used_area = Decimal(0)
    total_area = Decimal(0)
    for material_id, group in groups.items():
        mat = materials[material_id]
        sw, sh = float(mat["sheet_width_mm"]), float(mat["sheet_length_mm"])
        # Decimal prevents fractional dimensions being truncated by the packing engine.
        packer = newPacker(pack_algo=MaxRectsBssf, rotation=not mat["grain_required"])
        instances = {}
        for item in group:
            for instance in range(item["quantity"]):
                key = (item["id"], instance + 1)
                g = item["geometry"]
                w, h = Decimal(str(g["width_mm"])), Decimal(str(g["height_mm"]))
                instances[key] = (w, h)
                packer.add_rect(w + kerf, h + kerf, rid=key)
                used_area += w*h
        packer.add_bin(Decimal(str(sw-2*margin+kerf)),
                       Decimal(str(sh-2*margin+kerf)), count=len(instances))
        packer.pack()
        if len(packer.rect_list()) != len(instances):
            raise ValueError(f"Panels cannot fit sheet constraints for {material_id}")
        offset = len(sheets)
        for _ in packer:
            sheets.append({"material_id": material_id, "width_mm": sw, "length_mm": sh})
            total_area += Decimal(str(sw))*Decimal(str(sh))
        for bin_id, x, y, w, h, key in packer.rect_list():
            original_w, _ = instances[key]
            placements.append({"sheet_index": offset+bin_id, "bom_item_id": key[0],
                               "instance_number": key[1],
                               "position_mm": [float(x+margin), float(y+margin)],
                               "rotation_rad": 0 if w-kerf == original_w else pi/2})
    return {"sheets": sheets, "placements": placements,
            "utilization": float(used_area/total_area) if total_area else 0,
            "parameters": {"kerf_mm": kerf, "margin_mm": margin,
                           "guillotine_verified": False, "globally_optimal": False}}


def money(value: Decimal) -> int:
    return int(value.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def calculate_price(nesting: dict, offers: dict, panel_count: int,
                    assessment: dict, policy: dict, requirements: dict,
                    parts: list[dict] = (), rounded_corners: int = 0) -> dict:
    """Calculate costs once, then apply one markup and configured taxes. ``parts`` are bought
    parts already priced by price_parts; ``rounded_corners`` are charged per corner."""
    missing = list(assessment.get("missing_data", []))

    def rate(value) -> Decimal:
        # Admin-configured rates may arrive as int, float or numeric string.
        return Decimal(str(value))

    material_cost = money(sum((rate(offers[s["material_id"]]["price_minor"]) for s in nesting["sheets"]),
                              Decimal(0)))
    hours = sum((Decimal(str(e["person_hours"])) for e in assessment["labor_estimates"]), Decimal(0))
    costs = {"materials": material_cost,
             "cutting": money(panel_count * rate(policy["cutting_per_panel_minor"])),
             "standard_assembly": money(panel_count * rate(policy["assembly_per_panel_minor"])),
             "exceptional_labor": money(hours * rate(policy["labor_hour_minor"]))}
    # Door hardware, edge treatment and packaging need explicit configured allowances.
    for key in ("hardware", "edge_banding", "packaging"):
        allowance = policy.get(f"{key}_per_panel_minor")
        if allowance is None:
            missing.append(key)
        else:
            costs[key] = money(panel_count * rate(allowance))
    if parts:
        unpriced = [p["catalog_ref"] for p in parts if p["total_minor"] is None]
        missing += [f"part:{ref}" for ref in unpriced]
        costs["accessories"] = sum(p["total_minor"] for p in parts if p["total_minor"] is not None)
    if rounded_corners:
        corner_rate = policy.get("rounded_corner_minor")
        if corner_rate is None:
            missing.append("rounded_corners")
        else:
            costs["rounded_corners"] = money(rounded_corners * rate(corner_rate))
    budget = requirements["budget"]
    for service in ("shipping", "installation"):
        if budget[f"includes_{service}"]:
            service_rate = policy.get(f"{service}_minor")
            if service_rate is None:
                missing.append(service)
            else:
                costs[service] = money(rate(service_rate))
    subtotal = money(Decimal(sum(costs.values())) * (1 + Decimal(str(policy["markup"]))))
    tax = money(Decimal(subtotal)*Decimal(str(policy["tax_rate"])))
    return {"cost_breakdown": costs, "missing_costs": missing,
            "subtotal_minor": subtotal if not missing else None,
            "tax_minor": tax if not missing else None,
            "total_minor": subtotal+tax if not missing else None,
            "status": "incomplete" if missing else "complete"}
