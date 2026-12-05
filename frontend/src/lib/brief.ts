// Formularul WardrobeBrief transformat în mesajul trimis agentului de design.
// Mesajul e complet (cote, uși, polițe, materiale cu ID-ul din catalog), ca agentul
// să poată propune din prima, fără întrebări suplimentare.

import type { Material } from '../contract/snapshot';

export interface BriefData {
  width_mm: number;
  height_mm: number;
  depth_mm: number;
  doors: number;
  shelves: number;
  material_id: string | null;
  back_material_id?: string | null;
}

const cm = (mm: number) => `${Math.round(mm / 10)} cm`;

export function briefData(d: Record<string, unknown>): BriefData {
  const n = (v: unknown, f: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : f);
  return {
    width_mm: n(d.width_mm, 1000),
    height_mm: n(d.height_mm, 2200),
    depth_mm: n(d.depth_mm, 600),
    doors: Math.max(0, Math.round(Number(d.doors ?? 2))),
    shelves: Math.max(0, Math.round(Number(d.shelves ?? 3))),
    material_id: d.material_id ? String(d.material_id) : null,
    back_material_id: d.back_material_id ? String(d.back_material_id) : null,
  };
}

/** Rezumatul scurt, pentru chat. */
export function briefSummary(b: BriefData, mats: Record<string, Material | undefined>): string {
  const body = b.material_id ? mats[b.material_id]?.name : null;
  return `Dulap ${cm(b.width_mm)} × ${cm(b.height_mm)} × ${cm(b.depth_mm)}, ${b.doors} ${b.doors === 1 ? 'ușă' : 'uși'}, ${b.shelves} ${b.shelves === 1 ? 'poliță' : 'polițe'}${body ? `, ${body}` : ''}`;
}

/** Mesajul pentru agent: limbaj natural + ID-urile exacte din catalog. */
export function briefMessage(b: BriefData, mats: Record<string, Material | undefined>): string {
  const ref = (id: string | null | undefined) => {
    if (!id) return null;
    const m = mats[id];
    return m ? `${m.name} (${m.code ? `${m.code}, ` : ''}material_id ${id})` : `material_id ${id}`;
  };
  const parts = [
    `Vreau un dulap cu lățimea ${cm(b.width_mm)}, înălțimea ${cm(b.height_mm)} și adâncimea ${cm(b.depth_mm)} (${b.width_mm} × ${b.height_mm} × ${b.depth_mm} mm)`,
    `${b.doors} ${b.doors === 1 ? 'ușă' : 'uși'} și ${b.shelves} ${b.shelves === 1 ? 'poliță' : 'polițe'}`,
  ];
  const body = ref(b.material_id);
  const back = ref(b.back_material_id);
  if (body) parts.push(`corpul din ${body}`);
  if (back) parts.push(`spatele din ${back}`);
  return `${parts.join(', ')}. Am completat toate datele în formular: fă direct propunerea.`;
}
