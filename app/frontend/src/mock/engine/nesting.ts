// Nesting SIMULAT: împachetare pe rânduri (euristică, nu optim global), cu kerf, margini și fibră.
// BACKEND.md §8.2: e o simulare de consum, nu un plan de debitare executabil.

import type { Piece } from './bom';
import { materialRow, RULES } from './catalog';

export interface Placement {
  piece_id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotated: boolean;
}

export interface SheetLayout {
  index: number;
  placements: Placement[];
  utilization: number;
}

export interface MaterialNest {
  material_id: string;
  sheet_w: number;
  sheet_h: number;
  sheets: SheetLayout[];
  utilization: number;
}

export interface NestResult {
  materials: MaterialNest[];
  oversize: Piece[];
}

interface Row {
  y: number;
  h: number;
  x: number;
}
interface Sheet {
  rows: Row[];
  nextY: number;
  placements: Placement[];
}

export function nest(pieces: Piece[]): NestResult {
  const groups = new Map<string, Piece[]>();
  for (const p of pieces) groups.set(p.material_id, [...(groups.get(p.material_id) ?? []), p]);
  const out: NestResult = { materials: [], oversize: [] };
  const k = RULES.kerf;

  for (const [materialId, list] of groups) {
    const m = materialRow(materialId);
    const L = m.sheet_w - 2 * RULES.trim;
    const H = m.sheet_h - 2 * RULES.trim;
    const sheets: Sheet[] = [];
    const sorted = [...list].sort((a, b) => b.width - a.width || b.length - a.length);

    for (const p of sorted) {
      const options: { w: number; h: number; rotated: boolean }[] = [{ w: p.length, h: p.width, rotated: false }];
      if (!p.grain) options.push({ w: p.width, h: p.length, rotated: true });
      const fitsSheet = options.filter((o) => o.w <= L && o.h <= H);
      if (!fitsSheet.length) {
        out.oversize.push(p);
        continue;
      }
      let placed = false;
      for (const s of sheets) {
        for (const o of fitsSheet) {
          const row = s.rows.find((r) => r.x + o.w <= L && o.h <= r.h);
          if (row) {
            s.placements.push({ piece_id: p.id, label: p.label, x: row.x + RULES.trim, y: row.y + RULES.trim, w: o.w, h: o.h, rotated: o.rotated });
            row.x += o.w + k;
            placed = true;
            break;
          }
          if (s.nextY + o.h <= H) {
            const r: Row = { y: s.nextY, h: o.h, x: o.w + k };
            s.rows.push(r);
            s.placements.push({ piece_id: p.id, label: p.label, x: RULES.trim, y: s.nextY + RULES.trim, w: o.w, h: o.h, rotated: o.rotated });
            s.nextY += o.h + k;
            placed = true;
            break;
          }
        }
        if (placed) break;
      }
      if (!placed) {
        const o = fitsSheet[0];
        sheets.push({
          rows: [{ y: 0, h: o.h, x: o.w + k }],
          nextY: o.h + k,
          placements: [{ piece_id: p.id, label: p.label, x: RULES.trim, y: RULES.trim, w: o.w, h: o.h, rotated: o.rotated }],
        });
      }
    }

    const area = m.sheet_w * m.sheet_h;
    const layouts = sheets.map((s, i) => ({
      index: i + 1,
      placements: s.placements,
      utilization: s.placements.reduce((a, p) => a + p.w * p.h, 0) / area,
    }));
    out.materials.push({
      material_id: materialId,
      sheet_w: m.sheet_w,
      sheet_h: m.sheet_h,
      sheets: layouts,
      utilization: layouts.length ? layouts.reduce((a, l) => a + l.utilization, 0) / layouts.length : 0,
    });
  }
  return out;
}
