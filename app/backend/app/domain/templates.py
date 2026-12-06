"""Parametric furniture templates for a whole bedroom.

Every template builds axis-aligned 18 mm boards (3 mm back/bottoms) in the furniture frame used by
the wardrobe: x along the width from the left side, y up from the floor, z from the back towards
the room; fronts (doors, drawer fronts) sit at z = depth and face +z. Component IDs are derived
from the furniture ID and a stable key, so regenerating a template keeps panel identities and
per-panel material overrides.

Limits below are the shop's template envelope. The wardrobe keeps the limits configured in the
active construction rules (database); the other templates use these defaults until the workshop
configures its own.
"""

from math import ceil, cos, pi, sin
from uuid import NAMESPACE_URL, UUID, uuid5

from app.domain.schemas import Component, CustomPart, Furniture, FurnitureParameters

T, BACK, GAP = 18, 3, 2          # board, back panel, front gap (mm)
DRAWER_FRONT_MM = 180            # one drawer row when drawers sit above doors or shelves
SLIDE_MM = 13                    # side clearance for one drawer runner
SIDE = (0, -pi / 2, 0)           # local x -> +z, thickness towards -x
FLAT = (pi / 2, 0, 0)            # local y -> +z, thickness downwards
GLASS_MM, MIRROR_MM = 4, 4       # ready-made glass door / mirror glued on a door
HANDLE = (12, 160, 32)           # bar handle drawn as a box: across, along, standing off the front
# Templates whose top is an applied (full width) board, so its open-end corner can be rounded.
ROUNDABLE = {"nightstand", "dresser", "desk", "bookcase", "tv_unit", "kitchen"}

# Kitchen geometry (mm): legs + plinth, base carcass, 38 mm worktop at 900; wall cabinets from
# 1450 up to the kitchen height, 320 deep. Base carcasses sit 50 mm behind the worktop edge.
PLINTH, BASE_TOP, WORKTOP_MM, UPPER_Y, UPPER_D = 100, 900, 38, 1450, 320
OPEN_SHELF_D, OVEN_TOWER_Y = 280, 800   # open wall shelves; oven bottom in a tall oven tower
NICHE_H = 300                            # open niche under the wall cabinets (upper "niche")
WORKTOP_SLAB_MM = 620                    # deepest worktop cut from one slab (640 mm, 10 mm margins)
# Placeholder sizes (w, h, d) of the client's appliances, as in the component_types catalog.
APPLIANCES = {"fridge": (600, 1850, 600), "oven": (595, 595, 560), "hob": (590, 50, 510),
              "dishwasher": (600, 820, 560), "sink": (780, 180, 480), "hood": (600, 350, 480),
              "microwave": (595, 380, 400)}
LEG = ("leg_100", 40, 100, 40)
CORNER_FILLER_MM = 50            # gap kept between a corner unit's door and the other run's fronts
FRONT_KINDS = {"door", "drawer_front", "filler"}
# Hanging rail of a wardrobe segment: the catalog accessory seed.py writes (rail_oval_chrome).
RAIL_REF = uuid5(NAMESPACE_URL, "furniture-demo:accessory:rail_oval_chrome")

# Kitchen unit types. The source the shop edits is the catalog (component_types with role
# "kitchen_module", properties as below); seed.py writes these rows and they stand in only when
# a catalog has none. ``recipe`` says how the unit is built (KITCHEN_RECIPES), ``kind`` whether it
# carries the worktop (base) or goes floor to top (tall); widths are the inside-out unit width.
KITCHEN_RECIPES = {"doors", "drawers", "sink", "dishwasher", "oven", "hob", "corner", "fridge",
                   "pantry", "oven_tower"}
KITCHEN_MODULES: dict[str, dict] = {
    "base_doors": {"name": "Corp jos cu uși", "kind": "base", "recipe": "doors",
                   "min_width_mm": 300, "max_width_mm": 1200, "width_mm": 600},
    "base_drawers": {"name": "Corp jos cu sertare", "kind": "base", "recipe": "drawers",
                     "drawers": 3, "min_width_mm": 300, "max_width_mm": 1200, "width_mm": 600},
    "sink_base": {"name": "Corp chiuvetă", "kind": "base", "recipe": "sink", "appliances": ["sink"],
                  "min_width_mm": 600, "max_width_mm": 1200, "width_mm": 800},
    "dishwasher": {"name": "Mașină de spălat vase", "kind": "base", "recipe": "dishwasher",
                   "appliances": ["dishwasher"], "widths_mm": [450, 600], "width_mm": 600},
    "oven_base": {"name": "Corp cuptor", "kind": "base", "recipe": "oven", "appliances": ["oven"],
                  "min_width_mm": 600, "max_width_mm": 900, "width_mm": 600},
    "hob_base": {"name": "Corp plită", "kind": "base", "recipe": "hob", "appliances": ["hob"],
                 "drawers": 3, "min_width_mm": 600, "max_width_mm": 1200, "width_mm": 600},
    "corner_base": {"name": "Corp de colț (bucătărie în L)", "kind": "base", "recipe": "corner",
                    "min_width_mm": 900, "max_width_mm": 1200, "width_mm": 1000,
                    "note": "first or last unit of a run, at the corner; its corner side is a "
                            "blind panel (worktop depth + 50 mm) behind the other run"},
    "fridge_tall": {"name": "Coloană frigider", "kind": "tall", "recipe": "fridge",
                    "appliances": ["fridge"], "min_width_mm": 640, "max_width_mm": 900,
                    "width_mm": 650},
    "tall_pantry": {"name": "Coloană cămară", "kind": "tall", "recipe": "pantry",
                    "min_width_mm": 300, "max_width_mm": 900, "width_mm": 600},
    "oven_tower": {"name": "Coloană cuptor și microunde", "kind": "tall", "recipe": "oven_tower",
                   "appliances": ["oven", "microwave"], "min_width_mm": 600, "max_width_mm": 650,
                   "width_mm": 600, "min_height_mm": 2000,
                   "note": "oven at eye level with the microwave above, two drawers below"},
}


def corner_blinds(p: FurnitureParameters, catalog: dict | None = None) -> tuple[float, float]:
    """Blind widths (left, right) of a kitchen run's corner units: the strip that the other run of
    an L stands in front of. It has no door, so it needs no free space in front of it."""
    mods = p.modules or []
    if not mods:
        return 0.0, 0.0
    specs = kitchen_modules(catalog)
    def blind(m) -> float:
        if (specs.get(m.type) or {}).get("recipe") != "corner":
            return 0.0
        return float(min(m.width_mm - 250, p.depth_mm + CORNER_FILLER_MM))
    left = blind(mods[0]) if len(mods) > 1 else 0.0
    return left, blind(mods[-1])


def kitchen_modules(catalog: dict | None) -> dict[str, dict]:
    """Kitchen unit types: the catalog's when it has any, else the built-in defaults."""
    rows = [r for r in ((catalog or {}).get("component_types") or {}).values()
            if r.get("role") == "kitchen_module"]
    if not rows:
        return KITCHEN_MODULES
    out = {}
    for r in rows:
        key = (r.get("properties") or {}).get("module") or r["key"]
        props = {**KITCHEN_MODULES.get(key, {}), **(r.get("properties") or {})}
        if props.get("recipe") in KITCHEN_RECIPES and props.get("kind") in ("base", "tall"):
            out[key] = {**props, "name": r["name"]}
    return out


def appliance_size(catalog: dict | None, key: str) -> tuple[float, float, float]:
    """Placeholder size of a client's appliance, from the catalog's component types."""
    row = ((catalog or {}).get("component_types") or {}).get(key)
    if row:
        return (float(row["width_mm"]), float(row["height_mm"]), float(row["depth_mm"]))
    return APPLIANCES.get(key, (595, 380, 400))

