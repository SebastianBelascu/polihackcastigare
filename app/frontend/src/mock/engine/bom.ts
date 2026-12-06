// BOM și operații SIMULATE (BACKEND.md §8.1, §8.3), derivate din aceleași piese ca scena 3D.

import { buildFurniture, type WardrobeParams } from './wardrobe';
import { materialRow, RATES } from './catalog';

export interface Piece {
  id: string;
  furniture: string;
  label: string;
  type: string;
  material_id: string;
  length: number;
  width: number;
  thickness: number;
  grain: boolean;
  edge_m: number;
}

export interface HardwareLine {
  code: string;
  label: string;
  qty: number;
  unit_minor: number;
}

export interface Bom {
  pieces: Piece[];
  hardware: HardwareLine[];
  ops: { cuts: number; holes: number; edge_m: number };
  counts: { doors: number; drawers: number; shelves: number; dividers: number };
}

export function bom(list: WardrobeParams[]): Bom {
  const pieces: Piece[] = [];
  let hinges = 0;
  let slides = 0;
  let handles = 0;
  let rails = 0;
  let pins = 0;
  let minifix = 0;
  const counts = { doors: 0, drawers: 0, shelves: 0, dividers: 0 };

  for (const p of list) {
    const f = buildFurniture(p);
    for (const c of f.components) {
      const m = materialRow(c.material_id);
      if (c.type === 'handle') handles++;
      if (c.type === 'rail') rails++;
      if (m.kind === 'metal') continue;
      const xs = c.outline_mm.map((v) => v[0]);
      const ys = c.outline_mm.map((v) => v[1]);
      const w = Math.max(...xs) - Math.min(...xs);
      const h = Math.max(...ys) - Math.min(...ys);
      let edge = 0;
      switch (c.type) {
        case 'door':
        case 'drawer_front':
          edge = 2 * (w + h);
          break;
        case 'shelf':
        case 'top':
        case 'bottom':
        case 'plinth':
          edge = w;
          break;
        case 'side':
        case 'divider':
          edge = h;
          break;
      }
      if (c.type === 'door') {
        counts.doors++;
        hinges += h < 1000 ? 2 : h < 1600 ? 3 : 4;
      }
      if (c.type === 'drawer_front') {
        counts.drawers++;
        slides++;
      }
      if (c.type === 'shelf') {
        if (c.id.endsWith('.cover')) minifix += 4;
        else {
          counts.shelves++;
          pins += 4;
        }
      }
      if (c.type === 'divider') {
        counts.dividers++;
        minifix += 4;
      }
      pieces.push({
        id: c.id,
        furniture: f.label ?? f.id,
        label: c.label ?? c.id,
        type: c.type,
        material_id: c.material_id,
        length: Math.round(Math.max(w, h)),
        width: Math.round(Math.min(w, h)),
        thickness: c.thickness_mm,
        grain: m.grain,
        edge_m: Math.round(edge) / 1000,
      });
    }
    minifix += 8;
  }

  const hardware: HardwareLine[] = [
    { code: 'HINGE', label: 'Balama aplicată cu amortizor', qty: hinges, unit_minor: RATES.hinge },
    { code: 'SLIDE', label: 'Glisieră cu închidere lentă (pereche)', qty: slides, unit_minor: RATES.slide_pair },
    { code: 'HANDLE', label: 'Mâner negru mat', qty: handles, unit_minor: RATES.handle },
    { code: 'RAIL', label: 'Bară de haine cu suporți', qty: rails, unit_minor: RATES.rail },
    { code: 'PIN', label: 'Suport poliță', qty: pins, unit_minor: RATES.shelf_pin },
    { code: 'MINIFIX', label: 'Excentric de asamblare', qty: minifix, unit_minor: RATES.minifix },
  ].filter((h) => h.qty > 0);

  const edge_m = Math.round(pieces.reduce((s, x) => s + x.edge_m, 0) * 10) / 10;
  return {
    pieces,
    hardware,
    ops: { cuts: pieces.length * 3, holes: hinges * 3 + pins + minifix * 2 + slides * 8 + handles * 2, edge_m },
    counts,
  };
}
