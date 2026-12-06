// Bucătăria din formular: dreaptă, în L (doi pereți vecini) sau în U (trei), opțional cu insulă.
// Planul e același ca în backend (app/domain/kitchen_layout.py, unealta propose_kitchen_layout):
// corpul de colț umple colțul, cealaltă latură se oprește în fața lui și își duce blatul până se
// lipește de al lui, aparatele pe latura cu cel mai mult loc, frigiderul la capătul liber.
// Formularul îl arată ca bare de module; agentul primește doar alegerile, backendul construiește.

import type { KitchenAppliance } from '../contract/a2ui';
import type { Material } from '../contract/snapshot';

export type ModuleType = 'base_doors' | 'base_drawers' | 'sink_base' | 'dishwasher' | 'oven_base' | 'hob_base' | 'corner_base' | 'fridge_tall' | 'tall_pantry' | 'oven_tower';
export type UpperStyle = 'cabinet' | 'niche' | 'shelves';
export type KitchenLayout = 'line' | 'L' | 'U';

export interface KitchenModule {
  type: ModuleType;
  width_mm: number;
  upper: 'none' | 'cabinet' | 'niche' | 'shelves' | 'hood';
}

/** Numele de rezervă; cele afișate vin din catalog (component_types cu rolul kitchen_module). */
export const MODULE_RO: Record<ModuleType, string> = {
  base_doors: 'corp cu uși',
  base_drawers: 'sertare',
  sink_base: 'chiuvetă',
  dishwasher: 'mașină de spălat vase',
  oven_base: 'cuptor',
  hob_base: 'plită',
  corner_base: 'colț',
  fridge_tall: 'frigider',
  tall_pantry: 'coloană cămară',
  oven_tower: 'coloană cuptor + microunde',
};

export const APPLIANCE_RO: Record<KitchenAppliance, string> = {
  fridge: 'Frigider',
  oven: 'Cuptor',
  hob: 'Plită',
  sink: 'Chiuvetă',
  dishwasher: 'Mașină de spălat vase',
  hood: 'Hotă',
};

export const UPPER_RO: Record<UpperStyle, string> = {
  cabinet: 'Corpuri suspendate',
  niche: 'Nișă din lemn + suspendate',
  shelves: 'Polițe deschise',
};

export const LAYOUT_RO: Record<KitchenLayout, string> = { line: 'Dreaptă', L: 'În L', U: 'În U' };

export const MIN_KITCHEN_MM = 900;
export const ISLAND_RANGE: [number, number] = [1200, 3000];
const CORNER_GAP_MM = 650; // adâncimea blatului + 50: unde se oprește cealaltă latură
const WORKTOP_JOIN_MM = 50; // cu cât își duce blatul mai departe, ca să atingă blatul colțului
const CORNER_MM = 1000;
const DOOR_MARGIN_MM = 100;
const MAIN_CAP_MM = 4200;
const SIDE_CAP_MM = 2400;

/** Un perete din formular: lungimea, ușile de pe el și sensul în care merg modulele. */
export interface KitchenWall {
  index: number;
  length_mm: number;
  label: string;
  /** true: primul modul (stânga) e la primul colț al peretelui; false: la al doilea */
  forward: boolean;
  doors: { offset_mm: number; width_mm: number }[];
}

export interface KitchenRun {
  wall_index: number;
  offset_mm: number;
  width_mm: number;
  modules: KitchenModule[];
  worktop_ends_mm: number[];
}

const m = (type: ModuleType, width_mm: number, upper: KitchenModule['upper']): KitchenModule => ({ type, width_mm: Math.round(width_mm), upper });

/** Sertare și uși de 300–1200 mm pentru `rest` mm (sertare întâi). */
function fillers(rest: number, upper: KitchenModule['upper']): KitchenModule[] {
  rest = Math.round(rest);
  if (rest < 300) return [];
  const n = Math.ceil(rest / 900);
  const w = Math.floor(rest / n);
  return Array.from({ length: n }, (_, i) => m(i % 2 === 0 ? 'base_drawers' : 'base_doors', i === n - 1 ? rest - w * (n - 1) : w, upper));
}

