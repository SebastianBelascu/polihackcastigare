// Geometria camerei în plan (X/Z, mm). Folosită de plan, de snap-ul din preview și de mock.
// Validarea autoritară rămâne în backend; aici e doar pentru UX.

import type { RoomGeometry, RoomOpening, Vec2, Vec3 } from '../contract/snapshot';

export function rectOutline(w: number, l: number): Vec2[] {
  return [[0, 0], [w, 0], [w, l], [0, l]];
}

/** Cameră în L: din dreptunghiul w×l se taie colțul din dreapta-față (cw×cl). */
export function lOutline(w: number, l: number, cw: number, cl: number): Vec2[] {
  return [[0, 0], [w, 0], [w, l - cl], [w - cw, l - cl], [w - cw, l], [0, l]];
}

export interface Wall {
  index: number;
  a: Vec2;
  b: Vec2;
  length: number;
  dir: Vec2;
  normal: Vec2; // spre interior
}

export function walls(outline: Vec2[]): Wall[] {
  return outline.map((a, i) => {
    const b = outline[(i + 1) % outline.length];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const dir: Vec2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    let normal: Vec2 = [dir[1], -dir[0]];
    const mid: Vec2 = [(a[0] + b[0]) / 2 + normal[0] * 10, (a[1] + b[1]) / 2 + normal[1] * 10];
    if (!pointInPolygon(mid, outline)) normal = [-dir[1], dir[0]];
    return { index: i, a, b, length, dir, normal };
  });
}

export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function bounds(poly: Vec2[]) {
  const xs = poly.map((p) => p[0]);
  const zs = poly.map((p) => p[1]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
}

export function area(poly: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i];
    const [x2, z2] = poly[(i + 1) % poly.length];
    s += x1 * z2 - x2 * z1;
  }
  return Math.abs(s) / 2;
}

export interface Box {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export const overlaps = (a: Box, b: Box) => a.minX < b.maxX - 1 && a.maxX > b.minX + 1 && a.minZ < b.maxZ - 1 && a.maxZ > b.minZ + 1;

/** Un punct local al corpului (x pe lățime, z pe adâncime) în coordonatele camerei. */
export function toWorld(p: Vec2, position: Vec3, rotY: number): Vec2 {
  const c = Math.cos(rotY);
  const s = Math.sin(rotY);
  return [position[0] + p[0] * c + p[1] * s, position[2] - p[0] * s + p[1] * c];
}

export function boxOf(points: Vec2[]): Box {
  const xs = points.map((p) => p[0]);
  const zs = points.map((p) => p[1]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
}

/** Amprenta corpului pe podea. */
export function footprint(width: number, depth: number, position: Vec3, rotY: number): Box {
  return boxOf([[0, 0], [width, 0], [width, depth], [0, depth]].map((p) => toWorld(p as Vec2, position, rotY)));
}

/** Zona din fața corpului pe care o măturează ușile (adâncime = lățimea unei uși). */
export function swingZone(width: number, depth: number, swing: number, position: Vec3, rotY: number): Box {
  return boxOf([[0, depth], [width, depth], [width, depth + swing], [0, depth + swing]].map((p) => toWorld(p as Vec2, position, rotY)));
}

export function openingSpan(wall: Wall, o: RoomOpening): [Vec2, Vec2] {
  const p1: Vec2 = [wall.a[0] + wall.dir[0] * o.offset_mm, wall.a[1] + wall.dir[1] * o.offset_mm];
  const p2: Vec2 = [p1[0] + wall.dir[0] * o.width_mm, p1[1] + wall.dir[1] * o.width_mm];
  return [p1, p2];
}

/** Zone care trebuie lăsate libere: deschiderea ușii camerei și fața ferestrei. */
export function keepOutZones(g: RoomGeometry): { box: Box; opening: RoomOpening }[] {
  const ws = walls(g.outline_mm);
  return g.openings.map((o) => {
    const wall = ws[o.wall_index % ws.length];
    const depth = o.type === 'door' ? o.width_mm : 300;
    const [p1, p2] = openingSpan(wall, o);
    const p3: Vec2 = [p2[0] + wall.normal[0] * depth, p2[1] + wall.normal[1] * depth];
    return { opening: o, box: boxOf([p1, p2, p3]) };
  });
}

/** Rotația (Y) care întoarce fața corpului spre interior, lipit de peretele dat. */
export function rotationForWall(w: Wall): number {
  return Math.atan2(w.normal[0], w.normal[1]);
}

/** Originea corpului (colțul stânga-spate) pentru o poziție de-a lungul peretelui. */
export function originOnWall(w: Wall, offset: number, width: number): Vec3 {
  const rot = rotationForWall(w);
  const localX: Vec2 = [Math.cos(rot), -Math.sin(rot)];
  const same = localX[0] * w.dir[0] + localX[1] * w.dir[1] > 0;
  const along = same ? offset : offset + width;
  return [Math.round(w.a[0] + w.dir[0] * along), 0, Math.round(w.a[1] + w.dir[1] * along)];
}

/** Lipește amprenta de pereții apropiați (doar preview; serverul validează). */
export function snapPosition(width: number, depth: number, position: Vec3, rotY: number, outline: Vec2[], threshold = 150): Vec3 {
  const b = footprint(width, depth, position, rotY);
  const xs = [...new Set(outline.map((v) => v[0]))];
  const zs = [...new Set(outline.map((v) => v[1]))];
  const best = (lo: number, hi: number, lines: number[]) => {
    let shift = 0;
    let dist = threshold;
    for (const line of lines)
      for (const edge of [lo, hi]) {
        const d = Math.abs(line - edge);
        if (d < dist) {
          dist = d;
          shift = line - edge;
        }
      }
    return shift;
  };
  const dx = best(b.minX, b.maxX, xs);
  const dz = best(b.minZ, b.maxZ, zs);
  return [Math.round((position[0] + dx) / 10) * 10, position[1], Math.round((position[2] + dz) / 10) * 10];
}

export const cm = (mm: number) => `${Math.round(mm / 10)} cm`;
