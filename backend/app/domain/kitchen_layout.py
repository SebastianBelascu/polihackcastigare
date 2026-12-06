"""A whole kitchen from a few choices: the walls it runs along (one, an L over two adjacent walls
or a U over three), the appliances and the style. The plan says, for each wall, where the run
starts, its units left to right and how far its worktop goes on, so the runs meet in the corners:

- each corner is filled by one run's corner unit (corner_base, its blind side towards the corner);
- the other run stops 650 mm before that corner (in front of the blind side) and carries its
  worktop on by 50 mm, so the two worktops meet; a filler closes the gap below;
- the appliances go on the longest run, the fridge (and the oven column) at its open end;
- every other run is drawers and cupboards.

The same rules as the kitchen form in the frontend (frontend/src/lib/kitchen.ts).
"""

from dataclasses import dataclass, field
from math import ceil

from app.domain.geometry import Wall

CORNER_GAP_MM = 650        # worktop depth (600) + 50: where the other run stops
WORKTOP_JOIN_MM = 50       # its worktop goes on by this much to meet the corner run's worktop
CORNER_MM = 1000           # corner unit width (900-1200)
DOOR_MARGIN_MM = 100       # kept free next to a door
MAIN_CAP_MM = 4200         # default length of the appliance run
SIDE_CAP_MM = 2400         # default length of any other run with an open end
APPLIANCES = ("fridge", "oven", "hob", "sink", "dishwasher", "hood")


@dataclass
class Run:
    wall_index: int
    offset_mm: float                     # where the piece starts along the wall (worktop included)
    width_mm: float                      # units only
    modules: list[dict]                  # left to right, as the template wants them
    worktop_ends_mm: list[float] = field(default_factory=list)


def _m(kind: str, width: float, upper: str) -> dict:
    return {"type": kind, "width_mm": round(width), "upper": upper}


def fillers(rest: float, upper: str) -> list[dict]:
    """Drawers and cupboards for ``rest`` mm, 300-1200 mm each (drawers first)."""
    rest = round(rest)
    if rest < 300:
        return []
    n = ceil(rest / 900)
    w = rest // n
    return [_m("base_drawers" if i % 2 == 0 else "base_doors", rest - w * (n - 1) if i == n - 1 else w,
               upper) for i in range(n)]


def appliance_units(apps: set[str], length: float, upper: str, tall_oven: bool) -> list[dict] | None:
    """The appliance run, fridge first: tall units, sink + dishwasher, worktop, hob (hood above),
    oven. None if the appliances do not fit in ``length``."""
    head, tail = [], []
    if "fridge" in apps:
        head.append(_m("fridge_tall", 650, "none"))
    if "oven" in apps and tall_oven:
        head.append(_m("oven_tower", 600, "none"))
    if "sink" in apps:
        head.append(_m("sink_base", 800, upper))
    if "dishwasher" in apps:
        head.append(_m("dishwasher", 600, upper))
    if "hob" in apps:
        tail.append(_m("hob_base", 600, "hood" if "hood" in apps else upper))
    if "oven" in apps and not tall_oven:
        tail.append(_m("oven_base", 600, upper))
    rest = round(length - sum(m["width_mm"] for m in head + tail))
    if rest < 0:
        return None
    if 0 < rest < 300:
        grow = next((m for m in reversed(head + tail)
                     if m["type"] in ("sink_base", "hob_base") and m["width_mm"] + rest <= 1200), None)
        if not grow:
            return None
        grow["width_mm"] += rest
        rest = 0
    fill = fillers(rest, upper)
    # the first cupboard keeps worktop free between the sink and the hob
    return head + fill[:1] + tail + fill[1:]


def _corner_ends(walls: dict[int, Wall], order: list[int], host_of) -> dict[int, dict[str, str]]:
    """For each wall, what each end ("a" = its first corner, "b" = its second) is: "host" (its
    corner unit fills that corner), "stop" (it stops before the other run's corner unit) or open."""
    n_walls = len(walls)
    ends = {w: {"a": "open", "b": "open"} for w in order}
    for i in range(len(order) - 1):
        first, second = order[i], order[i + 1]
        if second == (first + 1) % n_walls:
            at_first, at_second = "b", "a"
        elif second == (first - 1) % n_walls:
            at_first, at_second = "a", "b"
        else:
            raise ValueError(f"Walls {first} and {second} do not meet in a corner; pick adjacent "
                             "walls in order around the room")
        host = host_of(first, second)
        ends[first][at_first] = "host" if host == first else "stop"
        ends[second][at_second] = "host" if host == second else "stop"
    return ends


def plan_kitchen(walls: list[Wall], order: list[int], lengths: list[float | None],
                 apps: set[str], upper: str = "cabinet", tall_oven: bool = True,
                 openings: list | None = None) -> list[Run]:
    """The runs of a straight (1 wall), L (2) or U (3 walls, in order around the room) kitchen."""
    by_index = {w.index: w for w in walls}
    if not 1 <= len(order) <= 3 or len(set(order)) != len(order):
        raise ValueError("A kitchen runs along 1, 2 (L) or 3 (U) different walls")
    if any(w not in by_index for w in order):
        raise ValueError(f"The room has walls 0-{len(walls) - 1}")
    lengths = list(lengths or []) + [None] * len(order)
    # The appliances go on the run with the most room for them (a U's middle loses two corner
    # units); if they fit nowhere, the fridge and the oven column move to the open end of another
    # run. The first plan that works wins; otherwise the reason of the first try is reported.
    def room_for(w):
        if len(order) == 3 and w == order[1]:
            return by_index[w].length - 2 * CORNER_MM
        return by_index[w].length - (CORNER_GAP_MM if len(order) > 1 else 0)
    candidates = sorted(order, key=room_for, reverse=True)
    first_error = None
    for split in (False, True) if len(order) > 1 else (False,):
        for main in candidates:
            try:
                return _plan(by_index, order, lengths, apps, upper, tall_oven, openings, main, split)
            except ValueError as e:
                first_error = first_error or e
    raise first_error