/** Latura cu aparatele, frigiderul primul. null dacă nu încap. */
export function kitchenModules(a: Record<KitchenAppliance, boolean>, length: number, upper: UpperStyle = 'cabinet', tallOven = false): KitchenModule[] | null {
  const head: KitchenModule[] = [];
  const tail: KitchenModule[] = [];
  if (a.fridge) head.push(m('fridge_tall', 650, 'none'));
  if (a.oven && tallOven) head.push(m('oven_tower', 600, 'none'));
  if (a.sink) head.push(m('sink_base', 800, upper));
  if (a.dishwasher) head.push(m('dishwasher', 600, upper));
  if (a.hob) tail.push(m('hob_base', 600, a.hood ? 'hood' : upper));
  if (a.oven && !tallOven) tail.push(m('oven_base', 600, upper));
  let rest = Math.round(length - [...head, ...tail].reduce((s, x) => s + x.width_mm, 0));
  if (rest < 0) return null;
  if (rest > 0 && rest < 300) {
    const grow = [...head, ...tail].reverse().find((x) => (x.type === 'sink_base' || x.type === 'hob_base') && x.width_mm + rest <= 1200);
    if (!grow) return null;
    grow.width_mm += rest;
    rest = 0;
  }
  const fill = fillers(rest, upper);
  return [...head, ...fill.slice(0, 1), ...tail, ...fill.slice(1)];
}

type End = 'open' | 'host' | 'stop';

/** Pereții în ordinea din plan: dreaptă [w], L [w, al doilea], U [vecinul dinainte, w, vecinul de după]. */
export function kitchenOrder(k: KitchenBriefData): number[] {
  const n = k.walls.length;
  if (k.layout === 'L' && k.second_wall_index != null) return [k.wall_index, k.second_wall_index];
  if (k.layout === 'U' && n >= 3) return [(k.wall_index + n - 1) % n, k.wall_index, (k.wall_index + 1) % n];
  return [k.wall_index];
}

/** Pereții vecini ai unui perete (au un colț comun cu el). */
export function neighbours(walls: KitchenWall[], index: number): KitchenWall[] {
  const n = walls.length;
  if (n < 3) return [];
  return walls.filter((w) => w.index === (index + 1) % n || w.index === (index + n - 1) % n);
}

/**
 * Laturile bucătăriei (același algoritm ca plan_kitchen din backend). Întoarce laturile sau
 * motivul pentru care nu iese (text pentru client).
 */
export function planKitchen(walls: KitchenWall[], order: number[], lengths: Record<string, number | null>, apps: Record<KitchenAppliance, boolean>, upper: UpperStyle, tallOven: boolean): KitchenRun[] | string {
  const by = new Map(walls.map((w) => [w.index, w]));
  if (!order.length || order.some((w) => !by.has(w))) return 'Alege pereții bucătăriei.';
  const roomFor = (w: number) => (order.length === 3 && w === order[1] ? by.get(w)!.length_mm - 2 * CORNER_MM : by.get(w)!.length_mm - (order.length > 1 ? CORNER_GAP_MM : 0));
  const candidates = [...order].sort((a, b) => roomFor(b) - roomFor(a));
  let first: string | null = null;
  for (const split of order.length > 1 ? [false, true] : [false]) {
    for (const main of candidates) {
      const r = plan(by, order, lengths, apps, upper, tallOven, main, split);
      if (typeof r !== 'string') return r;
      first ??= r;
    }
  }
  return first ?? 'Bucătăria nu încape pe pereții aleși.';
}

