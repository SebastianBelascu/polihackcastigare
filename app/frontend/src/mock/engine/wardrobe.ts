// Motorul parametric SIMULAT pentru familia „dulap din panouri” (BACKEND.md §7.2).
// Parametrii rămân în backend; frontendul primește doar piesele generate, cu ID-uri stabile.

import type { Component, ComponentType, Furniture, Vec2, Vec3 } from '../../contract/snapshot';
import { RULES, materialRow } from './catalog';

export type SectionKind = 'shelves' | 'hanging' | 'hanging_drawers';

export interface SectionParams {
  id: string;
  kind: SectionKind;
  doors: number;
  shelf_ids: string[];
  drawer_ids: string[];
}

export interface WardrobeParams {
  id: string;
  label: string;
  width: number;
  height: number;
  depth: number;
  position: Vec3;
  rotY: number;
  carcass_material: string;
  front_material: string;
  door_ids: string[];
  sections: SectionParams[];
  overrides: Record<string, string>;
  seq: number;
}

const BACK = 3;
const GAP_FRONT = 2;
const HALF_PI = Math.PI / 2;

export function doorCount(width: number): number {
  let n = Math.max(1, Math.round(width / RULES.door.target));
  while (n < 8 && width / n > RULES.door.max) n++;
  while (n > 1 && width / n < RULES.door.min) n--;
  return n;
}

function nextId(p: WardrobeParams, kind: string) {
  p.seq += 1;
  return `${p.id}.${kind}${p.seq}`;
}

function defaultLayout(n: number): { kind: SectionKind; doors: number }[] {
  if (n === 1) return [{ kind: 'shelves', doors: 1 }];
  if (n === 2) return [{ kind: 'shelves', doors: 1 }, { kind: 'hanging', doors: 1 }];
  const out: { kind: SectionKind; doors: number }[] = [{ kind: 'shelves', doors: 1 }];
  let left = n - 1;
  let t = 0;
  while (left > 0) {
    if (left >= 2) {
      out.push({ kind: t % 2 === 0 ? 'hanging_drawers' : 'hanging', doors: 2 });
      left -= 2;
    } else {
      out.push({ kind: 'shelves', doors: 1 });
      left -= 1;
    }
    t++;
  }
  return out;
}

/** Reface ușile și compartimentele cu ID-uri noi (nu reciclăm ID-urile vechi). */
function relayout(p: WardrobeParams) {
  const n = doorCount(p.width);
  p.door_ids = Array.from({ length: n }, () => nextId(p, 'door'));
  const shelvesFor = Math.max(2, Math.min(RULES.maxShelvesPerSection, Math.floor((p.height - RULES.plinth) / 420)));
  p.sections = defaultLayout(n).map((s) => {
    const sec: SectionParams = { id: nextId(p, 'section'), kind: s.kind, doors: s.doors, shelf_ids: [], drawer_ids: [] };
    const shelves = s.kind === 'shelves' ? shelvesFor : 1;
    for (let i = 0; i < shelves; i++) sec.shelf_ids.push(nextId(p, 'shelf'));
    if (s.kind === 'hanging_drawers') for (let i = 0; i < 2; i++) sec.drawer_ids.push(nextId(p, 'drawer'));
    return sec;
  });
  for (const k of Object.keys(p.overrides)) if (!k.endsWith('.side_l') && !k.endsWith('.side_r')) delete p.overrides[k];
}

export function newWardrobe(init: {
  id: string;
  label: string;
  width: number;
  height: number;
  depth: number;
  position: Vec3;
  rotY: number;
  material: string;
}): WardrobeParams {
  const p: WardrobeParams = {
    id: init.id,
    label: init.label,
    width: init.width,
    height: init.height,
    depth: init.depth,
    position: init.position,
    rotY: init.rotY,
    carcass_material: init.material,
    front_material: init.material,
    door_ids: [],
    sections: [],
    overrides: {},
    seq: 0,
  };
  relayout(p);
  return p;
}

const clone = (p: WardrobeParams): WardrobeParams => structuredClone(p);

// ---------- operații (întorc parametri noi; originalul rămâne neatins) ----------

export function resize(p0: WardrobeParams, d: { width?: number; height?: number; depth?: number }) {
  const p = clone(p0);
  if (d.width !== undefined) p.width = Math.round(d.width);
  if (d.height !== undefined) p.height = Math.round(d.height);
  if (d.depth !== undefined) p.depth = Math.round(d.depth);
  const doorsChanged = doorCount(p.width) !== p.door_ids.length;
  if (doorsChanged) relayout(p);
  else if (d.height !== undefined) {
    // înălțimea schimbă numărul firesc de polițe doar în compartimentele cu polițe
    const want = Math.max(2, Math.min(RULES.maxShelvesPerSection, Math.floor((p.height - RULES.plinth) / 420)));
    for (const s of p.sections) {
      if (s.kind !== 'shelves') continue;
      while (s.shelf_ids.length > want) s.shelf_ids.pop();
    }
  }
  return { params: p, doorsChanged };
}

