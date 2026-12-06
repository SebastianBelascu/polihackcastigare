import type { FurnitureModule, Opening, Room, Rotation, Vec2 } from '../types';

export function rectRoom(w: number, l: number): Vec2[] {
  return [[0, 0], [w, 0], [w, l], [0, l]];
}

/** Cameră în L: din dreptunghiul w×l se taie colțul din dreapta-jos (cw×cl). */
export function lRoom(w: number, l: number, cw: number, cl: number): Vec2[] {
  return [[0, 0], [w, 0], [w, l - cl], [w - cw, l - cl], [w - cw, l], [0, l]];
}

export interface Wall {
  index: number;
  a: Vec2;
  b: Vec2;
  length: number;
  dir: Vec2; // vector unitar a -> b
  normal: Vec2; // vector unitar spre interiorul camerei
}

export function walls(room: Pick<Room, 'vertices'>): Wall[] {
  const v = room.vertices;
  return v.map((a, i) => {
    const b = v[(i + 1) % v.length];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const dir: Vec2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    let normal: Vec2 = [dir[1], -dir[0]];
    const mid: Vec2 = [(a[0] + b[0]) / 2 + normal[0] * 10, (a[1] + b[1]) / 2 + normal[1] * 10];
    if (!pointInPolygon(mid, v)) normal = [-dir[1], dir[0]];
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

export function footprint(m: Pick<FurnitureModule, 'x' | 'z' | 'w' | 'd' | 'rot'>): Box {
  const side = m.rot === 90 || m.rot === 270;
  const sx = side ? m.d : m.w;
  const sz = side ? m.w : m.d;
  return { minX: m.x - sx / 2, maxX: m.x + sx / 2, minZ: m.z - sz / 2, maxZ: m.z + sz / 2 };
}

const overlaps = (a: Box, b: Box) => a.minX < b.maxX && a.maxX > b.minX && a.minZ < b.maxZ && a.maxZ > b.minZ;

export function rotationFacing(n: Vec2): Rotation {
  if (Math.abs(n[0]) > Math.abs(n[1])) return n[0] > 0 ? 90 : 270;
  return n[1] > 0 ? 0 : 180;
}

/** Zone care trebuie lăsate libere: deschiderea ușilor și fața ferestrelor (pentru module înalte). */
export function keepOutZones(room: Room): { box: Box; opening: Opening }[] {
  const ws = walls(room);
  return room.openings.map((o) => {
    const wall = ws[o.wall % ws.length];
    const depth = o.type === 'door' ? o.width : 300;
    const p1: Vec2 = [wall.a[0] + wall.dir[0] * o.offset, wall.a[1] + wall.dir[1] * o.offset];
    const p2: Vec2 = [p1[0] + wall.dir[0] * o.width, p1[1] + wall.dir[1] * o.width];
    const p3: Vec2 = [p2[0] + wall.normal[0] * depth, p2[1] + wall.normal[1] * depth];
    const xs = [p1[0], p2[0], p3[0]];
    const zs = [p1[1], p2[1], p3[1]];
    return {
      opening: o,
      box: { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) },
    };
  });
}

export type Problem = { kind: 'outside' | 'collision' | 'door' | 'window'; withId?: string };

export function problemsFor(m: FurnitureModule, room: Room, others: FurnitureModule[]): Problem[] {
  const b = footprint(m);
  const out: Problem[] = [];
  const e = 1;
  const corners: Vec2[] = [
    [b.minX + e, b.minZ + e], [b.maxX - e, b.minZ + e], [b.maxX - e, b.maxZ - e], [b.minX + e, b.maxZ - e],
  ];
  if (!corners.every((c) => pointInPolygon(c, room.vertices))) out.push({ kind: 'outside' });
  for (const o of others) if (o.id !== m.id && overlaps(b, footprint(o))) out.push({ kind: 'collision', withId: o.id });
  for (const z of keepOutZones(room)) {
    if (!overlaps(b, z.box)) continue;
    if (z.opening.type === 'door') out.push({ kind: 'door' });
    else if (m.h > (z.opening.sill ?? 900)) out.push({ kind: 'window' });
  }
  return out;
}

export function describeProblem(p: Problem): string {
  switch (p.kind) {
    case 'outside': return 'iese din cameră';
    case 'collision': return 'se suprapune cu alt corp';
    case 'door': return 'blochează deschiderea ușii';
    case 'window': return 'acoperă fereastra';
  }
}

/** Lipește marginile corpului de pereții apropiați, apoi rotunjește la 10 mm. */
export function snapToWalls(m: FurnitureModule, room: Room, threshold = 120): { x: number; z: number } {
  const b = footprint(m);
  const xs = [...new Set(room.vertices.map((v) => v[0]))];
  const zs = [...new Set(room.vertices.map((v) => v[1]))];
  let { x, z } = m;
  const bestShift = (lo: number, hi: number, lines: number[]) => {
    let best = 0;
    let bestDist = threshold;
    for (const line of lines) {
      for (const edge of [lo, hi]) {
        const d = Math.abs(line - edge);
        if (d < bestDist) { bestDist = d; best = line - edge; }
      }
    }
    return best;
  };
  x += bestShift(b.minX, b.maxX, xs);
  z += bestShift(b.minZ, b.maxZ, zs);
  return { x: Math.round(x / 10) * 10, z: Math.round(z / 10) * 10 };
}

/** Caută primul loc liber lipit de un perete, cu frontul spre interior. */
export function autoPlace(
  m: Omit<FurnitureModule, 'x' | 'z' | 'rot'>,
  room: Room,
  others: FurnitureModule[],
  variant = 0, // altă variantă de aranjare: începe cu alt perete
): FurnitureModule | null {
  const sorted = [...walls(room)].sort((a, b) => b.length - a.length);
  const k = variant % sorted.length;
  const ws = [...sorted.slice(k), ...sorted.slice(0, k)];
  for (const wall of ws) {
    if (wall.length < m.w) continue;
    const rot = rotationFacing(wall.normal);
    for (let off = 0; off + m.w <= wall.length; off += 50) {
      const along = off + m.w / 2;
      const candidate: FurnitureModule = {
        ...m,
        rot,
        x: Math.round(wall.a[0] + wall.dir[0] * along + wall.normal[0] * (m.d / 2)),
        z: Math.round(wall.a[1] + wall.dir[1] * along + wall.normal[1] * (m.d / 2)),
      };
      if (problemsFor(candidate, room, others).length === 0) return candidate;
    }
  }
  return null;
}

export const fmtCm = (mm: number) => `${Math.round(mm / 10)} cm`;