function plan(by: Map<number, KitchenWall>, order: number[], lengths: Record<string, number | null>, apps: Record<KitchenAppliance, boolean>, upper: UpperStyle, tallOven: boolean, main: number, split: boolean): KitchenRun[] | string {
  const n = by.size;
  const ends = new Map(order.map((w) => [w, { a: 'open' as End, b: 'open' as End }]));
  for (let i = 0; i + 1 < order.length; i++) {
    const [p, q] = [order[i], order[i + 1]];
    let atP: 'a' | 'b', atQ: 'a' | 'b';
    if (q === (p + 1) % n) [atP, atQ] = ['b', 'a'];
    else if (q === (p + n - 1) % n) [atP, atQ] = ['a', 'b'];
    else return `Pereții ${p + 1} și ${q + 1} nu se întâlnesc într-un colț.`;
    const host = order.length === 3 ? order[1] : p === main ? q : p;
    ends.get(p)![atP] = host === p ? 'host' : 'stop';
    ends.get(q)![atQ] = host === q ? 'host' : 'stop';
  }
  const talls: KitchenModule[] = [];
  if (split) {
    if (apps.fridge) talls.push(m('fridge_tall', 650, 'none'));
    if (apps.oven && tallOven) talls.push(m('oven_tower', 600, 'none'));
  }
  const mainApps = split ? { ...apps, fridge: false, oven: apps.oven && !tallOven } : apps;
  const tallRun = talls.length ? order.find((w) => w !== main && Object.values(ends.get(w)!).includes('open')) : undefined;
  if (talls.length && tallRun == null) return 'Niciun perete nu are capăt liber pentru frigider.';
  const runs: KitchenRun[] = [];
  for (const w of order) {
    const wall = by.get(w)!;
    const end = ends.get(w)!;
    const gap = { a: end.a === 'stop' ? CORNER_GAP_MM : 0, b: end.b === 'stop' ? CORNER_GAP_MM : 0 };
    const ext = { a: end.a === 'stop' ? WORKTOP_JOIN_MM : 0, b: end.b === 'stop' ? WORKTOP_JOIN_MM : 0 };
    const cornersHere = (['a', 'b'] as const).filter((k) => end[k] !== 'open');
    const both = cornersHere.length === 2;
    const anchor = end.a !== 'open' || !cornersHere.length ? 'a' : 'b';
    let available = wall.length_mm - gap.a - gap.b;
    for (const d of wall.doors) {
      if (anchor === 'a' && d.offset_mm + d.width_mm > gap.a) available = Math.min(available, d.offset_mm - DOOR_MARGIN_MM - gap.a);
      else if (anchor === 'b' && d.offset_mm < wall.length_mm - gap.b) available = Math.min(available, wall.length_mm - gap.b - (d.offset_mm + d.width_mm) - DOOR_MARGIN_MM);
    }
    const cap = both ? available : w === main || w === tallRun ? MAIN_CAP_MM : SIDE_CAP_MM;
    let length = Math.round(Math.min(available, lengths[String(w)] || cap));
    if (length < MIN_KITCHEN_MM) return `Pe peretele ${w + 1} rămân doar ${Math.max(0, Math.round(available / 10))} cm liberi pentru bucătărie.`;
    const hosts = (['a', 'b'] as const).filter((k) => end[k] === 'host');
    const corner: Record<'a' | 'b', number> = { a: CORNER_MM, b: CORNER_MM };
    const here = w === tallRun ? talls : [];
    const middle = length - hosts.length * CORNER_MM - here.reduce((s, x) => s + x.width_mm, 0);
    let units: KitchenModule[];
    if (w === main) {
      const u = kitchenModules(mainApps, middle, upper, tallOven && !split);
      if (!u) return `Aparatele nu încap pe peretele ${w + 1} (${Math.round(length / 10)} cm): lungește latura sau scoate un aparat.`;
      units = u;
    } else {
      let rest = Math.round(middle);
      if (rest < 0) return `Peretele ${w + 1} e prea scurt pentru frigider și coloana de cuptor.`;
      if (rest > 0 && rest < 300)
        for (const k of hosts) {
          const add = Math.min(1200 - corner[k], rest);
          corner[k] += add;
          rest -= add;
        }
      if (rest > 0 && rest < 300) {
        if (both) return `Pe peretele ${w + 1} rămân ${Math.round(rest / 10)} cm între colțuri, prea puțin pentru un corp.`;
        length -= rest;
        rest = 0;
      }
      units = [...here, ...fillers(rest, upper)];
    }
    if (end.a !== 'open' && end.b === 'open') units = units.reverse();
    const seq = [...(hosts.includes('a') ? [m('corner_base', corner.a, upper)] : []), ...units, ...(hosts.includes('b') ? [m('corner_base', corner.b, upper)] : [])];
    const start = anchor === 'a' ? gap.a : wall.length_mm - gap.b - length;
    const [left, right] = wall.forward ? [ext.a, ext.b] : [ext.b, ext.a];
    runs.push({ wall_index: w, offset_mm: Math.round(start - ext.a), width_mm: length, modules: wall.forward ? seq : [...seq].reverse(), worktop_ends_mm: left || right ? [left, right] : [] });
  }
  return runs;
}

