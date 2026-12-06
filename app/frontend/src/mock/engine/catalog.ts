// Datele firmei, SIMULATE (demo). În backendul real vin din PostgreSQL: materials,
// supplier_offers, inventory, construction_rules, labor_rates, pricing_rules.

import type { Material } from '../../contract/snapshot';

export interface MaterialRow extends Material {
  sheet_w: number;
  sheet_h: number;
  sheet_price_minor: number; // intern, nu ajunge la client
  grain: boolean;
  lead_days: number;
}

export const MATERIALS: MaterialRow[] = [
  { id: 'pal_alb', name: 'PAL Alb mat', kind: 'board', thickness_mm: 18, color_hex: '#EDECE7', texture: 'flat', available: true, note: 'Cel mai accesibil, face camera să pară mai mare', demo: true, sheet_w: 2800, sheet_h: 2070, sheet_price_minor: 26000, grain: false, lead_days: 2 },
  { id: 'pal_stejar', name: 'PAL Stejar natur', kind: 'board', thickness_mm: 18, color_hex: '#C9A57A', texture: 'wood', available: true, note: 'Cald, ascunde bine zgârieturile', demo: true, sheet_w: 2800, sheet_h: 2070, sheet_price_minor: 34000, grain: true, lead_days: 3 },
  { id: 'pal_nuc', name: 'PAL Nuc', kind: 'board', thickness_mm: 18, color_hex: '#7A5638', texture: 'wood', available: true, note: 'Închis la culoare, elegant', demo: true, sheet_w: 2800, sheet_h: 2070, sheet_price_minor: 36000, grain: true, lead_days: 4 },
  { id: 'mdf_salvie', name: 'MDF vopsit Verde salvie', kind: 'board', thickness_mm: 18, color_hex: '#A3AF98', texture: 'flat', available: true, note: 'Vopsit mat, cel mai scump', demo: true, sheet_w: 2800, sheet_h: 2070, sheet_price_minor: 98000, grain: false, lead_days: 6 },
  { id: 'hdf_alb', name: 'HDF alb 3 mm (spate)', kind: 'back', thickness_mm: 3, color_hex: '#F1F0EB', texture: 'flat', available: true, demo: true, sheet_w: 2800, sheet_h: 2070, sheet_price_minor: 6500, grain: false, lead_days: 2 },
  { id: 'metal_negru', name: 'Metal negru mat', kind: 'metal', thickness_mm: 0, color_hex: '#2A2A28', texture: 'metal', available: true, demo: true, sheet_w: 0, sheet_h: 0, sheet_price_minor: 0, grain: false, lead_days: 0 },
];

export const FINISHES = ['pal_alb', 'pal_stejar', 'pal_nuc', 'mdf_salvie'];

export const materialRow = (id: string) => MATERIALS.find((m) => m.id === id) ?? MATERIALS[0];

/** Reguli constructive pentru familia „dulap din panouri” (de aprobat de tehnolog). */
export const RULES = {
  width: { min: 600, max: 2780 },
  height: { min: 1600, max: 2780 }, // plăcile au 2800 mm, minus margini de tăiere
  depth: { min: 400, max: 700 },
  door: { min: 300, max: 650, target: 560, gap: 3 },
  plinth: 80,
  shelfMinSpacing: 180,
  maxShelvesPerSection: 8,
  maxDrawersPerSection: 4,
  drawerHeight: 200,
  ceilingGap: 20,
  kerf: 4,
  trim: 10,
};

/** Tarife interne (unități minore, RON). Nu ajung la client. */
export const RATES = {
  edge_per_m: 450,
  cut: 250,
  hole: 80,
  labor_hour: 9000,
  hinge: 900,
  slide_pair: 4200,
  handle: 2200,
  rail: 3500,
  shelf_pin: 50,
  minifix: 120,
  packaging: 8000,
  transport: 25000,
  installation: 35000,
  margin: 0.3,
  tax: 0.21,
  tax_label: 'TVA 21%',
  quote_valid_days: 14,
  workshop_days: 10,
};

export const SUPPLIER = 'Depozitul Nord (demo)';

export const INITIAL_INVENTORY: Record<string, number> = {
  pal_alb: 14,
  pal_stejar: 2,
  pal_nuc: 4,
  mdf_salvie: 1,
  hdf_alb: 10,
};

export const AI_LIMIT = 60000;
export const AI_WARN = 0.8;
