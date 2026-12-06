"""Plan geometry (X/Z floor plane, mm) for polygonal rooms and furniture rotated about Y.

Conventions match the frontend (frontend/src/lib/room.ts) so the server validates exactly what
the 3D view shows:
- a room outline is a simple polygon of (x, z) corners, wall i runs from corner i to i+1;
- a piece of furniture is placed by its back-left-bottom corner and rotated about the vertical
  axis through that corner by ``rotation_rad[1]`` (three.js convention): local (x, z) maps to
  world (px + x·cos + z·sin, pz − x·sin + z·cos);
- local +z is the furniture's depth, i.e. towards the room for a piece standing on a wall.
"""

from dataclasses import dataclass
from math import atan2, cos, degrees, hypot, sin

Point = tuple[float, float]
EPS = 1.0  # mm of tolerance: flush against a wall or a neighbour is not a collision


@dataclass(frozen=True)
class Wall:
    index: int
    a: Point
    b: Point
    length: float
    dir: Point
    normal: Point  # towards the inside of the room

    @property
    def angle_deg(self) -> float:
        """Direction of the wall in the plan, 0° = along +x."""
        return round(degrees(atan2(self.dir[1], self.dir[0])), 1)


def point_in_polygon(p: Point, poly: list[Point]) -> bool:
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        (xi, zi), (xj, zj) = poly[i], poly[j]
        if (zi > p[1]) != (zj > p[1]) and p[0] < (xj - xi) * (p[1] - zi) / (zj - zi) + xi:
            inside = not inside
        j = i
    return inside


def distance_to_outline(p: Point, poly: list[Point]) -> float:
    """Shortest distance from a point to the room's walls (mm)."""
    best = float("inf")
    for i, a in enumerate(poly):
        b = poly[(i + 1) % len(poly)]
        dx, dz = b[0] - a[0], b[1] - a[1]
        length2 = dx * dx + dz * dz or 1.0
        t = max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / length2))
        best = min(best, hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz))
    return best


def walls(outline: list[Point]) -> list[Wall]:
    out = []
    n = len(outline)
    for i, a in enumerate(outline):
        b = outline[(i + 1) % n]
        length = hypot(b[0] - a[0], b[1] - a[1]) or 1.0
        d = ((b[0] - a[0]) / length, (b[1] - a[1]) / length)
        normal = (d[1], -d[0])
        probe = ((a[0] + b[0]) / 2 + normal[0] * 10, (a[1] + b[1]) / 2 + normal[1] * 10)
        if not point_in_polygon(probe, outline):
            normal = (-d[1], d[0])
        out.append(Wall(i, tuple(a), tuple(b), length, d, normal))
    return out


def _cross(o: Point, a: Point, b: Point) -> float:
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def segments_cross(p1: Point, p2: Point, q1: Point, q2: Point) -> bool:
    """Proper crossing (touching at an end point or running along each other does not count)."""
    d1, d2 = _cross(q1, q2, p1), _cross(q1, q2, p2)
    d3, d4 = _cross(p1, p2, q1), _cross(p1, p2, q2)
    return ((d1 > 1e-9 and d2 < -1e-9) or (d1 < -1e-9 and d2 > 1e-9)) and \
        ((d3 > 1e-9 and d4 < -1e-9) or (d3 < -1e-9 and d4 > 1e-9))


def is_simple(outline: list[Point]) -> bool:
    """No two non-adjacent walls cross and no corner repeats."""
    n = len(outline)
    if len({(round(x, 3), round(z, 3)) for x, z in outline}) != n:
        return False
    edges = [(outline[i], outline[(i + 1) % n]) for i in range(n)]
    for i in range(n):
        for j in range(i + 1, n):
            if j == i + 1 or (i == 0 and j == n - 1):
                continue
            if segments_cross(*edges[i], *edges[j]):
                return False
    return True


def area(outline: list[Point]) -> float:
    s = 0.0
    for i, (x1, z1) in enumerate(outline):
        x2, z2 = outline[(i + 1) % len(outline)]
        s += x1 * z2 - x2 * z1
    return abs(s) / 2


def to_world(p: Point, position: tuple[float, float, float], rot_y: float) -> Point:
    c, s = cos(rot_y), sin(rot_y)
    return (position[0] + p[0] * c + p[1] * s, position[2] - p[0] * s + p[1] * c)


def local_rect(x0: float, z0: float, x1: float, z1: float, position, rot_y: float) -> list[Point]:
    return [to_world(p, position, rot_y) for p in ((x0, z0), (x1, z0), (x1, z1), (x0, z1))]


def footprint_rect(width: float, depth: float, position, rot_y: float, inset: float = 0) -> list[Point]:
    """World corners of a furniture footprint; ``inset`` shrinks it so touching is allowed."""
    return local_rect(inset, inset, width - inset, depth - inset, position, rot_y)


def _axes(poly: list[Point]):
    for i, a in enumerate(poly):
        b = poly[(i + 1) % len(poly)]
        yield (-(b[1] - a[1]), b[0] - a[0])


def convex_overlap(a: list[Point], b: list[Point]) -> bool:
    """Separating axis test for two convex polygons (strict: shared edges do not overlap)."""
    for axis in (*_axes(a), *_axes(b)):
        pa = [p[0] * axis[0] + p[1] * axis[1] for p in a]
        pb = [p[0] * axis[0] + p[1] * axis[1] for p in b]
        if max(pa) <= min(pb) + 1e-6 or max(pb) <= min(pa) + 1e-6:
            return False
    return True


def convex_inside(inner: list[Point], room: list[Point]) -> bool:
    """A convex shape lies inside a (possibly concave) room: its corners are inside, no wall
    crosses its edges and no room corner pokes into it."""
    if not all(point_in_polygon(p, room) for p in inner):
        return False
    n, m = len(inner), len(room)
    for i in range(n):
        for j in range(m):
            if segments_cross(inner[i], inner[(i + 1) % n], room[j], room[(j + 1) % m]):
                return False
    return not any(point_in_polygon(v, inner) for v in room)


def rotation_for_wall(w: Wall) -> float:
    """Y rotation that puts a piece's back against the wall with its front facing the room."""
    return atan2(w.normal[0], w.normal[1])


def wall_frame(w: Wall, offset: float, width: float) -> tuple[tuple[float, float, float], float]:
    """Origin (back-left corner) and rotation for a piece ``offset`` mm along the wall."""
    rot = rotation_for_wall(w)
    local_x = (cos(rot), -sin(rot))
    along = offset if local_x[0] * w.dir[0] + local_x[1] * w.dir[1] > 0 else offset + width
    return (round(w.a[0] + w.dir[0] * along), 0.0, round(w.a[1] + w.dir[1] * along)), rot


def opening_zone(w: Wall, offset: float, width: float, depth: float) -> list[Point]:
    """Area in front of a door or window that furniture must keep free."""
    p1 = (w.a[0] + w.dir[0] * offset, w.a[1] + w.dir[1] * offset)
    p2 = (p1[0] + w.dir[0] * width, p1[1] + w.dir[1] * width)
    return [p1, p2, (p2[0] + w.normal[0] * depth, p2[1] + w.normal[1] * depth),
            (p1[0] + w.normal[0] * depth, p1[1] + w.normal[1] * depth)]


def bounds(outline: list[Point]) -> tuple[float, float, float, float]:
    xs, zs = [p[0] for p in outline], [p[1] for p in outline]
    return min(xs), min(zs), max(xs), max(zs)