TEMPLATES: dict[str, dict] = {
    "wardrobe": {"name": "Dulap", "limits": None, "shelves": (0, 30), "doors": (0, 8),
                 "drawers": (0, 0), "defaults": {"width_mm": 1000, "height_mm": 2200,
                                                 "depth_mm": 600, "shelves": 3, "doors": 2}},
    "bed": {"name": "Pat", "limits": {"width": (936, 2036), "height": (800, 1300),
                                      "depth": (1936, 2236)},
            "shelves": (0, 0), "doors": (0, 0), "drawers": (0, 0),
            "defaults": {"width_mm": 1636, "height_mm": 1000, "depth_mm": 2036},
            "note": "width/depth are the outer frame: mattress + 36 mm (160x200 -> 1636x2036); "
                    "height is the headboard; slats and mattress are not panels"},
    "nightstand": {"name": "Noptieră", "limits": {"width": (350, 700), "height": (400, 750),
                                                  "depth": (300, 500)},
                   "shelves": (0, 1), "doors": (0, 1), "drawers": (0, 3),
                   "defaults": {"width_mm": 450, "height_mm": 550, "depth_mm": 400, "drawers": 2}},
    "dresser": {"name": "Comodă", "limits": {"width": (600, 1200), "height": (600, 1300),
                                             "depth": (350, 600)},
                "shelves": (0, 0), "doors": (0, 0), "drawers": (2, 8),
                "defaults": {"width_mm": 1000, "height_mm": 900, "depth_mm": 500, "drawers": 4}},
    "desk": {"name": "Birou", "limits": {"width": (800, 1800), "height": (720, 780),
                                         "depth": (500, 800)},
             "shelves": (0, 0), "doors": (0, 0), "drawers": (0, 0),
             "defaults": {"width_mm": 1200, "height_mm": 750, "depth_mm": 600}},
    "bookcase": {"name": "Bibliotecă", "limits": {"width": (400, 2000), "height": (800, 2400),
                                                  "depth": (250, 450)},
                 "shelves": (1, 10), "doors": (0, 4), "drawers": (0, 0),
                 "defaults": {"width_mm": 800, "height_mm": 2000, "depth_mm": 350, "shelves": 5}},
    "kitchen": {"name": "Bucătărie", "limits": {"width": (600, 6000), "height": (2000, 2600),
                                                "depth": (550, 620)},
                "shelves": (0, 30), "doors": (0, 8), "drawers": (0, 8),
                "defaults": {"width_mm": 2400, "height_mm": 2200, "depth_mm": 600,
                             "shelves": 0, "doors": 0, "drawers": 0,
                             "modules": [{"type": "fridge_tall", "width_mm": 650},
                                         {"type": "base_drawers", "width_mm": 450, "upper": "cabinet"},
                                         {"type": "hob_base", "width_mm": 600, "upper": "hood"},
                                         {"type": "sink_base", "width_mm": 700, "upper": "cabinet"}]},
                "note": "one run on one wall, units left to right in parameters.modules (types: "
                        "get_catalog component_types role kitchen_module, properties.module); "
                        "width_mm must equal the sum of the module widths; depth is the worktop "
                        "depth; height is the top of the wall cabinets and tall units; upper: "
                        "none|cabinet|niche|shelves|hood; island true + overhang_mm for an "
                        "island; shelves/doors/drawers are ignored (each unit has its own); "
                        "worktop_material_id: a 38 mm countertop material from get_catalog"},
    "custom": {"name": "Corp la comandă", "limits": {"width": (100, 4000), "height": (20, 2800),
                                                     "depth": (100, 4000)},
               "shelves": (0, 0), "doors": (0, 0), "drawers": (0, 0),
               "defaults": {"width_mm": 1600, "height_mm": 750, "depth_mm": 800,
                            "shelves": 0, "doors": 0, "drawers": 0},
               "note": "a free piece made of parameters.parts (boxes in the piece's own frame: "
                       "x width to the right, y up, z from the back to the front, position = "
                       "left-bottom-back corner); width/height/depth are computed from the parts; "
                       "a board's thinnest side must equal its material thickness and it must "
                       "fit on a sheet of that material in stock; every part must touch another "
                       "part or the floor"},
    "modular": {"name": "Sistem modular", "limits": {"width": (300, 8000), "height": (200, 2600),
                                                     "depth": (250, 650)},
                "shelves": (0, 30), "doors": (0, 8), "drawers": (0, 8),
                "defaults": {"width_mm": 2400, "height_mm": 2400, "depth_mm": 600, "shelves": 0,
                             "doors": 0, "drawers": 0, "family": "dressing_modular",
                             "modules": [{"type": "dressing_left", "width_mm": 600},
                                         {"type": "dressing_middle_haine", "width_mm": 900},
                                         {"type": "dressing_right", "width_mm": 900}]},
                "note": "segments that continue each other, one family from get_catalog "
                        "(component_types role modular_family / modular_segment): parameters."
                        "family, parameters.modules = [{type: segment key, width_mm}] left to "
                        "right: a left end, middles, a right end; a corner segment replaces an "
                        "end to turn onto the next wall (that run starts depth + 50 mm from the "
                        "corner); width_mm = sum of the segments; height/depth/lift_mm from the "
                        "family; shelves/doors/drawers are per segment"},
    "tv_unit": {"name": "Comodă TV", "limits": {"width": (1000, 2400), "height": (350, 700),
                                                "depth": (350, 550)},
                "shelves": (0, 1), "doors": (0, 4), "drawers": (0, 0),
                "defaults": {"width_mm": 1600, "height_mm": 500, "depth_mm": 400,
                             "shelves": 1, "doors": 2}},
}


def limits(furniture_type: str, rules: dict) -> dict[str, tuple[float, float]]:
    fixed = TEMPLATES[furniture_type]["limits"]
    if fixed:
        return fixed
    return {axis: (rules[f"min_{axis}_mm"], rules[f"max_{axis}_mm"])
            for axis in ("width", "height", "depth")}


def template_specs(rules: dict) -> dict:
    """What the design agent (and the client form) may choose, per template."""
    columns_note = ("columns: vertical dividers split the body into columns (1-12, each at least "
                    f"{MIN_COLUMN_MM} mm inside); column_shelves: shelves per column left to "
                    "right (may differ, 0 = an open tall column); column_widths_mm: relative "
                    "column widths (e.g. [1, 2, 1] = a wider middle column)")
    return {kind: {"name": t["name"], "limits_mm": limits(kind, rules),
                   "shelves": t["shelves"], "doors": t["doors"], "drawers": t["drawers"],
                   "defaults": t["defaults"],
                   **({"columns": columns_note} if kind in COLUMN_TYPES else {}),
                   **({"note": t["note"]} if "note" in t else {})}
            for kind, t in TEMPLATES.items()}


def bays(furniture_type: str, width: float) -> int:
    """Open shelving wider than one shelf span gets vertical dividers."""
    if furniture_type not in ("bookcase", "tv_unit"):
        return 1
    return max(1, ceil((width - 2 * T) / 1000))


# Templates whose body may be split into columns by vertical dividers (parameters.columns).
COLUMN_TYPES = {"bookcase", "tv_unit", "wardrobe"}
MIN_COLUMN_MM = 150   # narrowest compartment between two boards


def column_count(furniture_type: str, p: FurnitureParameters) -> int:
    if furniture_type in COLUMN_TYPES and (p.columns or p.column_shelves or p.column_widths_mm):
        return p.columns or len(p.column_shelves) or len(p.column_widths_mm)
    return bays(furniture_type, p.width_mm)


def columns(furniture_type: str, p: FurnitureParameters) -> list[tuple[float, float, int]]:
    """Compartments left to right as (inner x, inner width, shelves). Given widths are relative:
    they are scaled so the columns and the dividers between them fill the inner width."""
    n = column_count(furniture_type, p)
    free = p.width_mm - 2*T - (n - 1)*T
    given = list(p.column_widths_mm) if len(p.column_widths_mm) == n else [1.0] * n
    scale = free / sum(given)
    out, x = [], float(T)
    for k in range(n):
        width = given[k] * scale
        shelves = p.column_shelves[k] if k < len(p.column_shelves) else p.shelves
        out.append((x, width, shelves))
        x += width + T
    return out


def column_issues(furniture_type: str, p: FurnitureParameters) -> list[str]:
    """Why the requested columns cannot be built (empty when they can)."""
    asked = p.columns or p.column_shelves or p.column_widths_mm
    if not asked:
        return []
    if furniture_type not in COLUMN_TYPES:
        return [f"{TEMPLATES[furniture_type]['name']}: columns are only for bookcase, tv_unit "
                "and wardrobe"]
    n = column_count(furniture_type, p)
    out = []
    for name, values in (("column_shelves", p.column_shelves), ("column_widths_mm", p.column_widths_mm)):
        if values and len(values) != n:
            out.append(f"{name} has {len(values)} values for {n} columns")
    narrow = min(width for _, width, _ in columns(furniture_type, p))
    if narrow < MIN_COLUMN_MM:
        out.append(f"A column would be {narrow:.0f} mm wide; at least {MIN_COLUMN_MM} mm "
                   "between boards (fewer columns or a wider piece)")
    return out


def has_front(furniture_type: str, p: FurnitureParameters) -> bool:
    if furniture_type == "kitchen":
        return True
    return furniture_type == "wardrobe" or bool(p.doors or p.drawers)


def drawer_zone(p: FurnitureParameters) -> float:
    """Height taken by drawers: the whole carcass, or the top rows above doors/shelves."""
    if not p.drawers:
        return 0
    if not p.doors and not p.shelves:
        return p.height_mm
    return p.drawers * DRAWER_FRONT_MM


def shelf_zone_top(p: FurnitureParameters) -> float:
    """Inner top of the space for shelves (below the drawer separator, if any)."""
    zone = drawer_zone(p)
    return p.height_mm - T - (zone if zone and zone < p.height_mm else 0)


