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

from math import ceil, pi
from uuid import UUID, uuid5

from app.domain.schemas import Component, Furniture, FurnitureParameters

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
BASE_UNITS = {"base_doors", "base_drawers", "sink_base", "dishwasher", "oven_base", "hob_base"}
TALL_UNITS = {"fridge_tall", "tall_pantry"}
# Placeholder sizes (w, h, d) of the client's appliances, as in the component_types catalog.
APPLIANCES = {"fridge": (600, 1850, 600), "oven": (595, 595, 560), "hob": (590, 50, 510),
              "dishwasher": (600, 820, 560), "sink": (780, 180, 480), "hood": (600, 350, 480)}
LEG = ("leg_100", 40, 100, 40)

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
                "note": "one run on one wall, units left to right in parameters.modules; width_mm "
                        "must equal the sum of the module widths; depth is the worktop depth; "
                        "height is the top of the wall cabinets and tall units; shelves/doors/"
                        "drawers are ignored (each unit has its own); worktop_material_id: a 38 mm "
                        "countertop material from get_catalog"},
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
    return {kind: {"name": t["name"], "limits_mm": limits(kind, rules),
                   "shelves": t["shelves"], "doors": t["doors"], "drawers": t["drawers"],
                   "defaults": t["defaults"], **({"note": t["note"]} if "note" in t else {})}
            for kind, t in TEMPLATES.items()}


def bays(furniture_type: str, width: float) -> int:
    """Open shelving wider than one shelf span gets vertical dividers."""
    if furniture_type not in ("bookcase", "tv_unit"):
        return 1
    return max(1, ceil((width - 2 * T) / 1000))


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


def _factory(p: FurnitureParameters, furniture_id: str, previous: Furniture | None, parts: list):
    old = {str(c.id): c for c in previous.components} if previous else {}

    def panel(key, kind, width, height, thickness, origin, rotation=(0, 0, 0), back=False,
              radii=(), material=None):
        cid = uuid5(UUID(furniture_id), key)
        material = material or (p.back_material_id if back else p.material_id)
        previous_material = ((previous.parameters.back_material_id if back
                              else previous.parameters.material_id) if previous else None)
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

    n = bays(furniture_type, w)
    bay = (w - 2*T - (n - 1)*T) / n
    divider_top = (h - zone - T) if partial else h - T
    for k in range(1, n):
        panel(f"divider_{k}", "divider", d - BACK, divider_top - T, T,
              (T + k*bay + k*T, T, BACK), SIDE)
    top = shelf_zone_top(p)
    for b in range(n):
        for i in range(p.shelves):
            y = T + (top - T) * (i + 1) / (p.shelves + 1)
            key = f"shelf_{i+1}" if n == 1 else f"shelf_{b+1}_{i+1}"
            panel(key, "shelf", bay, d - BACK, T, (T + b*(bay + T), y, BACK), FLAT)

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


