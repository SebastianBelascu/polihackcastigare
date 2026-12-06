// Șabloanele de mobilier pentru dormitor (aceleași limite ca în backend: app/domain/templates.py).
// Formularul din chat și inspectorul le folosesc ca să nu ofere valori pe care validarea le respinge.

export type FurnitureKind = 'wardrobe' | 'bed' | 'nightstand' | 'dresser' | 'desk' | 'bookcase' | 'tv_unit' | 'kitchen' | 'modular' | 'custom';

export interface Template {
  kind: FurnitureKind;
  name: string;
  /** cu articol, pentru propoziții: „un dulap”, „o comodă” */
  article: string;
  limits: { width: [number, number]; height: [number, number]; depth: [number, number] };
  shelves: [number, number];
  doors: [number, number];
  drawers: [number, number];
  defaults: { width_mm: number; height_mm: number; depth_mm: number; shelves: number; doors: number; drawers: number };
  /** ce înseamnă cotele, când nu e evident */
  hint?: string;
}

const t = (x: Template) => x;

export const TEMPLATES: Record<FurnitureKind, Template> = {
  wardrobe: t({
    kind: 'wardrobe', name: 'Dulap', article: 'un dulap',
    limits: { width: [300, 2000], height: [400, 2600], depth: [250, 800] },
    shelves: [0, 8], doors: [0, 4], drawers: [0, 0],
    defaults: { width_mm: 1000, height_mm: 2200, depth_mm: 600, shelves: 3, doors: 2, drawers: 0 },
  }),
  bed: t({
    kind: 'bed', name: 'Pat', article: 'un pat',
    limits: { width: [936, 2036], height: [800, 1300], depth: [1936, 2236] },
    shelves: [0, 0], doors: [0, 0], drawers: [0, 0],
    defaults: { width_mm: 1636, height_mm: 1000, depth_mm: 2036, shelves: 0, doors: 0, drawers: 0 },
    hint: 'Cotele sunt ale cadrului: saltea + 3,6 cm (160 × 200 → 163,6 × 203,6). Înălțimea e a tăbliei de la cap.',
  }),
  nightstand: t({
    kind: 'nightstand', name: 'Noptieră', article: 'o noptieră',
    limits: { width: [350, 700], height: [400, 750], depth: [300, 500] },
    shelves: [0, 1], doors: [0, 1], drawers: [0, 3],
    defaults: { width_mm: 450, height_mm: 550, depth_mm: 400, shelves: 0, doors: 0, drawers: 2 },
  }),
  dresser: t({
    kind: 'dresser', name: 'Comodă', article: 'o comodă',
    limits: { width: [600, 1200], height: [600, 1300], depth: [350, 600] },
    shelves: [0, 0], doors: [0, 0], drawers: [2, 8],
    defaults: { width_mm: 1000, height_mm: 900, depth_mm: 500, shelves: 0, doors: 0, drawers: 4 },
  }),
  desk: t({
    kind: 'desk', name: 'Birou', article: 'un birou',
    limits: { width: [800, 1800], height: [720, 780], depth: [500, 800] },
    shelves: [0, 0], doors: [0, 0], drawers: [0, 0],
    defaults: { width_mm: 1200, height_mm: 750, depth_mm: 600, shelves: 0, doors: 0, drawers: 0 },
  }),
  bookcase: t({
    kind: 'bookcase', name: 'Bibliotecă', article: 'o bibliotecă',
    limits: { width: [400, 2000], height: [800, 2400], depth: [250, 450] },
    shelves: [1, 10], doors: [0, 4], drawers: [0, 0],
    defaults: { width_mm: 800, height_mm: 2000, depth_mm: 350, shelves: 5, doors: 0, drawers: 0 },
  }),
  tv_unit: t({
    kind: 'tv_unit', name: 'Comodă TV', article: 'o comodă TV',
    limits: { width: [1000, 2400], height: [350, 700], depth: [350, 550] },
    shelves: [0, 1], doors: [0, 4], drawers: [0, 0],
    defaults: { width_mm: 1600, height_mm: 500, depth_mm: 400, shelves: 1, doors: 2, drawers: 0 },
  }),
  kitchen: t({
    kind: 'kitchen', name: 'Bucătărie', article: 'o bucătărie',
    limits: { width: [600, 6000], height: [2000, 2600], depth: [550, 620] },
    shelves: [0, 0], doors: [0, 0], drawers: [0, 0],
    defaults: { width_mm: 2400, height_mm: 2200, depth_mm: 600, shelves: 0, doors: 0, drawers: 0 },
    hint: 'Un front pe un perete, din module: corpuri jos cu blat, coloană pentru frigider, corpuri suspendate. Are formularul ei.',
  }),
  modular: t({
    kind: 'modular', name: 'Sistem modular', article: 'un sistem modular',
    limits: { width: [300, 8000], height: [200, 2600], depth: [250, 650] },
    shelves: [0, 0], doors: [0, 0], drawers: [0, 0],
    defaults: { width_mm: 2400, height_mm: 2400, depth_mm: 600, shelves: 0, doors: 0, drawers: 0 },
    hint: 'Segmente care se continuă (capăt stânga, mijloace, capăt dreapta, colț): nișă suspendată, bibliotecă, comodă TV, dressing, comodă. Le compune agentul din catalog.',
  }),
  custom: t({
    kind: 'custom', name: 'Corp la comandă', article: 'un corp la comandă',
    limits: { width: [100, 4000], height: [20, 2800], depth: [100, 4000] },
    shelves: [0, 0], doors: [0, 0], drawers: [0, 0],
    defaults: { width_mm: 1600, height_mm: 750, depth_mm: 800, shelves: 0, doors: 0, drawers: 0 },
    hint: 'Compus de agent din piese libere (plăci și piese din catalog). Dimensiunile vin din piese.',
  }),
};

/** Piesele din formularul de mobilier; bucătăria are formularul ei (KitchenBrief), sistemele modulare și corpurile la comandă le compune agentul. */
export const KINDS = (Object.keys(TEMPLATES) as FurnitureKind[]).filter((k) => k !== 'kitchen' && k !== 'modular' && k !== 'custom');

export const templateOf = (kind: string | null | undefined): Template => TEMPLATES[(kind as FurnitureKind) ?? 'wardrobe'] ?? TEMPLATES.wardrobe;

export const clamp = (v: number, [lo, hi]: [number, number]) => Math.min(hi, Math.max(lo, v));

/** „2 uși”, „1 sertar”, „0 polițe” */
export const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