def default_material(p: FurnitureParameters, key: str, kind: str, back: bool):
    """The board a panel takes from the parameters: the back board, the fronts' board (doors,
    drawer fronts, fillers; the wall cabinets' own on a kitchen) or the body's."""
    if back:
        return p.back_material_id
    if ("_niche" in key or "_open_shelf" in key) and p.accent_material_id:
        return p.accent_material_id
    upper = "_upper" in key or "_open_shelf" in key
    if upper and p.upper_front_material_id and (kind in FRONT_KINDS or "_open_shelf" in key):
        return p.upper_front_material_id
    if kind in FRONT_KINDS and p.front_material_id:
        return p.front_material_id
    return p.material_id


def _factory(p: FurnitureParameters, furniture_id: str, previous: Furniture | None, parts: list):
    old = {str(c.id): c for c in previous.components} if previous else {}

    def panel(key, kind, width, height, thickness, origin, rotation=(0, 0, 0), back=False,
              radii=(), material=None):
        cid = uuid5(UUID(furniture_id), key)
        explicit = material is not None
        material = material or default_material(p, key, kind, back)
        previous_material = (None if explicit or not previous
                             else default_material(previous.parameters, key, kind, back))
        if (str(cid) in old and previous and material == previous_material
                and old[str(cid)].material_id is not None):
            material = old[str(cid)].material_id
        parts.append(Component(
            id=cid, type=kind, name=key,
            outline_mm=[(0, 0), (width, 0), (width, height), (0, height)],
            thickness_mm=thickness, position_mm=origin, rotation_rad=rotation,
            material_id=material, corner_radii_mm=list(radii)))
    return panel


def corner_radii(p: FurnitureParameters) -> list[float]:
    """Radii for a flat w x d top (outline corners: back-left, back-right, front-right,
    front-left); the rounded corner is the front one at the chosen open end."""
    if not p.rounded_end:
        return []
    radii = [0.0] * 4
    radii[2 if p.rounded_end.side == "right" else 3] = p.rounded_end.radius_mm
    return radii


def cabinet(furniture_type: str, p: FurnitureParameters, furniture_id: str, position,
            previous: Furniture | None) -> list[Component]:
    w, h, d = p.width_mm, p.height_mm, p.depth_mm
    parts: list[Component] = []
    panel = _factory(p, furniture_id, previous, parts)
    if p.rounded_end:
        # Applied top over the sides, so the rounded corner is the visible outer corner.
        panel("left", "side", d, h - T, T, (T, 0, 0), SIDE)
        panel("right", "side", d, h - T, T, (w, 0, 0), SIDE)
        panel("top", "top", w, d, T, (0, h, 0), FLAT, radii=corner_radii(p))
    else:
        panel("left", "side", d, h, T, (T, 0, 0), SIDE)
        panel("right", "side", d, h, T, (w, 0, 0), SIDE)
        panel("top", "horizontal", w - 2*T, d, T, (T, h, 0), FLAT)
    panel("bottom", "horizontal", w - 2*T, d, T, (T, T, 0), FLAT)
    panel("back", "back", w, h, BACK, (0, 0, 0), back=True)

    zone = drawer_zone(p)
    partial = bool(zone) and zone < h
    if partial:
        panel("separator", "horizontal", w - 2*T, d - BACK, T, (T, h - zone, BACK), FLAT)

    cols = columns(furniture_type, p)
    n = len(cols)
    divider_top = (h - zone - T) if partial else h - T
    for k in range(1, n):
        x0, width, _ = cols[k - 1]
        # a divider stands right of column k; SIDE puts its thickness towards -x
        panel(f"divider_{k}", "divider", d - BACK, divider_top - T, T,
              (x0 + width + T, T, BACK), SIDE)
    top = shelf_zone_top(p)
    for b, (x0, width, shelves) in enumerate(cols):
        for i in range(shelves):
            y = T + (top - T) * (i + 1) / (shelves + 1)
            key = f"shelf_{i+1}" if n == 1 else f"shelf_{b+1}_{i+1}"
            panel(key, "shelf", width, d - BACK, T, (x0, y, BACK), FLAT)

    door_top = h - zone if zone else h
    for i in range(p.doors):
        door_w = (w - (p.doors + 1)*GAP) / p.doors
        panel(f"door_{i+1}", "door", door_w, door_top - 2*GAP, T,
              (GAP + i*(door_w + GAP), GAP, d))

    if p.drawers:
        front_bottom = h - zone if partial else 0
        front_h = (zone - (p.drawers + 1)*GAP) / p.drawers
        inner_bottom = h - zone if partial else T
        slot = (h - T - inner_bottom) / p.drawers
        box_w = w - 2*T - 2*SLIDE_MM
        box_h = max(60.0, slot - 50)
        box_d = d - BACK - 30
        z0 = d - box_d
        x_in = T + SLIDE_MM
        for i in range(p.drawers):
            n_ = i + 1
            panel(f"drawer_{n_}", "drawer_front", w - 2*GAP, front_h, T,
                  (GAP, front_bottom + GAP + i*(front_h + GAP), d))
            y0 = inner_bottom + i*slot + 15
            panel(f"drawer_{n_}_left", "drawer_side", box_d, box_h, T, (x_in + T, y0, z0), SIDE)
            panel(f"drawer_{n_}_right", "drawer_side", box_d, box_h, T, (x_in + box_w, y0, z0), SIDE)
            panel(f"drawer_{n_}_back", "drawer_back", box_w - 2*T, box_h, T, (x_in + T, y0, z0))
            panel(f"drawer_{n_}_bottom", "drawer_bottom", box_w - 2*T, box_d - T, BACK,
                  (x_in + T, y0 + BACK, z0 + T), FLAT, back=True)
    return parts


def bed(p: FurnitureParameters, furniture_id: str, previous: Furniture | None) -> list[Component]:
    w, h, d = p.width_mm, p.height_mm, p.depth_mm
    rail_h = 320
    parts: list[Component] = []
    panel = _factory(p, furniture_id, previous, parts)
    panel("headboard", "headboard", w, h, T, (0, 0, 0))
    panel("footboard", "footboard", w, 450, T, (0, 0, d - T))
    panel("rail_left", "rail", d - 2*T, rail_h, T, (T, 0, T), SIDE)
    panel("rail_right", "rail", d - 2*T, rail_h, T, (w, 0, T), SIDE)
    panel("rail_center", "rail", d - 2*T, rail_h - 40, T, (w/2 + T/2, 0, T), SIDE)
    return parts


def desk(p: FurnitureParameters, furniture_id: str, previous: Furniture | None) -> list[Component]:
    w, h, d = p.width_mm, p.height_mm, p.depth_mm
    parts: list[Component] = []
    panel = _factory(p, furniture_id, previous, parts)
    panel("top", "top", w, d, T, (0, h, 0), FLAT, radii=corner_radii(p))
    panel("left", "side", d, h - T, T, (T, 0, 0), SIDE)
    panel("right", "side", d, h - T, T, (w, 0, 0), SIDE)
    panel("modesty", "back", w - 2*T, 350, T, (T, h - T - 350, 60))
    return parts