def kitchen(p: FurnitureParameters, furniture_id: str, previous: Furniture | None) -> list[Component]:
    """A kitchen run built unit by unit from parameters.modules (left to right)."""
    h, depth = p.height_mm, p.depth_mm
    cd = depth - 50                       # carcass depth; fronts end 32 mm behind the worktop edge
    bh = BASE_TOP - WORKTOP_MM - PLINTH   # base carcass height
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

    def drawer_fronts(k, x0, w, y0, ch, count):
        front_h = (ch - (count + 1)*GAP) / count
        for i in range(count):
            panel(f"{k}_drawer_{i+1}", "drawer_front", w - 2*GAP, front_h, T,
                  (x0 + GAP, y0 + GAP + i*(front_h + GAP), cd))

    def feet(k, x0, w):
        panel(f"{k}_plinth", "plinth", w, PLINTH, T, (x0, 0, cd - 60))
        ref, lw, lh, ld = LEG
        for j, (lx, lz) in enumerate(((30, 30), (w - 30 - lw, 30), (30, cd - 130),
                                      (w - 30 - lw, cd - 130))):
            bought(f"{k}_leg_{j+1}", "hardware", ref, (lw, lh, ld), (x0 + lx, 0, lz))

    x = 0.0
    runs: list[list[float]] = []          # [x0, x1] of each stretch of base units (worktop)
    for i, m in enumerate(p.modules):
        k, w = f"m{i+1}", m.width_mm
        if m.type in BASE_UNITS:
            if runs and abs(runs[-1][1] - x) < 0.01:
                runs[-1][1] = x + w
            else:
                runs.append([x, x + w])
            if m.type == "dishwasher":
                dw = APPLIANCES["dishwasher"]
                panel(f"{k}_plinth", "plinth", w, PLINTH, T, (x, 0, cd - 60))
                dd = min(dw[2], cd - 10)
                bought(f"{k}_dishwasher", "appliance", "dishwasher", (w - 2*GAP, dw[1], dd),
                       (x + GAP, 20, cd - dd))
                panel(f"{k}_door_1", "door", w - 2*GAP, bh - 2*GAP, T, (x + GAP, PLINTH + GAP, cd))
            else:
                feet(k, x, w)
                carcass(k, x, w, PLINTH, bh, cd)
                if m.type == "base_doors":
                    panel(f"{k}_shelf_1", "shelf", w - 2*T, cd - BACK - 20, T,
                          (x + T, PLINTH + bh / 2, BACK), FLAT)
                    doors(k, x, w, PLINTH, bh, cd)
                elif m.type == "sink_base":
                    doors(k, x, w, PLINTH, bh, cd)
                    sw, sh, sd = APPLIANCES["sink"]
                    sw = min(sw, w - 60)
                    bought(f"{k}_sink", "appliance", "sink", (sw, sh, sd),
                           (x + (w - sw) / 2, BASE_TOP - sh + 10, (depth - sd) / 2))
                elif m.type == "oven_base":
                    ow, oh, od = APPLIANCES["oven"]
                    drawer_fronts(k, x, w, PLINTH, bh - oh, 1)
                    bought(f"{k}_oven", "appliance", "oven", (ow, oh, od),
                           (x + (w - ow) / 2, PLINTH + bh - oh, cd + T - od))
                else:  # base_drawers, hob_base
                    drawer_fronts(k, x, w, PLINTH, bh, 3)
                if m.type == "hob_base":
                    hw, hh, hd = APPLIANCES["hob"]
                    bought(f"{k}_hob", "appliance", "hob", (hw, hh, hd),
                           (x + (w - hw) / 2, BASE_TOP - hh + 10, (depth - hd) / 2))
            if m.upper == "cabinet" and h - UPPER_Y >= 300:
                uh = h - UPPER_Y
                carcass(f"{k}_upper", x, w, UPPER_Y, uh, UPPER_D, top=True)
                panel(f"{k}_upper_shelf_1", "shelf", w - 2*T, UPPER_D - BACK - 20, T,
                      (x + T, UPPER_Y + uh / 2, BACK), FLAT)
                doors(f"{k}_upper", x, w, UPPER_Y, uh, UPPER_D)
            elif m.upper == "hood":
                hw, hh, hd = APPLIANCES["hood"]
                bought(f"{k}_hood", "appliance", "hood", (min(hw, w), hh, hd),
                       (x + (w - min(hw, w)) / 2, UPPER_Y, 0))
        else:  # tall units, floor to the kitchen height
            panel(f"{k}_left", "side", cd, h, T, (x + T, 0, 0), SIDE)
            panel(f"{k}_right", "side", cd, h, T, (x + w, 0, 0), SIDE)
            panel(f"{k}_top", "horizontal", w - 2*T, cd, T, (x + T, h, 0), FLAT)
            panel(f"{k}_back", "back", w, h, BACK, (x, 0, 0), back=True)
            if m.type == "fridge_tall":
                fw, fh, fdp = APPLIANCES["fridge"]
                bought(f"{k}_fridge", "appliance", "fridge", (min(fw, w - 2*T - 4), fh, fdp),
                       (x + T + 2, 0, depth - fdp))
                shelf_y = fh + 40
                panel(f"{k}_shelf_1", "shelf", w - 2*T, cd - BACK, T, (x + T, shelf_y, BACK), FLAT)
                if h - shelf_y >= 200:
                    doors(k, x, w, shelf_y, h - shelf_y, cd, count=1)
            else:
                feet(k, x, w)
                panel(f"{k}_bottom", "horizontal", w - 2*T, cd, T, (x + T, PLINTH + T, 0), FLAT)
                inner = h - PLINTH - 2*T
                for s in range(4):
                    panel(f"{k}_shelf_{s+1}", "shelf", w - 2*T, cd - BACK - 20, T,
                          (x + T, PLINTH + T + inner * (s + 1) / 5, BACK), FLAT)
                doors(k, x, w, PLINTH, h - PLINTH, cd)
        x += w

    # Continuous 38 mm worktop over each run of base units, cut in slabs of at most 4000 mm.
    left_end, right_end = 0.0, x
    for r, (x0, x1) in enumerate(runs):
        pieces = max(1, ceil((x1 - x0) / 4000))
        step = (x1 - x0) / pieces
        for j in range(pieces):
            px0 = x0 + j*step
            radii = [0.0] * 4
            if p.rounded_end:
                at_left = p.rounded_end.side == "left" and abs(px0 - left_end) < 0.01
                at_right = p.rounded_end.side == "right" and abs(px0 + step - right_end) < 0.01
                if at_left or at_right:
                    radii = corner_radii(p)
            panel(f"worktop_{r+1}" + (f"_{j+1}" if pieces > 1 else ""), "countertop", step, depth,
                  WORKTOP_MM, (px0, BASE_TOP, 0), FLAT,
                  radii=radii if any(radii) else (), material=p.worktop_material_id)
    return parts