export function setMaterial(p0: WardrobeParams, material: string, componentIds: string[] = []) {
  const p = clone(p0);
  if (componentIds.length === 0 || componentIds.includes(p.id)) {
    p.carcass_material = material;
    p.front_material = material;
    p.overrides = {};
  } else {
    for (const id of componentIds) p.overrides[id] = material;
  }
  return p;
}

export function move(p0: WardrobeParams, position: Vec3, rotY?: number) {
  const p = clone(p0);
  p.position = [Math.round(position[0]), 0, Math.round(position[2])];
  if (rotY !== undefined) p.rotY = rotY;
  return p;
}

export function addShelf(p0: WardrobeParams, sectionIndex: number) {
  const p = clone(p0);
  const s = p.sections[sectionIndex];
  s.shelf_ids.push(nextId(p, 'shelf'));
  return p;
}

export function addDrawer(p0: WardrobeParams, sectionIndex: number) {
  const p = clone(p0);
  const s = p.sections[sectionIndex];
  if (s.kind === 'hanging') s.kind = 'hanging_drawers';
  s.drawer_ids.push(nextId(p, 'drawer'));
  return p;
}

/** Elimină polițe și sertare. Alte piese nu se pot scoate fără să strice corpul. */
export function removeParts(p0: WardrobeParams, ids: string[]) {
  const p = clone(p0);
  const removed: string[] = [];
  for (const s of p.sections) {
    const keepS = s.shelf_ids.filter((x) => !ids.includes(x));
    const keepD = s.drawer_ids.filter((x) => !ids.includes(x));
    removed.push(...s.shelf_ids.filter((x) => ids.includes(x)), ...s.drawer_ids.filter((x) => ids.includes(x)));
    s.shelf_ids = keepS;
    s.drawer_ids = keepD;
    if (s.kind === 'hanging_drawers' && s.drawer_ids.length === 0) s.kind = 'hanging';
  }
  return { params: p, removed };
}

// ---------- informații despre piese ----------

export interface PartInfo {
  furnitureId: string;
  type: ComponentType | 'furniture';
  sectionIndex: number | null;
  doorIndex: number | null;
}

export function partInfo(p: WardrobeParams, id: string): PartInfo | null {
  if (id === p.id) return { furnitureId: p.id, type: 'furniture', sectionIndex: null, doorIndex: null };
  const c = buildFurniture(p).components.find((x) => x.id === id);
  if (!c) return null;
  const base = id.replace(/\.handle$/, '');
  const di = p.door_ids.indexOf(base);
  let si = p.sections.findIndex((s) => s.shelf_ids.includes(base) || s.drawer_ids.includes(base) || base.startsWith(`${s.id}.`));
  if (si < 0 && di >= 0) si = sectionOfDoor(p, di);
  return { furnitureId: p.id, type: c.type, sectionIndex: si >= 0 ? si : null, doorIndex: di >= 0 ? di : null };
}

export function sectionOfDoor(p: WardrobeParams, doorIndex: number) {
  let acc = 0;
  for (let i = 0; i < p.sections.length; i++) {
    acc += p.sections[i].doors;
    if (doorIndex < acc) return i;
  }
  return p.sections.length - 1;
}

export const doorWidth = (p: WardrobeParams) => (p.width - (p.door_ids.length + 1) * RULES.door.gap) / p.door_ids.length;

// ---------- generarea pieselor ----------

const rect = (w: number, h: number): Vec2[] => [[0, 0], [w, 0], [w, h], [0, h]];