def kitchen(p: FurnitureParameters, furniture_id: str, previous: Furniture | None,
            catalog: dict | None = None) -> list[Component]:
    """A kitchen run built unit by unit from parameters.modules (left to right); unit types,
    appliance sizes and limits come from the catalog (kitchen_modules, appliance_size)."""
    h, depth = p.height_mm, p.depth_mm
    cd = depth - 50                       # carcass depth; fronts end 32 mm behind the worktop edge
    bh = BASE_TOP - WORKTOP_MM - PLINTH   # base carcass height
    defs = kitchen_modules(catalog)
    parts: list[Component] = []
    panel = _factory(p, furniture_id, previous, parts)
    fid = UUID(furniture_id)

    def bought(key, kind, ref, size, origin):
        w, hh, d = size
        parts.append(Component(id=uuid5(fid, key), type="appliance" if kind == "appliance" else "leg",
                               name=key, kind=kind, catalog_ref=ref,
                               outline_mm=[(0, 0), (w, 0), (w, hh), (0, hh)], thickness_mm=d,
                               position_mm=origin))

    def carcass(k, x0, w, y0, ch, d, bottom=True, top=False):
        panel(f"{k}_left", "side", d, ch, T, (x0 + T, y0, 0), SIDE)
        panel(f"{k}_right", "side", d, ch, T, (x0 + w, y0, 0), SIDE)
        if bottom:
            panel(f"{k}_bottom", "horizontal", w - 2*T, d, T, (x0 + T, y0 + T, 0), FLAT)
        if top:
            panel(f"{k}_top", "horizontal", w - 2*T, d, T, (x0 + T, y0 + ch, 0), FLAT)
        panel(f"{k}_back", "back", w, ch, BACK, (x0, y0, 0), back=True)

    def doors(k, x0, w, y0, ch, z, count=None):
        count = count or (1 if w <= 500 else 2)
        door_w = (w - (count + 1)*GAP) / count
        for i in range(count):
            panel(f"{k}_door_{i+1}", "door", door_w, ch - 2*GAP, T,
                  (x0 + GAP + i*(door_w + GAP), y0 + GAP, z))

    def drawer_fronts(k, x0, w, y0, ch, count, start=1):
        front_h = (ch - (count + 1)*GAP) / count
        for i in range(count):
            panel(f"{k}_drawer_{start + i}", "drawer_front", w - 2*GAP, front_h, T,
                  (x0 + GAP, y0 + GAP + i*(front_h + GAP), cd))

    def feet(k, x0, w):
        panel(f"{k}_plinth", "plinth", w, PLINTH, T, (x0, 0, cd - 60))
        ref, lw, lh, ld = LEG
        for j, (lx, lz) in enumerate(((30, 30), (w - 30 - lw, 30), (30, cd - 130),
                                      (w - 30 - lw, cd - 130))):
            bought(f"{k}_leg_{j+1}", "hardware", ref, (lw, lh, ld), (x0 + lx, 0, lz))

    def tall_body(k, x0, w):
        panel(f"{k}_left", "side", cd, h, T, (x0 + T, 0, 0), SIDE)
        panel(f"{k}_right", "side", cd, h, T, (x0 + w, 0, 0), SIDE)
        panel(f"{k}_top", "horizontal", w - 2*T, cd, T, (x0 + T, h, 0), FLAT)
        panel(f"{k}_back", "back", w, h, BACK, (x0, 0, 0), back=True)

    x = 0.0
    runs: list[list[float]] = []          # [x0, x1] of each stretch of base units (worktop)
    niches: list[list[float]] = []        # [x0, x1] of each stretch of open niche
    last = len(p.modules) - 1
    for i, m in enumerate(p.modules):
        k, w = f"m{i+1}", m.width_mm
        spec = defs.get(m.type) or KITCHEN_MODULES.get(m.type) or KITCHEN_MODULES["base_doors"]
        recipe = spec["recipe"]
        if spec["kind"] == "base":
            if runs and abs(runs[-1][1] - x) < 0.01:
                runs[-1][1] = x + w
            else:
                runs.append([x, x + w])
            if recipe == "dishwasher":
                dw = appliance_size(catalog, "dishwasher")
                panel(f"{k}_plinth", "plinth", w, PLINTH, T, (x, 0, cd - 60))
                dd = min(dw[2], cd - 10)
                bought(f"{k}_dishwasher", "appliance", "dishwasher", (w - 2*GAP, dw[1], dd),
                       (x + GAP, 20, cd - dd))
                panel(f"{k}_door_1", "door", w - 2*GAP, bh - 2*GAP, T, (x + GAP, PLINTH + GAP, cd))
            else:
                feet(k, x, w)
                carcass(k, x, w, PLINTH, bh, cd)
                if recipe == "doors":
                    panel(f"{k}_shelf_1", "shelf", w - 2*T, cd - BACK - 20, T,
                          (x + T, PLINTH + bh / 2, BACK), FLAT)
                    doors(k, x, w, PLINTH, bh, cd)
                elif recipe == "corner":
                    # The corner side is blind (the other run stands in front of it): a fixed
                    # filler panel there, a door on the open side, a shelf inside.
                    blind = min(w - 250, depth + CORNER_FILLER_MM)
                    blind_left = i == 0 and last > 0
                    open_x = x + blind if blind_left else x
                    filler_x = x if blind_left else x + w - blind
                    panel(f"{k}_shelf_1", "shelf", w - 2*T, cd - BACK - 20, T,
                          (x + T, PLINTH + bh / 2, BACK), FLAT)
                    panel(f"{k}_filler", "filler", blind - GAP, bh - 2*GAP, T,
                          (filler_x + (GAP if blind_left else 0), PLINTH + GAP, cd))
                    doors(k, open_x, w - blind, PLINTH, bh, cd, count=1)
                elif recipe == "sink":
                    doors(k, x, w, PLINTH, bh, cd)
                    sw, sh, sd = appliance_size(catalog, "sink")
                    sw = min(sw, w - 60)
                    bought(f"{k}_sink", "appliance", "sink", (sw, sh, sd),
                           (x + (w - sw) / 2, BASE_TOP - sh + 10, (depth - sd) / 2))
                elif recipe == "oven":
                    ow, oh, od = appliance_size(catalog, "oven")
                    drawer_fronts(k, x, w, PLINTH, bh - oh, 1)
                    bought(f"{k}_oven", "appliance", "oven", (ow, oh, od),
                           (x + (w - ow) / 2, PLINTH + bh - oh, cd + T - od))
                else:  # drawers, hob
                    drawer_fronts(k, x, w, PLINTH, bh, int(spec.get("drawers", 3)))
                if recipe == "hob":
                    hw, hh, hd = appliance_size(catalog, "hob")
                    bought(f"{k}_hob", "appliance", "hob", (hw, hh, hd),
                           (x + (w - hw) / 2, BASE_TOP - hh + 10, (depth - hd) / 2))
            if m.upper == "cabinet" and h - UPPER_Y >= 300:
                uh = h - UPPER_Y
                carcass(f"{k}_upper", x, w, UPPER_Y, uh, UPPER_D, top=True)
                panel(f"{k}_upper_shelf_1", "shelf", w - 2*T, UPPER_D - BACK - 20, T,
                      (x + T, UPPER_Y + uh / 2, BACK), FLAT)
                doors(f"{k}_upper", x, w, UPPER_Y, uh, UPPER_D)
            elif m.upper == "niche":
                # An open niche along the wall with the cabinet above it; neighbouring niches
                # make one continuous box (built after the loop).
                if niches and abs(niches[-1][1] - x) < 0.01:
                    niches[-1][1] = x + w
                else:
                    niches.append([x, x + w])
                uy, uh = UPPER_Y + NICHE_H, h - UPPER_Y - NICHE_H
                if uh >= 300:
                    carcass(f"{k}_upper", x, w, uy, uh, UPPER_D, top=True)
                    panel(f"{k}_upper_shelf_1", "shelf", w - 2*T, UPPER_D - BACK - 20, T,
                          (x + T, uy + uh / 2, BACK), FLAT)
                    doors(f"{k}_upper", x, w, uy, uh, UPPER_D)
            elif m.upper == "shelves" and h - UPPER_Y >= 300:
                # Open wall shelves instead of a cabinet: two boards across the unit.
                gap_y = min(400.0, (h - UPPER_Y - 100) / 2)
                for n in range(2):
                    panel(f"{k}_open_shelf_{n+1}", "shelf", w, OPEN_SHELF_D, T,
                          (x, UPPER_Y + 100 + n*gap_y, 0), FLAT)
            elif m.upper == "hood":
                hw, hh, hd = appliance_size(catalog, "hood")
                bought(f"{k}_hood", "appliance", "hood", (min(hw, w), hh, hd),
                       (x + (w - min(hw, w)) / 2, UPPER_Y, 0))
        else:  # tall units, floor to the kitchen height
            tall_body(k, x, w)
            if recipe == "fridge":
                fw, fh, fdp = appliance_size(catalog, "fridge")
                bought(f"{k}_fridge", "appliance", "fridge", (min(fw, w - 2*T - 4), fh, fdp),
                       (x + T + 2, 0, depth - fdp))
                shelf_y = fh + 40
                panel(f"{k}_shelf_1", "shelf", w - 2*T, cd - BACK, T, (x + T, shelf_y, BACK), FLAT)
                if h - shelf_y >= 200:
                    doors(k, x, w, shelf_y, h - shelf_y, cd, count=1)
            elif recipe == "oven_tower":
                # Drawers below, oven at eye level, microwave above it, a door to the top.
                feet(k, x, w)
                panel(f"{k}_bottom", "horizontal", w - 2*T, cd, T, (x + T, PLINTH + T, 0), FLAT)
                ow, oh, od = appliance_size(catalog, "oven")
                mw, mh, md = appliance_size(catalog, "microwave")
                oven_y = OVEN_TOWER_Y
                micro_y = oven_y + oh + 10
                top_y = micro_y + mh + 10
                panel(f"{k}_shelf_1", "shelf", w - 2*T, cd - BACK, T, (x + T, oven_y, BACK), FLAT)
                panel(f"{k}_shelf_2", "shelf", w - 2*T, cd - BACK, T, (x + T, micro_y, BACK), FLAT)
                panel(f"{k}_shelf_3", "shelf", w - 2*T, cd - BACK, T, (x + T, top_y + T, BACK), FLAT)
                drawer_fronts(k, x, w, PLINTH, oven_y - T - PLINTH, 2)
                bought(f"{k}_oven", "appliance", "oven", (min(ow, w - 2*T), oh, od),
                       (x + (w - min(ow, w - 2*T)) / 2, oven_y, cd + T - od))
                bought(f"{k}_microwave", "appliance", "microwave", (min(mw, w - 2*T), mh, md),
                       (x + (w - min(mw, w - 2*T)) / 2, micro_y, cd + T - md))
                if h - top_y >= 200:
                    doors(k, x, w, top_y, h - top_y, cd, count=1)
            else:  # pantry
                feet(k, x, w)
                panel(f"{k}_bottom", "horizontal", w - 2*T, cd, T, (x + T, PLINTH + T, 0), FLAT)
                inner = h - PLINTH - 2*T
                for s in range(4):
                    panel(f"{k}_shelf_{s+1}", "shelf", w - 2*T, cd - BACK - 20, T,
                          (x + T, PLINTH + T + inner * (s + 1) / 5, BACK), FLAT)
                doors(k, x, w, PLINTH, h - PLINTH, cd)
        x += w

    # Each open niche: one bottom and one top board over its whole length (cut at 2700 mm),
    # sides at its ends, a back board in the accent material.
    for r, (x0, x1) in enumerate(niches):
        pieces = max(1, ceil((x1 - x0) / 2700))
        step = (x1 - x0) / pieces
        for j in range(pieces):
            suffix = f"{r+1}" + (f"_{j+1}" if pieces > 1 else "")
            panel(f"k_niche_bottom_{suffix}", "horizontal", step, UPPER_D, T,
                  (x0 + j*step, UPPER_Y + T, 0), FLAT)
            panel(f"k_niche_top_{suffix}", "horizontal", step, UPPER_D, T,
                  (x0 + j*step, UPPER_Y + NICHE_H, 0), FLAT)
        panel(f"k_niche_left_{r+1}", "side", UPPER_D, NICHE_H - 2*T, T, (x0 + T, UPPER_Y + T, 0), SIDE)
        panel(f"k_niche_right_{r+1}", "side", UPPER_D, NICHE_H - 2*T, T, (x1, UPPER_Y + T, 0), SIDE)
        # The back is cut in the same pieces as the top and bottom: one board over a long run
        # would not fit a sheet (2800 mm).
        back = (x1 - x0 - 2*T) / pieces
        for j in range(pieces):
            suffix = f"{r+1}" + (f"_{j+1}" if pieces > 1 else "")
            panel(f"k_niche_back_{suffix}", "back", back, NICHE_H - 2*T, T,
                  (x0 + T + j*back, UPPER_Y + T, 0), material=p.accent_material_id)

    # Continuous 38 mm worktop over each run of base units, cut in slabs of at most 4000 mm.
    # worktop_ends_mm carries it on past the end units (to meet the worktop of an L's other run).
    left_end, right_end = 0.0, x
    ext_left, ext_right = worktop_ends(p)
    for r, (x0, x1) in enumerate(runs):
        pieces = max(1, ceil((x1 - x0) / 4000))
        step = (x1 - x0) / pieces
        for j in range(pieces):
            px0 = x0 + j*step
            radii = [0.0] * 4
            at_left, at_right = abs(px0 - left_end) < 0.01, abs(px0 + step - right_end) < 0.01
            if p.rounded_end:
                if (p.rounded_end.side == "left" and at_left) or (p.rounded_end.side == "right" and at_right):
                    radii = corner_radii(p)
            sx0 = px0 - (ext_left if at_left else 0)
            sw = step + (ext_left if at_left else 0) + (ext_right if at_right else 0)
            panel(f"worktop_{r+1}" + (f"_{j+1}" if pieces > 1 else ""), "countertop", sw, depth,
                  WORKTOP_MM, (sx0, BASE_TOP, 0), FLAT,
                  radii=radii if any(radii) else (), material=p.worktop_material_id)
    # under each extension a filler in the fronts' board closes the gap down to the floor
    for side, ext, at in (("left", ext_left, -ext_left), ("right", ext_right, right_end)):
        if ext:
            panel(f"worktop_join_{side}", "filler", ext, BASE_TOP - WORKTOP_MM, T, (at, 0, cd))
    if ext_left:  # the piece starts at the extension: everything moves right by it
        parts[:] = [c.model_copy(update={"position_mm": (c.position_mm[0] + ext_left,
                                                         *c.position_mm[1:])}) for c in parts]
    if p.island:
        parts = island(p, furniture_id, previous, parts, x)
    return parts


