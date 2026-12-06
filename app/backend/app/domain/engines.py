"""Deterministic panel geometry, feasibility, nesting and integer-money calculations."""

from collections import Counter, defaultdict
from decimal import Decimal, ROUND_HALF_UP
from math import pi
from uuid import UUID, uuid5

from rectpack import MaxRectsBssf, newPacker

from app.domain.geometry import (
    EPS, convex_inside, convex_overlap, distance_to_outline, footprint_rect, local_rect,
    opening_zone, point_in_polygon,
)
from app.domain.schemas import Component, Furniture, Snapshot, WardrobeParameters
from app.domain.templates import (
    DRAWER_FRONT_MM, ROUNDABLE, TEMPLATES, T as BOARD, column_issues, columns, component_box,
    corner_blinds,
    custom_part_id, default_material, drawer_zone, footprint, kitchen_issues, kitchen_warnings,
    limits, modular_issues, shelf_zone_top,
)


def wardrobe(parameters: WardrobeParameters, furniture_id: str, position=(0, 0, 0),
             previous: Furniture | None = None, catalog: dict | None = None) -> Furniture:
    """Regenerate dependent panels, preserving IDs and per-panel material overrides."""
    p = parameters
    w, h, d = p.width_mm, p.height_mm, p.depth_mm
    t, back = 18, 3  # Supported template is explicitly tied to 18 mm / 3 mm materials.
    parts = []
    old = {str(c.id): c for c in previous.components} if previous else {}

    def panel(key, kind, width, height, thickness, origin, rotation=(0, 0, 0), material=None):
        cid = uuid5(UUID(furniture_id), key)
        explicit = material is not None
        material = material or default_material(p, key, kind, kind == "back")
        previous_material = (None if explicit or not previous
                             else default_material(previous.parameters, key, kind, kind == "back"))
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
    panel("back", "back", w, h, back, (0, 0, 0))
    cols = columns("wardrobe", p)
    for k in range(1, len(cols)):
        x0, width, _ = cols[k - 1]
        panel(f"divider_{k}", "divider", d - back, h - 2*t, t, (x0 + width + t, t, back),
              (0, -pi / 2, 0))
    for b, (x0, width, shelves) in enumerate(cols):
        for i in range(shelves):
            y = t + (h - 2*t) * (i + 1) / (shelves + 1)
            key = f"shelf_{i+1}" if len(cols) == 1 else f"shelf_{b+1}_{i+1}"
            panel(key, "shelf", width, d - back, t, (x0, y, back), (pi / 2, 0, 0))
    for i in range(p.doors):
        door_w = (w - (p.doors + 1)*2) / p.doors
        panel(f"door_{i+1}", "door", door_w, h - 4, t,
              (2 + i*(door_w + 2), 2, d))
    from app.domain.templates import finish
    return Furniture(id=UUID(furniture_id), parameters=p, position_mm=position,
                     components=finish(furniture_id, p, parts, catalog))