export function buildFurniture(p: WardrobeParams): Furniture {
  const comps: Component[] = [];
  const mat = (id: string, fallback: string) => p.overrides[id] ?? fallback;
  const T = materialRow(p.carcass_material).thickness_mm || 18;
  const FT = materialRow(p.front_material).thickness_mm || 18;
  const W = p.width;
  const H = p.height;
  const D = p.depth;
  const C = D - BACK - GAP_FRONT - FT; // adâncimea carcasei
  const z0 = BACK;
  const yb = RULES.plinth + T;
  const yt = H - T;

  const add = (c: Component) => comps.push(c);
  const vertical = (id: string, type: ComponentType, label: string, x: number, y: number, h: number, depth: number, z: number, m: string) =>
    add({ id, type, label, outline_mm: rect(depth, h), thickness_mm: T, position_mm: [x + T, y, z], rotation_rad: [0, -HALF_PI, 0], material_id: mat(id, m) });
  const horizontal = (id: string, type: ComponentType, label: string, x: number, yTop: number, w: number, d: number, z: number, m: string, t = T) =>
    add({ id, type, label, outline_mm: rect(w, d), thickness_mm: t, position_mm: [x, yTop, z], rotation_rad: [HALF_PI, 0, 0], material_id: mat(id, m) });
  const front = (id: string, type: ComponentType, label: string, x: number, y: number, w: number, h: number, z: number, t: number, m: string) =>
    add({ id, type, label, outline_mm: rect(w, h), thickness_mm: t, position_mm: [x, y, z], rotation_rad: [0, 0, 0], material_id: mat(id, m) });

  const cm = p.carcass_material;
  const fm = p.front_material;

  vertical(`${p.id}.side_l`, 'side', 'Lateral stânga', 0, 0, H, C, z0, cm);
  vertical(`${p.id}.side_r`, 'side', 'Lateral dreapta', W - T, 0, H, C, z0, cm);
  horizontal(`${p.id}.bottom`, 'bottom', 'Baza', T, yb, W - 2 * T, C, z0, cm);
  horizontal(`${p.id}.top`, 'top', 'Blatul de sus', T, H, W - 2 * T, C, z0, cm);
  front(`${p.id}.plinth`, 'plinth', 'Soclul', T, 0, W - 2 * T, RULES.plinth, z0 + C - 40 - T, T, cm);
  // HDF-ul vine în plăci de 2800 × 2070: la corpuri late, spatele se face din mai multe bucăți îmbinate
  const backParts = Math.max(1, Math.ceil(W / 2000));
  for (let b = 0; b < backParts; b++) {
    const bw = Math.round(W / backParts);
    front(b === 0 ? `${p.id}.back` : `${p.id}.back_${b + 1}`, 'back', backParts > 1 ? `Spatele (${b + 1}/${backParts})` : 'Spatele', b * bw, 0, b === backParts - 1 ? W - b * bw : bw, H, 0, BACK, 'hdf_alb');
  }

  const n = p.door_ids.length;
  const k = p.sections.length;
  const iw = W - 2 * T - (k - 1) * T;
  let cursor = T;
  p.sections.forEach((s, si) => {
    const sw = (iw * s.doors) / n;
    const x = cursor;
    const where = k > 1 ? ` · compartimentul ${si + 1}` : '';
    if (s.kind === 'shelves') {
      const count = s.shelf_ids.length;
      const spacing = (yt - yb) / (count + 1);
      s.shelf_ids.forEach((id, j) => horizontal(id, 'shelf', `Polița ${j + 1}${where}`, x + 1, yb + (j + 1) * spacing + T / 2, sw - 2, C - 20, z0, cm));
    } else {
      const hat = yt - 300;
      s.shelf_ids.forEach((id, j) => horizontal(id, 'shelf', j === 0 ? `Polița de sus${where}` : `Polița ${j + 1}${where}`, x + 1, hat - j * 260, sw - 2, C - 20, z0, cm));
      const railY = hat - T - 50 - (s.shelf_ids.length - 1) * 260;
      horizontal(`${s.id}.rail`, 'rail', `Bara de haine${where}`, x + 10, railY, sw - 20, 25, z0 + C / 2 - 12, 'metal_negru', 25);
      if (s.drawer_ids.length) {
        const dh = RULES.drawerHeight;
        s.drawer_ids.forEach((id, j) => {
          front(id, 'drawer_front', `Sertarul ${j + 1}${where}`, x + 2, yb + 4 + j * dh, sw - 4, dh - 8, z0 + C - T - 2, T, fm);
          front(`${id}.handle`, 'handle', `Mânerul sertarului ${j + 1}`, x + sw / 2 - 80, yb + 4 + j * dh + dh - 60, 160, 12, z0 + C - 2, GAP_FRONT + 1, 'metal_negru'); // sertar interior: mânerul nu trece de ușă
        });
        horizontal(`${s.id}.cover`, 'shelf', `Polița peste sertare${where}`, x + 1, yb + s.drawer_ids.length * dh + T + 4, sw - 2, C - 20, z0, cm);
      }
    }
    cursor += sw;
    if (si < k - 1) {
      vertical(`${p.id}.divider${si + 1}`, 'divider', `Separatorul ${si + 1}`, cursor, yb, yt - yb, C, z0, cm);
      cursor += T;
    }
  });

  const gap = RULES.door.gap;
  const dw = doorWidth(p);
  const dy = RULES.plinth + 2;
  const dhh = H - RULES.plinth - 4;
  const zf = z0 + C + GAP_FRONT;
  let doorIndex = 0;
  p.sections.forEach((s, si) => {
    for (let j = 0; j < s.doors; j++) {
      const i = doorIndex++;
      const id = p.door_ids[i];
      const x = gap + i * (dw + gap);
      front(id, 'door', `Ușa ${i + 1}`, x, dy, dw, dhh, zf, FT, fm);
      const handleRight = s.doors === 2 ? j === 0 : !(si === p.sections.length - 1 && p.sections.length > 1);
      const hx = handleRight ? x + dw - 50 : x + 38;
      front(`${id}.handle`, 'handle', `Mânerul ușii ${i + 1}`, hx, Math.min(880, dy + dhh / 2 - 170), 12, 340, zf + FT, 16, 'metal_negru');
    }
  });

  return {
    id: p.id,
    type: 'wardrobe',
    label: p.label,
    position_mm: p.position,
    rotation_rad: [0, p.rotY, 0],
    dimensions_mm: { width: W, height: H, depth: D },
    components: comps,
  };
}