const cm = (mm: number) => `${Math.round(mm / 10)} cm`;

export interface KitchenBriefData {
  walls: KitchenWall[];
  layout: KitchenLayout;
  /** dreaptă: peretele; L: primul perete; U: peretele din mijloc */
  wall_index: number;
  /** L: peretele vecin */
  second_wall_index: number | null;
  /** lungimea dorită pe fiecare perete (după index); null = cât încape */
  lengths: Record<string, number | null>;
  island: boolean;
  island_length_mm: number;
  height_mm: number;
  appliances: Record<KitchenAppliance, boolean>;
  tall_oven: boolean;
  upper: UpperStyle;
  material_id: string | null;
  front_material_id: string | null;
  upper_front_material_id: string | null;
  accent_material_id: string | null;
  back_material_id: string | null;
  worktop_material_id: string | null;
  handle_id: string | null;
  door_accessory_id: string | null;
  door_style: 'panel' | 'glass' | 'mirror';
  rounded_end: { side: 'left' | 'right'; radius_mm: number } | null;
}

const idOrNull = (v: unknown) => (v ? String(v) : null);

export function kitchenData(d: Record<string, unknown>): KitchenBriefData {
  const a = (d.appliances ?? {}) as Record<KitchenAppliance, boolean>;
  return {
    walls: ((d.walls as KitchenWall[]) ?? []).map((w) => ({ ...w, doors: w.doors ?? [] })),
    layout: d.layout === 'L' || d.layout === 'U' ? d.layout : 'line',
    wall_index: Number(d.wall_index ?? 0),
    second_wall_index: d.second_wall_index == null ? null : Number(d.second_wall_index),
    lengths: (d.lengths as Record<string, number | null>) ?? {},
    island: !!d.island,
    island_length_mm: Math.round(Number(d.island_length_mm ?? 1800)),
    height_mm: Math.round(Number(d.height_mm ?? 2200)),
    appliances: { fridge: !!a.fridge, oven: !!a.oven, hob: !!a.hob, sink: !!a.sink, dishwasher: !!a.dishwasher, hood: !!a.hood },
    tall_oven: !!d.tall_oven,
    upper: d.upper === 'niche' || d.upper === 'shelves' ? d.upper : 'cabinet',
    material_id: idOrNull(d.material_id),
    front_material_id: idOrNull(d.front_material_id),
    upper_front_material_id: idOrNull(d.upper_front_material_id),
    accent_material_id: idOrNull(d.accent_material_id),
    back_material_id: idOrNull(d.back_material_id),
    worktop_material_id: idOrNull(d.worktop_material_id),
    handle_id: idOrNull(d.handle_id),
    door_accessory_id: idOrNull(d.door_accessory_id),
    door_style: d.door_style === 'glass' || d.door_style === 'mirror' ? d.door_style : 'panel',
    rounded_end: (d.rounded_end as KitchenBriefData['rounded_end']) ?? null,
  };
}

export interface KitchenPiece {
  role: 'run' | 'island';
  wall_index: number | null;
  width_mm: number;
  modules: KitchenModule[];
}

