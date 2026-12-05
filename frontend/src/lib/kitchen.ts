// Bucătăria din formular: aparatele alese + lungimea frontului → modulele de la stânga la dreapta
// (aceleași tipuri și reguli ca șablonul `kitchen` din backend), apoi mesajul pentru agent.

import type { KitchenAppliance } from '../contract/a2ui';
import type { Material } from '../contract/snapshot';

export type ModuleType = 'base_doors' | 'base_drawers' | 'sink_base' | 'dishwasher' | 'oven_base' | 'hob_base' | 'fridge_tall' | 'tall_pantry';

export interface KitchenModule {
  type: ModuleType;
  width_mm: number;
  upper: 'none' | 'cabinet' | 'hood';
}

export const MODULE_RO: Record<ModuleType, string> = {
  base_doors: 'corp cu uși',
  base_drawers: 'sertare',
  sink_base: 'chiuvetă',
  dishwasher: 'mașină de spălat vase',
  oven_base: 'cuptor',
  hob_base: 'plită',
  fridge_tall: 'frigider',
  tall_pantry: 'coloană cămară',
};

export const APPLIANCE_RO: Record<KitchenAppliance, string> = {
  fridge: 'Frigider',
  oven: 'Cuptor',
  hob: 'Plită',
  sink: 'Chiuvetă',
  dishwasher: 'Mașină de spălat vase',
  hood: 'Hotă',
};

export const MIN_KITCHEN_MM = 900;

/**
 * Ordinea urmează triunghiul de lucru: frigiderul la capăt, apoi chiuveta cu mașina de vase
 * lângă ea, blat liber, plita (cu hota deasupra), cuptorul. Restul lungimii se umple cu corpuri
 * de 300–1200 mm. Întoarce null dacă aparatele nu încap în lungimea dată.
 */
export function kitchenModules(a: Record<KitchenAppliance, boolean>, length: number): KitchenModule[] | null {
  const m = (type: ModuleType, width_mm: number, upper: KitchenModule['upper'] = 'cabinet'): KitchenModule => ({ type, width_mm, upper });
  const head: KitchenModule[] = [];
  const tail: KitchenModule[] = [];
  if (a.fridge) head.push(m('fridge_tall', 650, 'none'));
  if (a.sink) head.push(m('sink_base', 800));
  if (a.dishwasher) head.push(m('dishwasher', 600, 'none'));
  if (a.hob) tail.push(m('hob_base', 600, a.hood ? 'hood' : 'cabinet'));
  if (a.oven) tail.push(m('oven_base', 600));
  const fixed = [...head, ...tail].reduce((s, x) => s + x.width_mm, 0);
  let rest = Math.round(length - fixed);
  if (rest < 0) return null;
  const fillers: KitchenModule[] = [];
  if (rest > 0 && rest < 300) {
    // prea puțin pentru un corp: lățim chiuveta sau ultimul corp de jos (max 1200)
    const grow = [...head, ...tail].reverse().find((x) => (x.type === 'sink_base' || x.type === 'base_doors' || x.type === 'base_drawers') && x.width_mm + rest <= 1200);
    if (!grow) return null;
    grow.width_mm += rest;
    rest = 0;
  }
  if (rest >= 300) {
    const n = Math.ceil(rest / 900);
    const w = Math.floor(rest / n);
    for (let i = 0; i < n; i++) fillers.push(m(i === 0 ? 'base_drawers' : 'base_doors', i === n - 1 ? rest - w * (n - 1) : w));
  }
  // primul corp de umplutură desparte chiuveta de plită (blat de lucru între ele)
  const modules = [...head, ...fillers.slice(0, 1), ...tail, ...fillers.slice(1)];
  return modules.some((x) => x.type !== 'fridge_tall') ? modules : null;
}

const cm = (mm: number) => `${Math.round(mm / 10)} cm`;

