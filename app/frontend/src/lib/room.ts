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

// ---------- editorul de plan: forme prestabilite, colțuri, unghiuri ----------

export type RoomPreset = 'rect' | 'L' | 'U' | 'slanted' | 'chamfer';

export const ROOM_PRESETS: { id: RoomPreset; label: string }[] = [
  { id: 'rect', label: 'Dreptunghi' },
  { id: 'L', label: 'În L' },
  { id: 'U', label: 'În U' },
  { id: 'slanted', label: 'Perete oblic' },
  { id: 'chamfer', label: 'Colț teșit' },
];

const r10 = (v: number) => Math.round(v / 10) * 10;

/** Forma prestabilită, încadrată în w × l (mm). */
export function presetOutline(kind: RoomPreset, w: number, l: number): Vec2[] {
  const pts: Vec2[] =
    kind === 'L' ? lOutline(w, l, w * 0.4, l * 0.4)
    : kind === 'U' ? [[0, 0], [w, 0], [w, l], [w * 0.65, l], [w * 0.65, l * 0.55], [w * 0.35, l * 0.55], [w * 0.35, l], [0, l]]
    : kind === 'slanted' ? [[0, 0], [w * 0.75, 0], [w, l], [0, l]]
    : kind === 'chamfer' ? [[0, 0], [w, 0], [w, l - Math.min(800, l * 0.3)], [w - Math.min(800, w * 0.3), l], [0, l]]
    : rectOutline(w, l);
  return pts.map(([x, z]) => [r10(x), r10(z)] as Vec2);
}

const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

function segmentsCross(p1: Vec2, p2: Vec2, q1: Vec2, q2: Vec2): boolean {
  const d1 = cross(q1, q2, p1), d2 = cross(q1, q2, p2), d3 = cross(p1, p2, q1), d4 = cross(p1, p2, q2);
  return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9));
}

/** Aceleași reguli ca backendul (Room.plan): pereți care nu se taie, minim 20 cm fiecare. */
export function outlineProblem(outline: Vec2[]): string | null {
  const n = outline.length;
  if (n < 3) return 'Camera are nevoie de cel puțin 3 colțuri.';
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      if (segmentsCross(outline[i], outline[(i + 1) % n], outline[j], outline[(j + 1) % n])) return 'Doi pereți se intersectează. Mută colțurile marcate.';
    }
  if (walls(outline).some((w) => w.length < 200)) return 'Un perete are sub 20 cm. Unește colțurile prea apropiate.';
  const b = bounds(outline);
  if (b.maxX - b.minX < 1000 || b.maxZ - b.minZ < 1000) return 'Camera trebuie să aibă cel puțin 1 m pe fiecare latură.';
  if (area(outline) < 1_000_000) return 'Suprafața e prea mică (sub 1 m²).';
  return null;
}

/** Ușile și ferestrele trebuie să încapă pe peretele lor și sub tavan (aceeași regulă ca în backend). */
export function openingProblem(outline: Vec2[], openings: RoomOpening[], heightMm: number): string | null {
  const ws = walls(outline);
  for (const o of openings) {
    const what = o.type === 'door' ? 'Ușa' : 'Fereastra';
    const w = ws[o.wall_index];
    if (!w) return `${what} e pe un perete care nu mai există. Alege alt perete.`;
    if (o.offset_mm + o.width_mm > w.length + 1)
      return `${what} nu încape pe peretele ${o.wall_index + 1}: ${Math.round((o.offset_mm + o.width_mm) / 10)} cm (de la colț + lățime), dar peretele are ${Math.round(w.length / 10)} cm.`;
    if ((o.sill_mm ?? 0) + o.height_mm > heightMm) return `${what} e mai înaltă decât camera.`;
  }
  return null;
}

/** Unghiul interior la fiecare colț, în grade (90 = colț drept). */
export function cornerAngles(outline: Vec2[]): number[] {
  const n = outline.length;
  let signed = 0;
  for (let i = 0; i < n; i++) signed += cross([0, 0], outline[i], outline[(i + 1) % n]);
  const ccw = signed > 0;
  return outline.map((p, i) => {
    const a = outline[(i - 1 + n) % n];
    const b = outline[(i + 1) % n];
    const v1: Vec2 = [a[0] - p[0], a[1] - p[1]];
    const v2: Vec2 = [b[0] - p[0], b[1] - p[1]];
    let ang = (Math.atan2(v1[0] * v2[1] - v1[1] * v2[0], v1[0] * v2[0] + v1[1] * v2[1]) * 180) / Math.PI;
    if (ccw) ang = -ang;
    return Math.round(((ang % 360) + 360) % 360);
  });
}

