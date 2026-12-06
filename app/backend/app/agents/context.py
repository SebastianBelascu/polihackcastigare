"""What the design agent gets up front, in its first message: the project, the catalog and the
template limits, read through the same MCP tools it could call, but compacted.

The full tool results are large (every panel outline of every piece, every catalog row with all of
its properties): sent on every model call they cost ~15k tokens and three extra model round trips
before the first proposal. Here the agent gets what it needs to decide and to fill parameters
(IDs, sizes, limits, unit types); the tools stay available for anything else.
"""

from collections import Counter, defaultdict
from math import degrees

# parameter values that only repeat the defaults: left out of the summary of a piece
EMPTY = (None, [], {}, "")
PARAM_DEFAULTS = {"lift_mm": 0, "overhang_mm": 0, "island": False, "door_style": "panel"}


def _round(v):
    if isinstance(v, float):
        return round(v) if abs(v - round(v)) < 0.05 else round(v, 1)
    if isinstance(v, list):
        return [_round(x) for x in v]
    if isinstance(v, dict):
        return {k: _round(x) for k, x in v.items()}
    return v


def _params(p: dict) -> dict:
    return {k: _round(v) for k, v in p.items()
            if v not in EMPTY and PARAM_DEFAULTS.get(k, object()) != v}


def project(state: dict) -> dict:
    """get_project_state without panel geometry: each piece by type, size, place and parameters."""
    selected = set(state.get("selected_component_ids") or [])
    pieces, picked = [], []
    for f in state.get("furniture") or []:
        comps = f.get("components") or []
        p = f.get("parameters") or {}
        pieces.append({
            "id": f["id"], "type": f.get("type"), "name": f.get("name"),
            "position_mm": _round(f.get("position_mm")),
            "rotation_deg": f.get("rotation_deg", round(degrees((f.get("rotation_rad") or [0, 0, 0])[1]), 1)),
            "footprint_mm": f.get("footprint_mm"),
            "parameters": _params(p),
            "parts": dict(Counter(c.get("type") for c in comps)),
        })
        picked += [{"id": c["id"], "name": c.get("name"), "type": c.get("type"),
                    "furniture_id": f["id"]} for c in comps if c["id"] in selected]
    room = state.get("room")
    out = {"version_id": state.get("version_id"), "furniture": pieces,
           "selected_components": picked}
    if room:
        out["room"] = {k: _round(room.get(k)) for k in ("width_mm", "depth_mm", "height_mm",
                                                         "outline_mm", "measurements_status")}
        out["room_walls"] = state.get("room_walls") or []
    else:
        out["room"] = None
    if state.get("requirements"):
        out["requirements"] = state["requirements"]
    return out


def _material_kind(m: dict) -> str:
    kind = (m.get("properties") or {}).get("kind")
    if kind:
        return kind
    t = m.get("thickness_mm") or 0
    return "countertop" if t >= 30 else "back" if t <= 8 else "board"


def catalog(cat: dict) -> dict:
    """get_catalog grouped by use, one line of facts per row."""
    materials = []
    for mid, m in (cat.get("materials") or {}).items():
        props = m.get("properties") or {}
        materials.append({
            "id": m.get("id", mid), "name": props.get("label_ro") or m.get("name"),
            "code": m.get("name"), "kind": _material_kind(m),
            "thickness_mm": _round(m.get("thickness_mm")),
            "sheet_mm": _round([m.get("sheet_width_mm"), m.get("sheet_length_mm")]),
            "in_stock": (m.get("stock_quantity") or 0) > 0,
        })
    parts, modules, families = [], [], []
    segments = defaultdict(list)
    for r in cat.get("component_types") or []:
        props = {k: v for k, v in (r.get("properties") or {}).items() if k != "demo"}
        role = r.get("role")
        if role == "kitchen_module":
            spec = {"type": props.get("module") or r["key"], "name": r["name"],
                    "kind": props.get("kind")}
            if props.get("widths_mm"):
                spec["widths_mm"] = props["widths_mm"]
            else:
                spec["width_mm"] = [props.get("min_width_mm"), props.get("max_width_mm")]
            for k in ("appliances", "min_height_mm", "drawers", "note"):
                if props.get(k):
                    spec[k] = props[k]
            modules.append(spec)
        elif role == "modular_family":
            families.append({"family": props.get("family") or r["key"], "name": r["name"],
                             **{k: props[k] for k in ("height_mm", "depth_mm", "lift_mm",
                                                       "plinth_mm", "open", "room") if k in props}})
        elif role == "modular_segment":
            seg = {"type": props.get("segment") or r["key"], "name": r["name"],
                   "part": props.get("part"),
                   "width_mm": [props.get("min_width_mm"), props.get("max_width_mm")]}
            seg.update({k: v for k, v in props.items() if k not in (
                "segment", "family", "part", "width_mm", "min_width_mm", "max_width_mm")})
            segments[props.get("family")].append(seg)
        else:
            parts.append({"key": r["key"], "name": r["name"], "role": role,
                          "size_mm": _round([r.get("width_mm"), r.get("height_mm"), r.get("depth_mm")]),
                          **({"price_lei": r["price_minor"] / 100} if r.get("price_minor") else {})})
    for f in families:
        f["segments"] = segments.get(f["family"], [])
    accessories = [{"id": a["id"], "name": a["name"], "category": a.get("category"),
                    "price_lei": (a.get("price_minor") or 0) / 100,
                    "unit": a.get("unit", "piece")}
                   for a in cat.get("accessories") or []]
    return {"materials": materials, "accessories": accessories, "kitchen_modules": modules,
            "modular_families": families, "parts": parts}


def rules(r: dict) -> dict:
    """get_construction_rules: the workshop limits and each template's limits and defaults."""
    templates = {}
    for name, t in (r.get("templates") or {}).items():
        templates[name] = {k: v for k, v in t.items() if k in (
            "limits_mm", "shelves", "doors", "drawers", "defaults")}
    return {"rules": {k: v for k, v in r.items() if k not in ("templates", "demo")},
            "templates": templates}


def design_context(state: dict, cat: dict, construction: dict) -> dict:
    return {"project": project(state), "catalog": catalog(cat), **rules(construction)}