def bounds_detail(plan, room_plan, top_mm: float, ceiling_mm: float) -> str:
    """Why a piece does not fit, in numbers the designer (or the agent) can act on:
    which plan corners lie outside the walls and by how much, or how far above the ceiling."""
    notes = []
    for x, z in plan:
        if not point_in_polygon((x, z), room_plan):
            out = distance_to_outline((x, z), room_plan)
            if out > EPS:
                notes.append(f"corner at x={x:.0f}, z={z:.0f} mm is {out:.0f} mm outside the walls")
    if top_mm > ceiling_mm:
        notes.append(f"top at {top_mm:.0f} mm is above the {ceiling_mm:.0f} mm ceiling")
    if not notes:
        notes.append("a room corner or wall cuts into the footprint")
    room = ", ".join(f"({x:.0f}, {z:.0f})" for x, z in room_plan)
    return f": {'; '.join(notes)}. Room outline (x, z mm): {room}. Move or shrink the piece."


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
            for message in kitchen_issues(p, catalog):
                issue("TEMPLATE_RULE", message, target)
            for message in kitchen_warnings(p, catalog):
                issue("KITCHEN_LAYOUT", message, target, severity="warning")
        elif f.type == "modular":
            for message in modular_issues(p, catalog):
                issue("TEMPLATE_RULE", message, target)
        elif p.modules or p.worktop_material_id:
            issue("TEMPLATE_OPTION", f"{template['name']}: modules are for kitchens and modular "
                  "systems only", target)
        if (p.island or p.overhang_mm) and f.type != "kitchen":
            issue("TEMPLATE_OPTION", f"{template['name']}: island is for kitchens only", target)
        # Shelf and drawer rules of the bedroom templates; kitchen units are checked above.
        for message in column_issues(f.type, p):
            issue("TEMPLATE_OPTION", message, target)
        if f.type not in ("kitchen", "custom", "modular"):
            cols = columns(f.type, p)
            shelf_high = template["shelves"][1]
            if p.column_shelves and max(p.column_shelves) > shelf_high:
                issue("TEMPLATE_OPTION", f"{template['name']}: at most {shelf_high} shelves "
                      "in a column", target)
            if any(s and width > rules["max_shelf_span_mm"] for _, width, s in cols):
                issue("SHELF_SPAN", "Shelf span exceeds the configured construction rule", target)
            most = max(s for _, _, s in cols)
            if most and (shelf_zone_top(p) - BOARD) / (most + 1) < rules["min_compartment_height_mm"]:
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
        # a kitchen corner unit's blind strip has no door: the other run of the L stands there
        left, right = corner_blinds(p, catalog) if f.type == "kitchen" else (0.0, 0.0)
        clearance = (local_rect(EPS + left, fd, fw - EPS - right,
                                fd + rules["door_clearance_mm"] - EPS, f.position_mm, rot)
                     if f.type == "kitchen" or p.doors or p.drawers else None)
        if y < 0 or (not snapshot.room and min(x, z) < 0):
            issue("NEGATIVE_POSITION", "Furniture must remain inside room coordinates", target)
        if snapshot.room:
            r = snapshot.room
            room_plan = r.polygon()
            if not convex_inside(plan, room_plan) or y + fh > r.height_mm:
                issue("ROOM_BOUNDS", "Furniture does not fit in the confirmed space"
                      + bounds_detail(footprint_rect(fw, fd, f.position_mm, rot), room_plan,
                                      y + fh, r.height_mm), target)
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
        custom_ids = {str(custom_part_id(f.id, q.name)) for q in (*p.parts, *p.extra_parts)}
        for c in f.components:
            if c.kind == "board":
                mat = materials.get(str(c.material_id))
                if mat is None:
                    issue("UNKNOWN_MATERIAL", "Material not found in authorized catalog", str(c.id))
                elif float(mat["thickness_mm"]) != c.thickness_mm:
                    issue("MATERIAL_THICKNESS", "Material thickness is incompatible with panel",
                          str(c.id))
                elif (message := sheet_fit_issue(c, mat)) and str(c.id) not in custom_ids:
                    # Template boards too, or nesting fails later with no hint which panel. A
                    # warning: templates still draw some runs longer than a sheet (plinths,
                    # niches, island tops) and an error would refuse every such design candidate.
                    # Free parts get the blocking error from custom_part_issues.
                    issue("PART_TOO_LARGE", message, str(c.id), severity="warning")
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
        if p.parts or p.extra_parts:
            for code, message, ref in custom_part_issues(f, materials):
                issue(code, message, ref)
    if any(f.parameters.parts or f.parameters.extra_parts for f in snapshot.furniture):
        for material_id, needed, available in stock_shortfall(snapshot, materials):
            name = (materials.get(material_id) or {}).get("name", material_id)
            issue("STOCK_SHORT", f"The project needs {needed} sheets of {name}; only "
                  f"{available:g} in stock")
    if snapshot.room and snapshot.room.measurements_status != "confirmed":
        issue("UNCONFIRMED_ROOM", "Room measurements require confirmation", severity="warning")
    errors = any(i["severity"] == "error" for i in issues)
    return {"status": "invalid" if errors else "valid", "issues": issues,
            "rules_snapshot": rules}


TOUCH_MM = 1.0  # boxes this close count as touching (glued, screwed); deeper is an overlap


def fits_sheet(width: float, height: float, mat: dict, margin=10) -> bool:
    """A board fits when its long side fits the sheet's long side. With grain this is also the
    only way it may lie: a board's grain runs along its long side (shelves, niche boards, doors,
    sides), the sheet's along its length, as the templates assume (niches cut at 2700 mm)."""
    sw, sl = float(mat["sheet_width_mm"]) - 2*margin, float(mat["sheet_length_mm"]) - 2*margin
    return min(width, height) <= min(sw, sl) and max(width, height) <= max(sw, sl)


def sheet_fit_issue(c, mat: dict) -> str | None:
    """Why a board cannot be cut from one sheet of its material (with the grain kept), if not."""
    w, h = c.outline_mm[1][0], c.outline_mm[2][1]
    if fits_sheet(w, h, mat):
        return None
    grain = ", grain kept" if mat["grain_required"] else ""
    return (f"{c.name}: {w:g} x {h:g} mm does not fit on a {float(mat['sheet_width_mm']):g} x "
            f"{float(mat['sheet_length_mm']):g} mm sheet of {mat['name']}{grain}")