/** Adaugă un colț la mijlocul peretelui i; ușile/ferestrele își păstrează locul. */
export function insertCorner(outline: Vec2[], openings: RoomOpening[], i: number): { outline: Vec2[]; openings: RoomOpening[] } {
  const n = outline.length;
  const a = outline[i];
  const b = outline[(i + 1) % n];
  const mid: Vec2 = [r10((a[0] + b[0]) / 2), r10((a[1] + b[1]) / 2)];
  const half = Math.hypot(mid[0] - a[0], mid[1] - a[1]);
  const next = [...outline.slice(0, i + 1), mid, ...outline.slice(i + 1)];
  return {
    outline: next,
    openings: openings.map((o) => {
      if (o.wall_index > i) return { ...o, wall_index: o.wall_index + 1 };
      if (o.wall_index === i && o.offset_mm >= half) return { ...o, wall_index: i + 1, offset_mm: Math.round(o.offset_mm - half) };
      return o;
    }),
  };
}

/** Scoate colțul k: pereții vecini se unesc într-unul singur. */
export function removeCorner(outline: Vec2[], openings: RoomOpening[], k: number): { outline: Vec2[]; openings: RoomOpening[] } {
  const n = outline.length;
  if (n <= 3) return { outline, openings };
  const ws = walls(outline);
  const prev = (k - 1 + n) % n;
  const index = (j: number): number => (j === k ? index(prev) : j > k ? j - 1 : j);
  return {
    outline: outline.filter((_, j) => j !== k),
    openings: openings.map((o) => ({
      ...o,
      wall_index: index(o.wall_index % n),
      offset_mm: o.wall_index % n === k ? Math.round(o.offset_mm + ws[prev].length) : o.offset_mm,
    })),
  };
}

/** Schimbă lungimea peretelui i mutând colțul de la capătul lui, pe aceeași direcție. */
export function setWallLength(outline: Vec2[], i: number, length: number): Vec2[] {
  const w = walls(outline)[i];
  const end: Vec2 = [Math.round(w.a[0] + w.dir[0] * length), Math.round(w.a[1] + w.dir[1] * length)];
  return outline.map((p, j) => (j === (i + 1) % outline.length ? end : p));
}

/** Scalează planul ca încadrarea să aibă w × l (mm), păstrând forma. */
export function resizeOutline(outline: Vec2[], w: number, l: number): Vec2[] {
  const b = bounds(outline);
  const sx = w / Math.max(1, b.maxX - b.minX);
  const sz = l / Math.max(1, b.maxZ - b.minZ);
  return outline.map(([x, z]) => [Math.round((x - b.minX) * sx), Math.round((z - b.minZ) * sz)] as Vec2);
}

/** Lipește corpul de cel mai apropiat perete (orice unghi): spatele pe perete, fața spre cameră,
 *  păstrând locul de-a lungul peretelui. `null` dacă nu e niciun perete destul de aproape. */
export function snapToWall(width: number, depth: number, position: Vec3, rotY: number, outline: Vec2[], threshold = 250): { position: Vec3; rotY: number } | null {
  const c = toWorld([width / 2, depth / 2], position, rotY);
  let best: { wall: Wall; t: number; gap: number } | null = null;
  for (const w of walls(outline)) {
    const rel: Vec2 = [c[0] - w.a[0], c[1] - w.a[1]];
    const dist = rel[0] * w.normal[0] + rel[1] * w.normal[1];
    const t = rel[0] * w.dir[0] + rel[1] * w.dir[1];
    // distanța de la spatele corpului la perete, măsurată pe normală (cu adâncimea în oricare sens)
    const gap = Math.min(Math.abs(dist - depth / 2), Math.abs(dist - width / 2));
    if (dist < -50 || gap > threshold || t < 0 || t > w.length || w.length < width) continue;
    if (!best || gap < best.gap) best = { wall: w, t, gap };
  }
  if (!best) return null;
  const { wall, t } = best;
  const along = Math.min(Math.max(t, width / 2), wall.length - width / 2);
  const rot = rotationForWall(wall);
  const localX: Vec2 = [Math.cos(rot), -Math.sin(rot)];
  const back: Vec2 = [wall.a[0] + wall.dir[0] * along, wall.a[1] + wall.dir[1] * along];
  const origin: Vec3 = [Math.round((back[0] - localX[0] * width / 2) / 10) * 10, 0, Math.round((back[1] - localX[1] * width / 2) / 10) * 10];
  return { position: origin, rotY: rot };
}