def worktop_ends(p: FurnitureParameters) -> tuple[float, float]:
    """(left, right) worktop extension of a kitchen run past its end units (none on an island)."""
    if p.island or not p.worktop_ends_mm:
        return 0.0, 0.0
    ends = list(p.worktop_ends_mm) + [0.0, 0.0]
    return float(ends[0]), float(ends[1])


def island(p: FurnitureParameters, furniture_id: str, previous: Furniture | None,
           parts: list[Component], length: float) -> list[Component]:
    """Turn a run into a free-standing island: the units move forward behind a clad back
    (fronts' board, the seating side), the worktop grows over the back by ``overhang_mm``."""
    shift = p.overhang_mm + T
    out = []
    for c in parts:
        x, y, z = c.position_mm
        if c.type == "countertop":
            w, d = c.outline_mm[1][0], c.outline_mm[2][1]
            if d + shift <= WORKTOP_SLAB_MM:
                out.append(c.model_copy(update={"outline_mm": [(0, 0), (w, 0), (w, d + shift),
                                                               (0, d + shift)]}))
                continue
            # Too deep for one slab: the worktop stays over the units and a second strip, joined
            # along its back edge, carries the overhang over the stools.
            out.append(c.model_copy(update={"position_mm": (x, y, z + shift)}))
            out.append(c.model_copy(update={
                "id": uuid5(UUID(furniture_id), f"{c.name}_overhang"),
                "name": f"{c.name}_overhang", "corner_radii_mm": [],
                "outline_mm": [(0, 0), (w, 0), (w, shift), (0, shift)]}))
        else:
            out.append(c.model_copy(update={"position_mm": (x, y, z + shift)}))
    cladding: list[Component] = []
    panel = _factory(p, furniture_id, previous, cladding)
    panel("island_back", "filler", length, BASE_TOP - WORKTOP_MM, T, (0, 0, p.overhang_mm))
    return out + cladding


def island_issues(p: FurnitureParameters, catalog: dict | None) -> list[str]:
    defs = kitchen_modules(catalog)
    out = []
    for i, m in enumerate(p.modules, 1):
        spec = defs.get(m.type) or {}
        if spec.get("kind") == "tall":
            out.append(f"Unit {i}: an island has base units only (no {m.type})")
        if m.upper != "none":
            out.append(f"Unit {i}: an island has nothing above the worktop")
        if spec.get("recipe") == "corner":
            out.append(f"Unit {i}: an island has no corner unit")
    return out


def kitchen_issues(p: FurnitureParameters, catalog: dict | None = None) -> list[str]:
    """Kitchen planning rules: unit types and widths from the catalog, appliance placement,
    worktop and ends."""
    out = []
    mods = p.modules
    if not mods:
        return ["A kitchen needs at least one unit in parameters.modules"]
    defs = kitchen_modules(catalog)
    total = sum(m.width_mm for m in mods)
    if abs(total - p.width_mm) > 1:
        out.append(f"Unit widths add up to {total:g} mm but the kitchen is {p.width_mm:g} mm wide")
    for i, m in enumerate(mods, 1):
        spec = defs.get(m.type)
        if spec is None:
            out.append(f"Unit {i}: unknown unit type {m.type!r}; use one of {', '.join(sorted(defs))}")
            continue
        if spec.get("widths_mm"):
            if not any(abs(m.width_mm - v) < 0.5 for v in spec["widths_mm"]):
                sizes = " or ".join(f"{v:g}" for v in spec["widths_mm"])
                out.append(f"Unit {i}: a {m.type} niche is {sizes} mm")
        elif not spec.get("min_width_mm", 300) <= m.width_mm <= spec.get("max_width_mm", 1200):
            out.append(f"Unit {i} ({m.type}) must be {spec.get('min_width_mm', 300):g}-"
                       f"{spec.get('max_width_mm', 1200):g} mm wide")
        if spec.get("min_height_mm") and p.height_mm < spec["min_height_mm"]:
            out.append(f"Unit {i} ({m.type}) needs a kitchen height of at least "
                       f"{spec['min_height_mm']:g} mm")
        if spec["recipe"] == "corner" and 1 < i < len(mods):
            out.append(f"Unit {i}: the corner unit goes at the start or the end of a run")
        if m.upper == "hood" and spec["recipe"] != "hob":
            out.append(f"Unit {i}: the hood goes above the hob unit")
        if m.upper != "none" and spec["kind"] == "tall":
            out.append(f"Unit {i}: tall units have nothing above them")
    if p.island:
        out += island_issues(p, catalog)
    elif p.overhang_mm:
        out.append("overhang_mm is for a kitchen island (island: true)")
    base = [m for m in mods if (defs.get(m.type) or {}).get("kind") == "base"]
    if base and p.worktop_material_id is None:
        out.append("worktop_material_id is required for base units")
    if p.rounded_end:
        end = mods[0] if p.rounded_end.side == "left" else mods[-1]
        if (defs.get(end.type) or {}).get("kind") != "base":
            out.append("The rounded end needs a worktop at that end of the kitchen")
    if p.worktop_ends_mm and p.island:
        out.append("worktop_ends_mm is for a run along a wall, not an island")
    elif p.worktop_ends_mm:
        ext_left, ext_right = worktop_ends(p)
        for side, ext, end in (("left", ext_left, mods[0]), ("right", ext_right, mods[-1])):
            if ext and (defs.get(end.type) or {}).get("kind") != "base":
                out.append(f"The worktop can only go on past a base unit ({side} end)")
    return out


