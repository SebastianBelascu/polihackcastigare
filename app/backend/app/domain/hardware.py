"""Necesarul de cant, feronerie și accesorii de asamblare, derivat determinist din componentele
proiectului (snapshot-ul versiunii acceptate). Nu se ghicește nimic din chat: fiecare linie vine
din piesele modelate și din regulile de atelier de mai jos.

Reguli (standard de atelier, de verificat de tehnolog înainte de producție):
- Cant: muchiile vizibile ale fiecărei piese, după tipul ei (fronturile pe tot conturul, corpul pe
  muchia din față), + 10% adaos de prelucrare. Fronturi și blaturi 2 mm, restul 0,8 mm.
- Balamale aplicate cu amortizor: 2 până la 900 mm înălțime de ușă, 3 până la 1600, 4 până la
  2000, apoi 5. Ușile de sticlă primesc balamale pentru sticlă.
- Glisiere: o pereche pe sertar, lungimea standard cea mai mare care încape în adâncimea corpului.
  Unde sertarul are doar front modelat (bucătării, sisteme modulare), sertar metalic complet.
- Polițe mobile: 4 suporți. Polițe fixe, plafoane, baze, despărțitoare: confirmat 7x50, 2 pe
  capăt până la 400 mm adâncime, 3 până la 600, 4 peste; capac pentru fiecare confirmat.
- Spate HDF și funduri de sertar: un șurub 3,5x16 la 150 mm pe contur.
- Corpuri suspendate: 2 agățătoare reglabile și șina de perete pe lățimea corpului.
- Corpuri înalte (laterale de cel puțin 1500 mm): un kit anti-răsturnare.
"""

from collections import defaultdict
from math import ceil

FRONT_TYPES = {"door", "drawer_front", "filler"}
THICK_EDGE_TYPES = FRONT_TYPES | {"top", "countertop", "headboard", "footboard"}
EDGE_ALLOWANCE = 1.10
SLIDE_LENGTHS = (250, 300, 350, 400, 450, 500, 550, 600)
TALL_SIDE_MM = 1500
SCREW_SPACING_MM = 150

# Outline edges: 0 and 2 run along the width (2 = the far one), 1 and 3 along the height.
DEFAULT_EDGES = {
    "door": [0, 1, 2, 3], "drawer_front": [0, 1, 2, 3], "filler": [0, 1, 2, 3],
    "side": [1], "divider": [1],                     # SIDE rotation: outline x runs to the front
    "horizontal": [2], "shelf": [2],                 # FLAT rotation: outline y runs to the front
    "top": [1, 2, 3], "countertop": [1, 2, 3],       # front and both ends; back against the wall
    "headboard": [1, 2, 3], "footboard": [1, 2, 3],  # bottom edge stands on the floor
    "rail": [2], "drawer_side": [2], "drawer_back": [2],
}


def _size(c: dict) -> tuple[float, float]:
    xs = [q[0] for q in c["outline_mm"]]
    ys = [q[1] for q in c["outline_mm"]]
    return max(xs) - min(xs), max(ys) - min(ys)


def edges_for(component_type: str, explicit: list[int] | None) -> list[int]:
    """The edges that get banded: the component's own list when a designer set one, else the
    default for its type."""
    return list(explicit) if explicit else DEFAULT_EDGES.get(component_type, [])


def edge_length_mm(width: float, height: float, edges: list[int]) -> float:
    return sum(width if e % 2 == 0 else height for e in edges)


def hinges_per_door(height_mm: float) -> int:
    for limit, count in ((900, 2), (1600, 3), (2000, 4)):
        if height_mm <= limit:
            return count
    return 5


def slide_length(depth_mm: float) -> int:
    fitting = [s for s in SLIDE_LENGTHS if s <= depth_mm]
    return fitting[-1] if fitting else SLIDE_LENGTHS[0]


def screws_per_end(depth_mm: float) -> int:
    return 2 if depth_mm <= 400 else 3 if depth_mm <= 600 else 4


def _joint_depth(c: dict, width: float, height: float) -> float | None:
    """Depth of a board joined at both ends with confirmat, or None if it is not such a board."""
    t, name = c["type"], c.get("name", "")
    if t in ("horizontal", "top", "drawer_back"):
        return height
    if t == "divider":
        return width
    if t == "shelf" and ("drawer_shelf" in name or "shelf_rail" in name):
        return height  # fixed shelves in modular segments carry a drawer stack or a rail
    if t == "back" and float(c.get("thickness_mm", 0)) >= 10:
        return height  # a full board as back (desk modesty panel), not HDF
    return None


