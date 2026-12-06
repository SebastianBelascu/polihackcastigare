// Formularul de mobilier (WardrobeBrief) transformat în mesajul trimis agentului de design.
// Mesajul e complet (tip, cote, uși, sertare, polițe, materiale cu ID-ul din catalog), ca agentul
// să poată propune din prima, fără întrebări suplimentare.

import type { Material } from '../contract/snapshot';
import { count, templateOf, type FurnitureKind } from './templates';

export interface BriefData {
  type: FurnitureKind;
  width_mm: number;
  height_mm: number;
  depth_mm: number;
  doors: number;
  drawers: number;
  shelves: number;
  material_id: string | null;
  back_material_id?: string | null;
  rounded_end?: { side: 'left' | 'right'; radius_mm: number } | null;
}

const cm = (mm: number) => `${Math.round(mm / 10)} cm`;

export function briefData(d: Record<string, unknown>): BriefData {
  const tpl = templateOf(typeof d.type === 'string' ? d.type : 'wardrobe');
  const n = (v: unknown, f: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : f);
  const k = (v: unknown, f: number) => (v == null || !Number.isFinite(Number(v)) ? f : Math.max(0, Math.round(Number(v))));
  return {
    type: tpl.kind,
    width_mm: n(d.width_mm, tpl.defaults.width_mm),
    height_mm: n(d.height_mm, tpl.defaults.height_mm),
    depth_mm: n(d.depth_mm, tpl.defaults.depth_mm),
    doors: k(d.doors, tpl.defaults.doors),
    drawers: k(d.drawers, tpl.defaults.drawers),
    shelves: k(d.shelves, tpl.defaults.shelves),
    material_id: d.material_id ? String(d.material_id) : null,
    back_material_id: d.back_material_id ? String(d.back_material_id) : null,
    rounded_end: (d.rounded_end as BriefData['rounded_end']) ?? null,
  };
}

/** Ușile, sertarele și polițele pe care șablonul le are (ex. patul nu are niciuna). */
function options(b: BriefData): string[] {
  const tpl = templateOf(b.type);
  const out: string[] = [];
  if (tpl.doors[1] > 0) out.push(count(b.doors, 'ușă', 'uși'));
  if (tpl.drawers[1] > 0) out.push(count(b.drawers, 'sertar', 'sertare'));
  if (tpl.shelves[1] > 0) out.push(count(b.shelves, 'poliță', 'polițe'));
  return out;
}

/** Rezumatul scurt, pentru chat. */
export function briefSummary(b: BriefData, mats: Record<string, Material | undefined>): string {
  const body = b.material_id ? mats[b.material_id]?.name : null;
  return [`${templateOf(b.type).name} ${cm(b.width_mm)} × ${cm(b.height_mm)} × ${cm(b.depth_mm)}`, ...options(b), ...(body ? [body] : [])].join(', ');
}

/** Mesajul pentru agent: limbaj natural + tipul și ID-urile exacte din catalog. */
export function briefMessage(b: BriefData, mats: Record<string, Material | undefined>): string {
  const tpl = templateOf(b.type);
  const ref = (id: string | null | undefined) => {
    if (!id) return null;
    const m = mats[id];
    return m ? `${m.name} (${m.code ? `${m.code}, ` : ''}material_id ${id})` : `material_id ${id}`;
  };
  const parts = [
    `Vreau ${tpl.article} (furniture_type ${tpl.kind}) cu lățimea ${cm(b.width_mm)}, înălțimea ${cm(b.height_mm)} și adâncimea ${cm(b.depth_mm)} (${b.width_mm} × ${b.height_mm} × ${b.depth_mm} mm)`,
    `doors ${b.doors}, drawers ${b.drawers}, shelves ${b.shelves}${options(b).length ? ` (${options(b).join(', ')})` : ''}`,
  ];
  const body = ref(b.material_id);
  const back = ref(b.back_material_id);
  if (body) parts.push(`corpul din ${body}`);
  if (back) parts.push(`spatele din ${back}`);
  if (b.rounded_end) parts.push(`capăt rotunjit în ${b.rounded_end.side === 'left' ? 'stânga' : 'dreapta'}, rază ${cm(b.rounded_end.radius_mm)} (rounded_end ${JSON.stringify(b.rounded_end)})`);
  return `${parts.join(', ')}. Am completat toate datele în formular: fă direct propunerea, într-un loc liber din cameră.`;
}