/** Piesele de arătat în formular (laturile în ordine, apoi insula) sau motivul pentru care nu ies. */
export function kitchenPlan(k: KitchenBriefData): KitchenPiece[] | string {
  const runs = planKitchen(k.walls, kitchenOrder(k), k.lengths, k.appliances, k.upper, k.tall_oven);
  if (typeof runs === 'string') return runs;
  const pieces: KitchenPiece[] = runs.map((r) => ({ role: 'run', wall_index: r.wall_index, width_mm: r.width_mm, modules: r.modules }));
  if (k.island) {
    const mods = fillers(k.island_length_mm, 'none');
    if (!mods.length) return 'Insula are cel puțin 120 cm.';
    pieces.push({ role: 'island', wall_index: null, width_mm: k.island_length_mm, modules: mods });
  }
  return pieces;
}

/** Lungimea maximă de arătat pe slider pentru un perete. */
export function wallMax(k: KitchenBriefData, wall: number): number {
  const w = k.walls.find((x) => x.index === wall);
  return Math.max(MIN_KITCHEN_MM, w ? w.length_mm : 6000);
}

export function kitchenSummary(k: KitchenBriefData): string {
  const list = (Object.keys(APPLIANCE_RO) as KitchenAppliance[]).filter((x) => k.appliances[x]).map((x) => APPLIANCE_RO[x].toLowerCase());
  const order = kitchenOrder(k);
  const where = k.layout === 'line' ? `Bucătărie pe peretele ${order[0] + 1}` : `Bucătărie ${LAYOUT_RO[k.layout].toLowerCase()} pe pereții ${order.map((w) => w + 1).join(', ')}, cu blat continuu în colț`;
  return [where, list.length ? `cu ${list.join(', ')}` : 'fără aparate', UPPER_RO[k.upper].toLowerCase(), ...(k.island ? [`insulă de ${cm(k.island_length_mm)}`] : [])].join(', ');
}

/** Mesajul pentru agent: alegerile exacte pentru propose_kitchen_layout (backendul face planul). */
export function kitchenMessage(k: KitchenBriefData, mats: Record<string, Material | undefined>, names: Record<string, string>): string {
  const order = kitchenOrder(k);
  const ref = (id: string | null) => (id ? `${mats[id]?.name ?? names[id] ?? 'din catalog'}` : null);
  const layout = {
    walls: order,
    lengths_mm: order.map((w) => k.lengths[String(w)] ?? null),
    appliances: (Object.keys(APPLIANCE_RO) as KitchenAppliance[]).filter((x) => k.appliances[x]),
    tall_oven: k.tall_oven,
    upper: k.upper,
    height_mm: k.height_mm,
    material_id: k.material_id,
    back_material_id: k.back_material_id,
    worktop_material_id: k.worktop_material_id,
    ...(k.front_material_id && { front_material_id: k.front_material_id }),
    ...(k.upper_front_material_id && { upper_front_material_id: k.upper_front_material_id }),
    ...(k.accent_material_id && { accent_material_id: k.accent_material_id }),
    ...(k.handle_id && { handle_id: k.handle_id }),
    ...(k.door_style !== 'panel' && { door_style: k.door_style, door_accessory_id: k.door_accessory_id }),
    ...(k.rounded_end && { rounded_end: k.rounded_end }),
    ...(k.island && { island_width_mm: k.island_length_mm }),
  };
  const finishes = [`corp ${ref(k.material_id)}`, k.front_material_id && `fronturi ${ref(k.front_material_id)}`, k.accent_material_id && k.upper !== 'cabinet' && `nișă ${ref(k.accent_material_id)}`, `blat ${ref(k.worktop_material_id)}`].filter(Boolean);
  return `${kitchenSummary(k)}; ${finishes.join(', ')}. Am completat totul în formular: apelează direct propose_kitchen_layout cu exact layout = ${JSON.stringify(layout)} și fă propunerea, fără alte întrebări.`;
}