def custom_part_issues(f: Furniture, materials: dict) -> list[tuple[str, str, str]]:
    """Checks for the free parts of a piece: every board can be cut from a sheet of its
    material and that material is in stock; parts do not go into each other; and every part
    stands on the floor, directly or through parts it touches (the cheap stand-in for joints)."""
    p = f.parameters
    custom_ids = {str(custom_part_id(f.id, q.name)) for q in (*p.parts, *p.extra_parts)}
    out = []
    for c in f.components:
        if str(c.id) not in custom_ids or c.kind != "board":
            continue
        mat = materials.get(str(c.material_id))
        if not mat:
            continue  # UNKNOWN_MATERIAL is reported by validate
        if message := sheet_fit_issue(c, mat):
            out.append(("PART_TOO_LARGE", message, str(c.id)))
        stock = mat.get("stock_quantity")
        if stock is not None and stock <= 0:
            out.append(("OUT_OF_STOCK", f"{c.name}: {mat['name']} is out of stock", str(c.id)))
    boxes = [(c, *component_box(c)) for c in f.components]

    def gaps(a, b):
        (alo, ahi), (blo, bhi) = a, b
        return [min(ahi[i], bhi[i]) - max(alo[i], blo[i]) for i in range(3)]

    neighbours = {str(c.id): set() for c, _, _ in boxes}
    for i, (a, alo, ahi) in enumerate(boxes):
        for b, blo, bhi in boxes[i + 1:]:
            g = gaps((alo, ahi), (blo, bhi))
            if min(g) < -TOUCH_MM:
                continue
            if all(v > TOUCH_MM for v in g):
                if str(a.id) in custom_ids or str(b.id) in custom_ids:
                    out.append(("PARTS_OVERLAP", f"{a.name} and {b.name} go into each other",
                                str(a.id if str(a.id) in custom_ids else b.id)))
                continue
            if sum(v > TOUCH_MM for v in g) >= 2:  # face contact, not just an edge or a corner
                neighbours[str(a.id)].add(str(b.id))
                neighbours[str(b.id)].add(str(a.id))
    # Held by the floor, or by the wall behind it (the piece's back plane, z = 0).
    standing = {str(c.id) for c, lo, _ in boxes if lo[1] <= TOUCH_MM or lo[2] <= TOUCH_MM}
    queue = list(standing)
    while queue:
        for n in neighbours[queue.pop()] - standing:
            standing.add(n)
            queue.append(n)
    floating = [c for c, _, _ in boxes if str(c.id) not in standing]
    for c in floating:
        if str(c.id) in custom_ids:
            out.append(("FLOATING_PART", f"{c.name} does not touch the floor, the wall behind "
                        "the piece or any part held by them", str(c.id)))
    body = [c for c, _, _ in boxes if str(c.id) not in custom_ids]
    if p.lift_mm and body and not any(str(c.id) in standing for c in body):
        out.append(("FLOATING_PART", "The raised body does not rest on its legs or base parts",
                    str(f.id)))
    return out


def stock_shortfall(snapshot: Snapshot, materials: dict) -> list[tuple[str, int, float]]:
    """Materials whose sheets for the whole project (nested) exceed the declared stock."""
    items = [{**row, "id": row["component_ref"]} for row in derive_bom(snapshot)]
    try:
        packed = nest(items, materials)
    except (KeyError, ValueError):
        return []  # unknown materials or oversize boards are reported per part
    return sheets_over_stock(packed, {k: (v or {}).get("stock_quantity")
                                      for k, v in materials.items()})


def sheets_over_stock(packed: dict, stock: dict) -> list[tuple[str, int, float]]:
    short = []
    for material_id, needed in Counter(s["material_id"] for s in packed["sheets"]).items():
        available = stock.get(material_id)
        if available is not None and needed > available:
            short.append((material_id, needed, available))
    return short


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
    """Heuristic rectangular packing. On grain-required sheets every board lies with its long
    side along the sheet's length (see fits_sheet) and is not rotated further."""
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
        instances, names = {}, {}
        for item in group:
            for instance in range(item["quantity"]):
                key = (item["id"], instance + 1)
                g = item["geometry"]
                w, h = Decimal(str(g["width_mm"])), Decimal(str(g["height_mm"]))
                instances[key] = (w, h)
                names[key] = (item.get("specifications") or {}).get("name")
                if mat["grain_required"]:  # grain along the board's long side and the sheet's
                    packer.add_rect(min(w, h) + kerf, max(w, h) + kerf, rid=key)
                else:
                    packer.add_rect(w + kerf, h + kerf, rid=key)
                used_area += w*h
        packer.add_bin(Decimal(str(sw-2*margin+kerf)),
                       Decimal(str(sh-2*margin+kerf)), count=len(instances))
        packer.pack()
        if len(packer.rect_list()) != len(instances):
            key, (w, h) = next(((k, (float(a), float(b))) for k, (a, b) in instances.items()
                                if not fits_sheet(float(a), float(b), mat, margin)), (None, (0, 0)))
            size = f"{w:g} x {h:g} mm panel " if w else "Panels "
            name = f"{names[key]}: " if key and names[key] else ""
            raise ValueError(f"{name}{size}cannot fit sheet constraints: {sw:g} x {sh:g} mm "
                             f"sheet of {mat.get('name', material_id)}")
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
    # Only facts this code needs block the total (rates, part prices). The agent's missing_data
    # stays in its stored assessment as open questions: it kept listing installation logistics
    # (stairs, crew, lifting) for standard pieces, which left a priced design without a total
    # at random. Its doubts reach review through confidence / risk_level (finish_estimate).
    missing: list[str] = []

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