export interface KitchenBriefData {
  wall_index: number;
  length_mm: number;
  height_mm: number;
  appliances: Record<KitchenAppliance, boolean>;
  material_id: string | null;
  back_material_id: string | null;
  worktop_material_id: string | null;
  handle_id: string | null;
  door_accessory_id: string | null;
  door_style: 'panel' | 'glass' | 'mirror';
  rounded_end: { side: 'left' | 'right'; radius_mm: number } | null;
}

export function kitchenData(d: Record<string, unknown>): KitchenBriefData {
  const a = (d.appliances ?? {}) as Record<KitchenAppliance, boolean>;
  return {
    wall_index: Number(d.wall_index ?? 0),
    length_mm: Math.round(Number(d.length_mm ?? 2400)),
    height_mm: Math.round(Number(d.height_mm ?? 2200)),
    appliances: { fridge: !!a.fridge, oven: !!a.oven, hob: !!a.hob, sink: !!a.sink, dishwasher: !!a.dishwasher, hood: !!a.hood },
    material_id: d.material_id ? String(d.material_id) : null,
    back_material_id: d.back_material_id ? String(d.back_material_id) : null,
    worktop_material_id: d.worktop_material_id ? String(d.worktop_material_id) : null,
    handle_id: d.handle_id ? String(d.handle_id) : null,
    door_accessory_id: d.door_accessory_id ? String(d.door_accessory_id) : null,
    door_style: d.door_style === 'glass' || d.door_style === 'mirror' ? d.door_style : 'panel',
    rounded_end: (d.rounded_end as KitchenBriefData['rounded_end']) ?? null,
  };
}

export function kitchenSummary(k: KitchenBriefData): string {
  const list = (Object.keys(APPLIANCE_RO) as KitchenAppliance[]).filter((x) => k.appliances[x]).map((x) => APPLIANCE_RO[x].toLowerCase());
  return [`Bucătărie de ${cm(k.length_mm)} pe peretele ${k.wall_index + 1}`, list.length ? `cu ${list.join(', ')}` : 'fără aparate', ...(k.rounded_end ? [`capăt rotunjit R${cm(k.rounded_end.radius_mm)}`] : [])].join(', ');
}

/** Mesajul pentru agent: modulele gata calculate și ID-urile exacte din catalog. */
export function kitchenMessage(k: KitchenBriefData, mats: Record<string, Material | undefined>, names: Record<string, string>): string {
  const modules = kitchenModules(k.appliances, k.length_mm) ?? [];
  const ref = (id: string | null) => (id ? `${mats[id]?.name ?? names[id] ?? 'din catalog'} (${id})` : null);
  const parameters = {
    width_mm: k.length_mm,
    height_mm: k.height_mm,
    depth_mm: 600,
    shelves: 0,
    doors: 0,
    drawers: 0,
    modules,
    material_id: k.material_id,
    back_material_id: k.back_material_id,
    worktop_material_id: k.worktop_material_id,
    ...(k.handle_id && { handle_id: k.handle_id }),
    ...(k.door_style !== 'panel' && { door_style: k.door_style, door_accessory_id: k.door_accessory_id }),
    ...(k.rounded_end && { rounded_end: k.rounded_end }),
  };
  const parts = [
    `Vreau o bucătărie (furniture_type kitchen) pe peretele cu wall_index ${k.wall_index}, lungă de ${cm(k.length_mm)}`,
    `module de la stânga la dreapta: ${modules.map((x) => `${MODULE_RO[x.type]} ${cm(x.width_mm)}`).join(', ')}`,
    `corpul din ${ref(k.material_id)}, blatul din ${ref(k.worktop_material_id)}`,
  ];
  if (k.handle_id) parts.push(`mâner ${ref(k.handle_id)}`);
  if (k.door_style !== 'panel') parts.push(`uși ${k.door_style === 'glass' ? 'de sticlă' : 'cu oglindă'} ${ref(k.door_accessory_id)}`);
  return `${parts.join('; ')}. Parametrii exacți pentru propose_furniture: ${JSON.stringify(parameters)}. Am completat totul în formular: fă direct propunerea pe acel perete.`;
}
