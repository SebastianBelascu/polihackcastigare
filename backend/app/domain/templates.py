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
    "tv_unit": {"name": "Comodă TV", "limits": {"width": (1000, 2400), "height": (350, 700),
                                                "depth": (350, 550)},
                "shelves": (0, 1), "doors": (0, 4), "drawers": (0, 0),
                "defaults": {"width_mm": 1600, "height_mm": 500, "depth_mm": 400,
                             "shelves": 1, "doors": 2}},
}


FIXED_PANEL_LABELS = {"left": "Lateral stânga", "right": "Lateral dreapta", "bottom": "Bază", "top": "Blat",
           "back": "Spate", "separator": "Separator sertare", "headboard": "Tăblie cap",
           "footboard": "Tăblie picioare", "rail_left": "Lonjeron stânga",
           "rail_right": "Lonjeron dreapta", "rail_center": "Lonjeron mijloc",
           "modesty": "Panou frontal"}


def panel_label(key: str) -> str:
    bits = key.split("_")
    if key in FIXED_PANEL_LABELS:
        return FIXED_PANEL_LABELS[key]
    if bits[0] == "shelf":
        return f"Poliță {bits[-1]}" + (f" (col. {bits[1]})" if len(bits) == 3 else "")
    if bits[0] == "door" and len(bits) == 2:
        return f"Ușă {bits[1]}"
    if bits[0] == "divider" and len(bits) == 2:
        return f"Montant {bits[1]}"
    if bits[0] == "drawer" and len(bits) in (2, 3):
        sub = {"left": "lateral stânga", "right": "lateral dreapta", "back": "spate",
               "bottom": "fund"}
        return f"Sertar {bits[1]}" + (f" — {sub[bits[2]]}" if len(bits) == 3 else " — front")
    return key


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

    def panel(key, kind, width, height, thickness, origin, rotation=(0, 0, 0), back=False):
        cid = uuid5(UUID(furniture_id), key)
        material = p.back_material_id if back else p.material_id
        previous_material = ((previous.parameters.back_material_id if back
                              else previous.parameters.material_id) if previous else None)
        if str(cid) in old and previous and material == previous_material:
            material = old[str(cid)].material_id
        parts.append(Component(
            id=cid, type=kind, name=key,
            outline_mm=[(0, 0), (width, 0), (width, height), (0, height)],
            thickness_mm=thickness, position_mm=origin, rotation_rad=rotation,
            material_id=material))
    return panel


def build_carcass(panel, w: float, h: float, d: float) -> None:
    panel("left", "side", d, h, T, (T, 0, 0), SIDE)
    panel("right", "side", d, h, T, (w, 0, 0), SIDE)
    panel("bottom", "horizontal", w - 2*T, d, T, (T, T, 0), FLAT)
    panel("top", "horizontal", w - 2*T, d, T, (T, h, 0), FLAT)
    panel("back", "back", w, h, BACK, (0, 0, 0), back=True)


def wardrobe(parameters: FurnitureParameters, furniture_id: str, position=(0, 0, 0),
             previous: Furniture | None = None) -> Furniture:
    """Regenerate dependent panels, preserving IDs and per-panel material overrides."""
    p = parameters
    w, h, d = p.width_mm, p.height_mm, p.depth_mm
    parts: list[Component] = []
    panel = _factory(p, furniture_id, previous, parts)

    # Local XY panel extrusion along Z; rotations place boards in the cabinet frame.
    build_carcass(panel, w, h, d)
    for i in range(p.shelves):
        y = T + (h - 2*T) * (i + 1) / (p.shelves + 1)
        panel(f"shelf_{i+1}", "shelf", w - 2*T, d - BACK, T,
              (T, y, BACK), FLAT)
    for i in range(p.doors):
        door_w = (w - (p.doors + 1)*GAP) / p.doors
        panel(f"door_{i+1}", "door", door_w, h - 2*GAP, T,
              (GAP + i*(door_w + GAP), GAP, d))
    return Furniture(id=UUID(furniture_id), parameters=p, position_mm=position, components=parts)


def cabinet(furniture_type: str, p: FurnitureParameters, furniture_id: str,
            previous: Furniture | None) -> list[Component]:
    w, h, d = p.width_mm, p.height_mm, p.depth_mm
    parts: list[Component] = []
    panel = _factory(p, furniture_id, previous, parts)
    build_carcass(panel, w, h, d)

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
    panel("top", "top", w, d, T, (0, h, 0), FLAT)
    panel("left", "side", d, h - T, T, (T, 0, 0), SIDE)
    panel("right", "side", d, h - T, T, (w, 0, 0), SIDE)
    panel("modesty", "back", w - 2*T, 350, T, (T, h - T - 350, 60))
    return parts


def build(furniture_type: str, parameters: FurnitureParameters, furniture_id: str,
          position=(0, 0, 0), previous: Furniture | None = None) -> Furniture:
    if furniture_type not in TEMPLATES:
        raise ValueError(f"Unsupported furniture type {furniture_type!r}")
    if furniture_type == "wardrobe":
        return wardrobe(parameters, furniture_id, position, previous)
    if furniture_type == "bed":
        parts = bed(parameters, furniture_id, previous)
    elif furniture_type == "desk":
        parts = desk(parameters, furniture_id, previous)
    else:
        parts = cabinet(furniture_type, parameters, furniture_id, previous)
    return Furniture(id=UUID(furniture_id), type=furniture_type,
                     name=TEMPLATES[furniture_type]["name"], parameters=parameters,
                     position_mm=position, components=parts)


def footprint(furniture: Furniture) -> tuple[float, float, float]:
    """Outer size in the room, fronts included (what must fit and not collide)."""
    p = furniture.parameters
    return (p.width_mm, p.height_mm,
            p.depth_mm + (T if has_front(furniture.type, p) else 0))