def kitchen_issues(p: FurnitureParameters) -> list[str]:
    """Kitchen planning rules: niche widths, appliance placement, worktop and ends."""
    out = []
    mods = p.modules
    if not mods:
        return ["A kitchen needs at least one unit in parameters.modules"]
    total = sum(m.width_mm for m in mods)
    if abs(total - p.width_mm) > 1:
        out.append(f"Unit widths add up to {total:g} mm but the kitchen is {p.width_mm:g} mm wide")
    for i, m in enumerate(mods, 1):
        if not 300 <= m.width_mm <= 1200:
            out.append(f"Unit {i} ({m.type}) must be 300-1200 mm wide")
        if m.type == "fridge_tall" and m.width_mm < 640:
            out.append(f"Unit {i}: a fridge niche needs at least 640 mm (600 mm fridge + sides)")
        if m.type in ("hob_base", "oven_base") and m.width_mm < 600:
            out.append(f"Unit {i}: hob and oven units need at least 600 mm")
        if m.type == "dishwasher" and m.width_mm not in (450, 600):
            out.append(f"Unit {i}: a dishwasher niche is 450 or 600 mm")
        if m.type == "sink_base" and m.width_mm < 600:
            out.append(f"Unit {i}: a sink unit needs at least 600 mm")
        if m.upper == "hood" and m.type != "hob_base":
            out.append(f"Unit {i}: the hood goes above the hob unit")
        if m.upper != "none" and m.type in TALL_UNITS:
            out.append(f"Unit {i}: tall units have nothing above them")
    if any(m.type in BASE_UNITS for m in mods) and p.worktop_material_id is None:
        out.append("worktop_material_id is required for base units")
    if p.rounded_end:
        end = mods[0] if p.rounded_end.side == "left" else mods[-1]
        if end.type not in BASE_UNITS:
            out.append("The rounded end needs a worktop at that end of the kitchen")
    return out


def kitchen_warnings(p: FurnitureParameters) -> list[str]:
    types = [m.type for m in p.modules]
    out = []
    for i, t in enumerate(types):
        if t == "dishwasher" and "sink_base" not in types[max(0, i - 1):i + 2]:
            out.append("The dishwasher is usually placed next to the sink")
    if "hob_base" in types and "hood" not in [m.upper for m in p.modules]:
        out.append("No cooker hood above the hob")
    return out


def finish(furniture_id: str, p: FurnitureParameters, parts: list[Component]) -> list[Component]:
    """Ready-made parts on the fronts: glass doors replace the board, a mirror is glued on it,
    and every door and drawer front gets the chosen handle. IDs derive from the front's key."""
    out: list[Component] = []
    fid = UUID(furniture_id)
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
        if p.handle_id and (is_door or is_drawer):
            across, along, stand = HANDLE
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


def build(furniture_type: str, parameters: FurnitureParameters, furniture_id: str,
          position=(0, 0, 0), previous: Furniture | None = None) -> Furniture:
    if furniture_type not in TEMPLATES:
        raise ValueError(f"Unsupported furniture type {furniture_type!r}")
    if furniture_type == "wardrobe":
        from app.domain.engines import wardrobe
        return wardrobe(parameters, furniture_id, position, previous)
    if furniture_type == "bed":
        parts = bed(parameters, furniture_id, previous)
    elif furniture_type == "desk":
        parts = desk(parameters, furniture_id, previous)
    elif furniture_type == "kitchen":
        parts = kitchen(parameters, furniture_id, previous)
    else:
        parts = cabinet(furniture_type, parameters, furniture_id, position, previous)
    parts = finish(furniture_id, parameters, parts)
    return Furniture(id=UUID(furniture_id), type=furniture_type,
                     name=TEMPLATES[furniture_type]["name"], parameters=parameters,
                     position_mm=position, components=parts)


def footprint(furniture: Furniture) -> tuple[float, float, float]:
    """Outer size in the room, fronts included (what must fit and not collide)."""
    p = furniture.parameters
    if furniture.type == "kitchen":  # fronts and handles stay behind the worktop edge
        return (p.width_mm, p.height_mm, p.depth_mm)
    return (p.width_mm, p.height_mm,
            p.depth_mm + (T if has_front(furniture.type, p) else 0))