def kitchen_warnings(p: FurnitureParameters, catalog: dict | None = None) -> list[str]:
    defs = kitchen_modules(catalog)
    recipes = [(defs.get(m.type) or {}).get("recipe") for m in p.modules]
    out = []
    for i, r in enumerate(recipes):
        if r == "dishwasher" and "sink" not in recipes[max(0, i - 1):i + 2]:
            out.append("The dishwasher is usually placed next to the sink")
    if "hob" in recipes and "hood" not in [m.upper for m in p.modules]:
        out.append("No cooker hood above the hob")
    return out


def handle_shape(p: FurnitureParameters, catalog: dict | None) -> tuple[str, tuple[float, float, float]]:
    """How the chosen handle is drawn, from its catalog visual: a bar (across, along, standing
    off the front) as long as the catalog says, or a Gola profile ("gola") along the top edge."""
    visual = (((catalog or {}).get("accessories") or {}).get(str(p.handle_id)) or {}).get("visual") or {}
    if visual.get("style") == "gola":
        return "gola", (float(visual.get("height_mm", 25)), 0.0, float(visual.get("depth_mm", 16)))
    across, along, stand = HANDLE
    return "bar", (float(visual.get("height_mm", across)), float(visual.get("width_mm", along)),
                   float(visual.get("depth_mm", stand)))


# ---------- modular systems: segments that continue each other ----------
# A family is a run of segments along one wall: a left end, any number of middles, a right end;
# a corner segment may replace an end to turn the run onto the next wall (the other run starts
# depth + 50 mm from that corner, in front of the corner segment's blind part). Top and bottom
# boards run continuously over the whole piece, one divider stands between two segments, and
# each segment fills its bay (shelves, drawers, hanging rail, doors). Families and segments are
# catalog data (component_types, roles "modular_family" and "modular_segment"); the rows below
# are what seed.py writes and what stands in when a catalog has none.
SEGMENT_PARTS = ("left", "middle", "right", "corner")
MODULAR_FAMILIES: dict[str, dict] = {
    "nisa_deschisa": {"name": "Nișă deschisă suspendată", "room": "living, bucătărie, dormitor",
                      "height_mm": 300, "depth_mm": 300, "lift_mm": 1400, "plinth_mm": 0,
                      "open": True},
    "biblioteca_modulara": {"name": "Bibliotecă modulară", "room": "living",
                            "height_mm": 2000, "depth_mm": 350, "lift_mm": 0, "plinth_mm": 60,
                            "open": True},
    "comoda_tv_suspendata": {"name": "Comodă TV suspendată", "room": "living",
                             "height_mm": 400, "depth_mm": 400, "lift_mm": 300, "plinth_mm": 0,
                             "open": False},
    "dressing_modular": {"name": "Dressing modular", "room": "dormitor",
                         "height_mm": 2400, "depth_mm": 600, "lift_mm": 0, "plinth_mm": 60,
                         "open": False},
    "comoda_modulara": {"name": "Comodă modulară", "room": "dormitor, living",
                        "height_mm": 800, "depth_mm": 450, "lift_mm": 0, "plinth_mm": 0,
                        "open": False},
}
# key: (family, part, name, interior); interior: shelves, drawers, rail, doors (0/1/2/"auto"),
# min/max width of the segment (outer, from its divider or side to the next).
MODULAR_SEGMENTS: dict[str, dict] = {}


def _seg(family, key, part, name, min_w, max_w, width, **interior):
    MODULAR_SEGMENTS[key] = {"family": family, "part": part, "name": name, "min_width_mm": min_w,
                             "max_width_mm": max_w, "width_mm": width, **interior}


for _part, _ro in (("left", "capăt stânga"), ("middle", "mijloc"), ("right", "capăt dreapta")):
    _seg("nisa_deschisa", f"nisa_{_part}", _part, f"Nișă, {_ro}", 300, 1500, 900)
    _seg("biblioteca_modulara", f"biblioteca_{_part}", _part, f"Bibliotecă, {_ro}", 400, 1000,
         800, shelves=4)
    _seg("dressing_modular", f"dressing_{_part}", _part, f"Dressing cu polițe, {_ro}", 450,
         1000, 600, shelves=5, doors="auto")
    _seg("comoda_tv_suspendata", f"tv_{_part}", _part, f"Comodă TV cu ușă, {_ro}", 400, 1000,
         600, doors="auto")
    _seg("comoda_modulara", f"comoda_{_part}", _part, f"Comodă cu sertare, {_ro}", 400, 1000,
         600, drawers=3)
_seg("nisa_deschisa", "nisa_corner", "corner", "Nișă de colț", 400, 1200, 600)
_seg("biblioteca_modulara", "biblioteca_middle_sertare", "middle",
     "Bibliotecă cu sertare jos, mijloc", 400, 1000, 800, shelves=3, drawers=2)
_seg("biblioteca_modulara", "biblioteca_corner", "corner", "Bibliotecă de colț", 650, 1100, 800,
     shelves=4)
_seg("dressing_modular", "dressing_middle_haine", "middle", "Dressing haine lungi, mijloc", 450,
     1000, 900, shelves=1, rail=True, doors="auto")
_seg("dressing_modular", "dressing_middle_sertare", "middle", "Dressing cu sertare și bară, mijloc",
     450, 1000, 900, shelves=1, rail=True, drawers=3, doors="auto")
_seg("dressing_modular", "dressing_corner", "corner", "Dressing de colț", 1000, 1300, 1100,
     shelves=5, doors=1)
_seg("comoda_tv_suspendata", "tv_middle_sertare", "middle", "Comodă TV cu sertare, mijloc", 400,
     1000, 800, drawers=2)
_seg("comoda_tv_suspendata", "tv_middle_deschis", "middle", "Comodă TV deschisă, mijloc", 400,
     1200, 800, shelves=0)
_seg("comoda_tv_suspendata", "tv_corner", "corner", "Comodă TV de colț", 800, 1200, 1000, doors=1)
_seg("comoda_modulara", "comoda_middle_usi", "middle", "Comodă cu uși, mijloc", 400, 1000, 800,
     shelves=1, doors="auto")
_seg("comoda_modulara", "comoda_corner", "corner", "Comodă de colț", 850, 1200, 1000, doors=1,
     shelves=1)


def modular_defs(catalog: dict | None) -> tuple[dict[str, dict], dict[str, dict]]:
    """(families, segments): the catalog's rows when it has any, else the defaults above."""
    rows = list(((catalog or {}).get("component_types") or {}).values())
    fam_rows = [r for r in rows if r.get("role") == "modular_family"]
    seg_rows = [r for r in rows if r.get("role") == "modular_segment"]
    if not fam_rows or not seg_rows:
        return MODULAR_FAMILIES, MODULAR_SEGMENTS
    families = {}
    for r in fam_rows:
        key = (r.get("properties") or {}).get("family") or r["key"]
        families[key] = {**MODULAR_FAMILIES.get(key, {}), **(r.get("properties") or {}),
                         "name": r["name"]}
    segments = {}
    for r in seg_rows:
        key = (r.get("properties") or {}).get("segment") or r["key"]
        spec = {**MODULAR_SEGMENTS.get(key, {}), **(r.get("properties") or {}), "name": r["name"]}
        if spec.get("family") in families and spec.get("part") in SEGMENT_PARTS:
            segments[key] = spec
    return families, segments