def _plan(by_index, order, lengths, apps, upper, tall_oven, openings, main, split) -> list[Run]:
    if len(order) == 3:
        def host_of(a, b):
            return order[1]
    else:
        def host_of(a, b):
            return b if a == main else a
    ends = _corner_ends(by_index, order, host_of)
    # split: the tall units go to the open end of another run (the first one that has one)
    talls = []
    if split:
        if "fridge" in apps:
            talls.append(_m("fridge_tall", 650, "none"))
        if "oven" in apps and tall_oven:
            talls.append(_m("oven_tower", 600, "none"))
    main_apps = apps - ({"fridge"} | ({"oven"} if tall_oven else set())) if split else apps
    tall_run = next((w for w in order if w != main and "open" in ends[w].values()), None) if talls else None
    if talls and tall_run is None:
        raise ValueError("No run has a free end for the fridge")
    runs = []
    for i, w in enumerate(order):
        wall, end = by_index[w], ends[w]
        gap = {k: CORNER_GAP_MM if end[k] == "stop" else 0.0 for k in "ab"}
        ext = {k: WORKTOP_JOIN_MM if end[k] == "stop" else 0.0 for k in "ab"}
        corners_here = [k for k in "ab" if end[k] != "open"]
        both = len(corners_here) == 2
        # the run grows from its corner (or from the wall's first corner) towards the open end
        anchor = "a" if end["a"] != "open" or not corners_here else "b"
        available = wall.length - gap["a"] - gap["b"]
        # stop before the first door on the way to the open end
        for d in (o for o in openings or [] if o.type == "door" and o.wall_index == w):
            if anchor == "a" and d.offset_mm + d.width_mm > gap["a"]:
                available = min(available, d.offset_mm - DOOR_MARGIN_MM - gap["a"])
            elif anchor == "b" and d.offset_mm < wall.length - gap["b"]:
                available = min(available, wall.length - gap["b"]
                                - (d.offset_mm + d.width_mm) - DOOR_MARGIN_MM)
        cap = available if both else (MAIN_CAP_MM if w in (main, tall_run) else SIDE_CAP_MM)
        length = round(min(available, lengths[i] or cap))
        if length < 900:
            raise ValueError(f"Wall {w} has only {max(0, round(available))} mm free for the kitchen")
        hosts = [k for k in "ab" if end[k] == "host"]
        corner = {k: CORNER_MM for k in hosts}
        here = talls if w == tall_run else []
        middle = length - sum(corner.values()) - sum(m["width_mm"] for m in here)
        if w == main:
            units = appliance_units(main_apps, middle, upper, tall_oven and not split)
            if units is None:
                raise ValueError(f"The appliances do not fit on wall {w} ({length} mm): make that "
                                 "run longer or leave an appliance out")
        else:
            rest = round(middle)
            if rest < 0:
                raise ValueError(f"Wall {w} ({length} mm) is too short for the fridge and oven column")
            if 0 < rest < 300:          # too little for a cupboard: wider corner units first
                for k in hosts:
                    add = min(1200 - corner[k], rest)
                    corner[k] += add
                    rest -= add
            if 0 < rest < 300:
                if both:
                    raise ValueError(f"Wall {w}: {length} mm between the corner units leaves "
                                     f"{rest} mm, too little for a unit")
                length -= rest          # an open end can simply stop shorter
                rest = 0
            units = here + fillers(rest, upper)       # tall units first = at the open end below
        # tall units (fridge first) at the open end, away from the corner: units are listed open
        # end first, so they run from the open end towards the corner
        if end["a"] != "open" and end["b"] == "open":
            units = units[::-1]
        seq = (([_m("corner_base", corner["a"], upper)] if "a" in hosts else []) + units
               + ([_m("corner_base", corner["b"], upper)] if "b" in hosts else []))
        if anchor == "a":
            start = gap["a"]
        else:
            start = wall.length - gap["b"] - length
        forward = _forward(wall)
        modules = seq if forward else seq[::-1]
        left, right = (ext["a"], ext["b"]) if forward else (ext["b"], ext["a"])
        runs.append(Run(wall_index=w, offset_mm=round(start - ext["a"]), width_mm=length,
                        modules=modules, worktop_ends_mm=[left, right] if left or right else []))
    return runs


def _forward(wall: Wall) -> bool:
    """True when a piece on this wall has its first unit (left) at the wall's first corner: the
    same test as geometry.wall_frame (the piece's x axis along the wall's direction)."""
    nx, nz = wall.normal
    dx, dz = wall.dir
    return nz * dx - nx * dz > 0


def island_units(width: float) -> list[dict]:
    return fillers(width, "none")