def hardware_lines(snapshot: dict, material_label=lambda material_id: "") -> list[dict]:
    """Edge banding, fittings and assembly hardware for every piece of furniture in the snapshot.
    Each line: category, code, name, unit ('m' or 'piece' or 'pair' or 'set'), quantity, basis."""
    edges: dict[tuple[str, str], float] = defaultdict(float)
    counts: dict[tuple[str, str, str, str], float] = defaultdict(float)
    basis: dict[tuple[str, str, str, str], list[str]] = defaultdict(list)

    def add(category, code, name, unit, quantity, why):
        if quantity <= 0:
            return
        key = (category, code, name, unit)
        counts[key] += quantity
        if why not in basis[key]:
            basis[key].append(why)

    for furniture in snapshot.get("furniture", []):
        comps = furniture.get("components", [])
        sides = [_size(c) for c in comps if c["type"] == "side" and c.get("kind", "board") == "board"]
        carcass_depth = max((w for w, _ in sides), default=500.0)
        has_boxes = any(c["type"] == "drawer_side" for c in comps)
        for c in comps:
            t, kind, name = c["type"], c.get("kind", "board"), c.get("name", "")
            w, h = _size(c)
            if kind == "board":
                length = edge_length_mm(w, h, edges_for(t, c.get("edge_banding")))
                if length:
                    thick = "2" if t in THICK_EDGE_TYPES else "0,8"
                    edges[(str(c.get("material_id")), thick)] += length
                depth = _joint_depth(c, w, h)
                if depth is not None:
                    n = 2 * screws_per_end(depth)
                    add("Feronerie", "FER-CONF-750", "Șurub confirmat 7x50 mm", "piece", n,
                        "2 capete × 2-4 pe capăt")
                    add("Accesorii", "ACC-CAP-CONF", "Capac plastic confirmat, culoarea plăcii",
                        "piece", n, "unul pe confirmat")
                if (t == "back" and depth is None) or t == "drawer_bottom":
                    add("Feronerie", "FER-SRB-3516", "Șurub pal 3,5x16 mm", "piece",
                        ceil(2 * (w + h) / SCREW_SPACING_MM), "spate HDF / fund sertar la 150 mm")
                if t == "back" and name.endswith("_upper_back"):
                    add("Feronerie", "FER-AGT-REG", "Agățătoare reglabilă corp suspendat",
                        "pair", 1, "o pereche pe corp suspendat")
                    add("Feronerie", "FER-SINA-PER", "Șină metalică de montaj pe perete", "m",
                        w / 1000, "lățimea corpului suspendat")
                if t == "plinth":
                    add("Accesorii", "ACC-CLIPS-PL", "Clips prindere plintă pe picior", "piece",
                        max(2, ceil(w / 400)), "minim 2 pe plintă, unul la 400 mm")
                if t == "rail":  # bed rails hang on hooks, no confirmat
                    add("Feronerie", "FER-PAT-CRL", "Feronerie prindere pat (cârlig, pereche)",
                        "pair", 2, "una la fiecare capăt de lonjeron")
            if t == "door":
                n = hinges_per_door(h)
                if kind == "glass":
                    add("Feronerie", "FER-BAL-STC", "Balama pentru ușă de sticlă, cu amortizor",
                        "piece", n, "2/3/4/5 după înălțimea ușii")
                else:
                    add("Feronerie", "FER-BAL-110", "Balama aplicată 110° cu amortizor + talpă",
                        "piece", n, "2/3/4/5 după înălțimea ușii")
                add("Feronerie", "FER-SRB-3516", "Șurub pal 3,5x16 mm", "piece", 4 * n,
                    "4 pe balama")
            if t == "drawer_front":
                length = slide_length(carcass_depth - 30)
                if has_boxes:
                    add("Feronerie", f"FER-GLS-{length}",
                        f"Glisiere telescopice cu amortizor L={length} mm", "pair", 1,
                        "o pereche pe sertar")
                    add("Feronerie", "FER-SRB-3516", "Șurub pal 3,5x16 mm", "piece", 12,
                        "8 pe glisiere + 4 la front")
                else:
                    add("Feronerie", f"FER-SRT-MET-{length}",
                        f"Sertar metalic cu glisiere și amortizor L={length} mm", "set", 1,
                        "sertarul are doar front modelat")
                    add("Feronerie", "FER-SRB-3516", "Șurub pal 3,5x16 mm", "piece", 8,
                        "prindere sertar metalic")
            if t == "shelf" and _joint_depth(c, w, h) is None:
                if "open_shelf" in name:
                    add("Feronerie", "FER-CONS-ASC", "Consolă ascunsă pentru raft de perete",
                        "piece", 2, "2 pe raft deschis")
                elif kind == "glass":
                    add("Accesorii", "ACC-SUP-STC", "Suport poliță sticlă Ø5 cu ventuză",
                        "piece", 4, "4 pe poliță")
                else:
                    add("Accesorii", "ACC-SUP-POL", "Suport poliță metalic Ø5", "piece", 4,
                        "4 pe poliță mobilă")
            if t == "rail" and kind == "hardware":
                add("Accesorii", "ACC-SUP-BARA", "Suport bară haine (pereche)", "pair", 1,
                    "o pereche pe bară")
            if t == "mirror":
                add("Accesorii", "ACC-ADEZ-OGL", "Adeziv pentru oglinzi (cartuș 290 ml)",
                    "piece", 1, "un cartuș pe oglindă")
        tall = sum(1 for _, side_h in sides if side_h >= TALL_SIDE_MM)
        if tall:
            add("Accesorii", "ACC-ANTI-RAS", "Kit fixare anti-răsturnare de perete", "set",
                ceil(tall / 2), "unul pe corp înalt")

    lines = []
    for (material_id, thick), mm in sorted(edges.items(), key=lambda kv: (kv[0][1], kv[0][0])):
        label = material_label(material_id)
        lines.append({"category": "Cant", "code": f"CANT-ABS-{thick.replace(',', '')}",
                      "name": f"Cant ABS 22x{thick} mm" + (f" — {label}" if label else ""),
                      "unit": "m", "quantity": ceil(mm * EDGE_ALLOWANCE / 1000),
                      "material_id": material_id, "basis": "muchii vizibile + 10% adaos"})
    order = {"Feronerie": 0, "Accesorii": 1}
    for (category, code, name, unit), quantity in sorted(
            counts.items(), key=lambda kv: (order[kv[0][0]], kv[0][1])):
        q = round(quantity, 2) if unit == "m" else int(round(quantity))
        lines.append({"category": category, "code": code, "name": name, "unit": unit,
                      "quantity": q, "basis": "; ".join(basis[(category, code, name, unit)])})
    return lines