def modular(p: FurnitureParameters, furniture_id: str, previous: Furniture | None,
            catalog: dict | None = None) -> list[Component]:
    families, segments = modular_defs(catalog)
    fam = families.get(p.family or "", {})
    h, d = p.height_mm, p.depth_mm
    y0 = float(fam.get("plinth_mm", 0))       # bottom board on a plinth, or at the bottom
    parts: list[Component] = []
    panel = _factory(p, furniture_id, previous, parts)
    total = sum(m.width_mm for m in p.modules)
    # outer sides and the continuous top and bottom (cut at most every 2700 mm, on a divider)
    panel("side_left", "side", d, h, T, (T, 0, 0), SIDE)
    panel("side_right", "side", d, h, T, (total, 0, 0), SIDE)
    cuts, start, x = [], 0.0, 0.0
    for m in p.modules:
        if x + m.width_mm - start > 2700 and x > start:
            cuts.append((start, x))
            start = x
        x += m.width_mm
    cuts.append((start, total))
    for j, (a, b) in enumerate(cuts, 1):
        lo = T if a == 0 else a
        hi = total - T if b == total else b
        panel(f"top_{j}", "horizontal", hi - lo, d, T, (lo, h, 0), FLAT)
        panel(f"bottom_{j}", "horizontal", hi - lo, d, T, (lo, y0 + T, 0), FLAT)
    if y0 > 0:
        panel("plinth", "plinth", total - 2*T, y0, T, (T, 0, d - 60))
    x = 0.0
    last = len(p.modules) - 1
    for i, m in enumerate(p.modules):
        k, w = f"s{i+1}", m.width_mm
        spec = segments.get(m.type, {})
        if i > 0:
            panel(f"{k}_divider", "divider", d - BACK, h - y0 - 2*T, T, (x + T, y0 + T, BACK), SIDE)
        xa = x + T                           # inner left: after the side or the divider
        xb = x + w                           # inner right: before the next divider or side
        if i == last:
            xb = x + w - T
        inner_w = xb - xa
        panel(f"{k}_back", "back", w, h, BACK, (x, 0, 0), back=True)
        bottom = y0 + T                      # top face of the bottom board
        top = h - T                          # underside of the top board
        # blind part of a corner segment: the other run stands in front of it
        blind = 0.0
        if spec.get("part") == "corner":
            blind = min(inner_w - 250, d + CORNER_FILLER_MM)
        blind_left = blind and i == 0 and last > 0
        open_a = xa + (blind if blind_left else 0)
        open_b = xb - (0 if blind_left or not blind else blind)
        drawers = int(spec.get("drawers", 0))
        rail = bool(spec.get("rail"))
        shelves = int(spec.get("shelves", 0))
        doors_spec = spec.get("doors", 0)
        zone = 0.0
        if drawers:
            full = not shelves and not rail and not doors_spec
            zone = (top - bottom) if full else drawers * DRAWER_FRONT_MM
            front_h = (zone - (drawers + 1) * GAP) / drawers
            for n in range(drawers):
                panel(f"{k}_drawer_{n+1}", "drawer_front", open_b - open_a - 2*GAP, front_h, T,
                      (open_a + GAP, bottom + GAP + n*(front_h + GAP), d))
            if not full:
                panel(f"{k}_drawer_shelf", "shelf", inner_w, d - BACK, T,
                      (xa, bottom + zone + T, BACK), FLAT)
                zone += T
        shelf_top = top
        if rail:
            shelf_top = h - 320
            parts.append(Component(
                id=uuid5(UUID(furniture_id), f"{k}_rail"), type="rail", name=f"{k}_rail",
                kind="hardware", catalog_ref=str(RAIL_REF),
                outline_mm=[(0, 0), (inner_w, 0), (inner_w, 30), (0, 30)], thickness_mm=15,
                position_mm=(xa, shelf_top - 80, d / 2 - 7)))
            panel(f"{k}_shelf_rail", "shelf", inner_w, d - BACK, T, (xa, shelf_top + T, BACK), FLAT)
            shelves = max(0, shelves - 1)
        span_lo = bottom + zone
        for n in range(shelves):
            y = span_lo + (shelf_top - span_lo) * (n + 1) / (shelves + 1)
            panel(f"{k}_shelf_{n+1}", "shelf", inner_w, d - BACK - 20, T, (xa, y, BACK), FLAT)
        if blind and not fam.get("open"):
            fx = xa if blind_left else xb - blind
            panel(f"{k}_filler", "filler", blind - GAP, h - y0 - 2*GAP, T, (fx, y0 + GAP, d))
        if doors_spec:
            width = open_b - open_a
            count = (1 if width <= 600 else 2) if doors_spec == "auto" else int(doors_spec)
            # doors close the whole bay, or the part above the drawers
            door_lo = bottom + drawers * DRAWER_FRONT_MM if drawers else y0
            door_h = h - door_lo
            door_w = (width - (count + 1) * GAP) / count
            for n in range(count):
                panel(f"{k}_door_{n+1}", "door", door_w, door_h - 2*GAP, T,
                      (open_a + GAP + n*(door_w + GAP), door_lo + GAP, d))
        x += w
    return parts


def modular_issues(p: FurnitureParameters, catalog: dict | None = None) -> list[str]:
    families, segments = modular_defs(catalog)
    if not p.family or p.family not in families:
        return [f"parameters.family must be one of {', '.join(sorted(families))}"]
    if not p.modules:
        return ["A modular piece needs its segments in parameters.modules, left to right"]
    out = []
    total = sum(m.width_mm for m in p.modules)
    if abs(total - p.width_mm) > 1:
        out.append(f"Segment widths add up to {total:g} mm but the piece is {p.width_mm:g} mm wide")
    own = sorted(k for k, v in segments.items() if v["family"] == p.family)
    last = len(p.modules) - 1
    for i, m in enumerate(p.modules):
        spec = segments.get(m.type)
        if spec is None or spec["family"] != p.family:
            out.append(f"Segment {i+1}: {m.type!r} is not a segment of {p.family}; use {', '.join(own)}")
            continue
        part = spec["part"]
        if last == 0 and part == "middle":
            out.append("A single segment is an end (left, right) or a corner, not a middle")
        elif last > 0 and i == 0 and part not in ("left", "corner"):
            out.append(f"Segment 1 must be a left end or a corner, not {part}")
        elif last > 0 and i == last and part not in ("right", "corner"):
            out.append(f"The last segment must be a right end or a corner, not {part}")
        elif 0 < i < last and part != "middle":
            out.append(f"Segment {i+1}: only middle segments go between the ends")
        if not spec.get("min_width_mm", 300) <= m.width_mm <= spec.get("max_width_mm", 1200):
            out.append(f"Segment {i+1} ({m.type}) must be {spec.get('min_width_mm', 300):g}-"
                       f"{spec.get('max_width_mm', 1200):g} mm wide")
        if spec.get("drawers") and (spec.get("shelves") or spec.get("rail") or spec.get("doors")):
            if spec["drawers"] * DRAWER_FRONT_MM > p.height_mm - 400:
                out.append(f"Segment {i+1}: the piece is too low for {spec['drawers']} drawers "
                           "and the space above them")
    return out


def finish(furniture_id: str, p: FurnitureParameters, parts: list[Component],
           catalog: dict | None = None) -> list[Component]:
    """Ready-made parts on the fronts: glass doors replace the board, a mirror is glued on it,
    and every door and drawer front gets the chosen handle (its size from the catalog). IDs
    derive from the front's key."""
    out: list[Component] = []
    fid = UUID(furniture_id)
    style, (across, along_max, stand) = handle_shape(p, catalog) if p.handle_id else ("bar", HANDLE)
    for c in parts:
        is_door, is_drawer = c.type == "door", c.type == "drawer_front"
        width, height = c.outline_mm[1][0], c.outline_mm[2][1]
        x, y, z = c.position_mm
        front = z + c.thickness_mm
        if is_door and p.door_style == "glass":
            c = c.model_copy(update={"kind": "glass", "material_id": None,
                                     "catalog_ref": str(p.door_accessory_id),
                                     "thickness_mm": GLASS_MM})
            front = z + GLASS_MM
        out.append(c)
        if is_door and p.door_style == "mirror":
            inset = 30
            out.append(Component(
                id=uuid5(fid, c.name + "_mirror"), type="mirror", name=c.name + "_mirror",
                kind="mirror", catalog_ref=str(p.door_accessory_id),
                outline_mm=[(0, 0), (width - 2*inset, 0), (width - 2*inset, height - 2*inset),
                            (0, height - 2*inset)],
                thickness_mm=MIRROR_MM, position_mm=(x + inset, y + inset, front)))
            front += MIRROR_MM
        if p.handle_id and (is_door or is_drawer) and style == "gola":
            # Handleless: a dark aluminium channel along the top edge of the front.
            out.append(Component(
                id=uuid5(fid, c.name + "_handle"), type="handle", name=c.name + "_handle",
                kind="hardware", catalog_ref=str(p.handle_id),
                outline_mm=[(0, 0), (width, 0), (width, across), (0, across)],
                thickness_mm=stand, position_mm=(x, y + height - across, front)))
        elif p.handle_id and (is_door or is_drawer):
            # long bars stay 80 mm shorter than the front they are on
            along = min(along_max, (height if is_door else width) - 80)
            if is_door:
                # Vertical bar on the opening edge, at hand height on tall doors.
                left_hinged = (x + width / 2) < p.width_mm / 2
                hx = x + width - 40 - across if left_hinged else x + 40
                hy = (y + height / 2 if height < 1200 else 1000) - along / 2
                size = (across, along)
            else:
                hx, hy = x + (width - along) / 2, y + height - 40 - across
                size = (along, across)
            out.append(Component(
                id=uuid5(fid, c.name + "_handle"), type="handle", name=c.name + "_handle",
                kind="hardware", catalog_ref=str(p.handle_id),
                outline_mm=[(0, 0), (size[0], 0), size, (0, size[1])],
                thickness_mm=stand, position_mm=(hx, hy, front)))
    return out


def custom_part_id(furniture_id, name: str) -> UUID:
    return uuid5(UUID(str(furniture_id)), "custom:" + name)


def part_component(furniture_id: str, part: CustomPart, previous: Furniture | None) -> Component:
    """A free box as a component. A board lies along its two largest sides and is extruded
    over the thinnest one, with the same rotations as the template panels; a bought part is
    drawn as its box. A material the client changed on that board is kept while the part's own
    material stays the same."""
    sx, sy, sz = part.size_mm
    x0, y0, z0 = part.position_mm
    cid = custom_part_id(furniture_id, part.name)
    if part.catalog_ref:
        kind = part.role if part.role in ("appliance", "glass", "mirror") else "hardware"
        return Component(id=cid, type=part.role, name=part.name, kind=kind,
                         catalog_ref=part.catalog_ref,
                         outline_mm=[(0, 0), (sx, 0), (sx, sy), (0, sy)], thickness_mm=sz,
                         position_mm=(x0, y0, z0))
    material = part.material_id
    if previous:
        before = {q.name: q for q in (*previous.parameters.parts, *previous.parameters.extra_parts)}
        old = next((c for c in previous.components if c.id == cid), None)
        if (old and old.material_id and part.name in before
                and before[part.name].material_id == part.material_id):
            material = old.material_id
    thin = min(sx, sy, sz)
    if sz == thin:
        width, height, thickness, origin, rotation = sx, sy, sz, (x0, y0, z0), (0, 0, 0)
    elif sy == thin:
        width, height, thickness, origin, rotation = sx, sz, sy, (x0, y0 + sy, z0), FLAT
    else:
        width, height, thickness, origin, rotation = sz, sy, sx, (x0 + sx, y0, z0), SIDE
    return Component(id=cid, type=part.role, name=part.name, material_id=material,
                     outline_mm=[(0, 0), (width, 0), (width, height), (0, height)],
                     thickness_mm=thickness, position_mm=origin, rotation_rad=rotation,
                     corner_radii_mm=list(part.corner_radii_mm) if sy == thin else [])


def component_box(c: Component) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """Axis-aligned bounds of a component in the furniture frame (three.js XYZ Euler order)."""
    ax, ay, az = c.rotation_rad

    def turn(v):
        x, y, z = v
        x, y = x*cos(az) - y*sin(az), x*sin(az) + y*cos(az)
        x, z = x*cos(ay) + z*sin(ay), -x*sin(ay) + z*cos(ay)
        y, z = y*cos(ax) - z*sin(ax), y*sin(ax) + z*cos(ax)
        return x, y, z

    points = [turn((u, v, w)) for u, v in c.outline_mm for w in (0, c.thickness_mm)]
    px, py, pz = c.position_mm
    lo = tuple(round(min(q[i] for q in points) + o, 3) for i, o in enumerate((px, py, pz)))
    hi = tuple(round(max(q[i] for q in points) + o, 3) for i, o in enumerate((px, py, pz)))
    return lo, hi


def custom_extent(parts: list[Component]) -> tuple[float, float, float]:
    boxes = [component_box(c)[1] for c in parts]
    return tuple(round(max((b[i] for b in boxes), default=1), 1) for i in range(3))


def follow_main_material(parameters: FurnitureParameters,
                         previous: Furniture | None) -> FurnitureParameters:
    """A new main material (whole-piece choice) also goes to the free parts that were cut from
    the old main material, as it does for the template's own boards."""
    old = previous.parameters.material_id if previous else None
    if not old or old == parameters.material_id:
        return parameters

    def swap(items):
        return [q.model_copy(update={"material_id": parameters.material_id})
                if q.material_id == old else q for q in items]
    return parameters.model_copy(update={"parts": swap(parameters.parts),
                                         "extra_parts": swap(parameters.extra_parts)})


def build(furniture_type: str, parameters: FurnitureParameters, furniture_id: str,
          position=(0, 0, 0), previous: Furniture | None = None,
          catalog: dict | None = None) -> Furniture:
    """``catalog`` (services.catalog.catalog_lookup) gives kitchen units, appliance sizes and
    handle shapes; without it the built-in defaults apply."""
    if furniture_type not in TEMPLATES:
        raise ValueError(f"Unsupported furniture type {furniture_type!r}")
    parameters = follow_main_material(parameters, previous)
    if furniture_type == "custom":
        if not parameters.parts:
            raise ValueError(
                "A custom piece needs parameters.parts: a list of boxes {name, role, size_mm "
                "[x, y, z], position_mm [x, y, z], material_id or catalog_ref}, e.g. a worktop "
                "{name: 'top', role: 'top', size_mm: [1500, 38, 600], position_mm: [0, 862, 0], "
                "material_id: <38 mm countertop>} on side boards [18, 862, 580] at x 0 and 1482")
        parts = [part_component(furniture_id, q, previous) for q in parameters.parts]
        w, h, d = custom_extent(parts)
        # The piece's size is what its parts span; templates' own options do not apply.
        parameters = parameters.model_copy(update={
            "width_mm": w, "height_mm": h, "depth_mm": d, "shelves": 0, "doors": 0,
            "drawers": 0, "rounded_end": None, "modules": [], "extra_parts": [], "lift_mm": 0})
        return Furniture(id=UUID(furniture_id), type="custom", name=TEMPLATES["custom"]["name"],
                         parameters=parameters, position_mm=position, components=parts)
    if parameters.parts:
        raise ValueError("parameters.parts is only for custom pieces; use extra_parts")
    if furniture_type == "wardrobe":
        from app.domain.engines import wardrobe
        parts = wardrobe(parameters, furniture_id, position, previous, catalog).components
    else:
        if furniture_type == "bed":
            parts = bed(parameters, furniture_id, previous)
        elif furniture_type == "desk":
            parts = desk(parameters, furniture_id, previous)
        elif furniture_type == "kitchen":
            parts = kitchen(parameters, furniture_id, previous, catalog)
        elif furniture_type == "modular":
            parts = modular(parameters, furniture_id, previous, catalog)
        else:
            parts = cabinet(furniture_type, parameters, furniture_id, position, previous)
        parts = finish(furniture_id, parameters, parts, catalog)
    if parameters.lift_mm:
        parts = [c.model_copy(update={"position_mm": (c.position_mm[0],
                                                      c.position_mm[1] + parameters.lift_mm,
                                                      c.position_mm[2])}) for c in parts]
    parts += [part_component(furniture_id, q, previous) for q in parameters.extra_parts]
    name = TEMPLATES[furniture_type]["name"]
    if furniture_type == "modular":
        name = modular_defs(catalog)[0].get(parameters.family or "", {}).get("name", name)
    return Furniture(id=UUID(furniture_id), type=furniture_type,
                     name=name, parameters=parameters,
                     position_mm=position, components=parts)


def footprint(furniture: Furniture) -> tuple[float, float, float]:
    """Outer size in the room, fronts included (what must fit and not collide)."""
    p = furniture.parameters
    if furniture.type == "custom":
        return (p.width_mm, p.height_mm, p.depth_mm)
    if p.lift_mm or p.extra_parts:
        # Raised or with added parts: the template size grown to whatever the parts span.
        base = footprint(furniture.model_copy(update={"parameters": p.model_copy(
            update={"lift_mm": 0, "extra_parts": []})}))
        span = custom_extent(furniture.components)
        return (max(base[0], span[0]), max(base[1] + p.lift_mm, span[1]), max(base[2], span[2]))
    if furniture.type == "kitchen":  # fronts and handles stay behind the worktop edge
        if p.island:
            return (p.width_mm, BASE_TOP, p.depth_mm + p.overhang_mm + T)
        return (p.width_mm + sum(worktop_ends(p)), p.height_mm, p.depth_mm)
    if furniture.type == "modular":  # raising (lift_mm) is added by the branch above
        # depth to the outermost front or handle the segments actually have
        return (p.width_mm, p.height_mm, max(p.depth_mm, custom_extent(furniture.components)[2]))
    return (p.width_mm, p.height_mm,
            p.depth_mm + (T if has_front(furniture.type, p) else 0))
