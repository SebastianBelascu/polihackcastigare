// Interogări peste snapshot: găsirea pieselor, etichete pentru chip-urile de selecție.

import type { Component, Furniture, ProjectSnapshot } from '../contract/snapshot';

export interface Found {
  furniture: Furniture;
  component: Component | null; // null = tot corpul
}

export function findPart(s: ProjectSnapshot | null, id: string): Found | null {
  if (!s) return null;
  for (const f of s.furniture) {
    if (f.id === id) return { furniture: f, component: null };
    const c = f.components.find((x) => x.id === id);
    if (c) return { furniture: f, component: c };
  }
  return null;
}

export function partLabel(s: ProjectSnapshot | null, id: string): string {
  const f = findPart(s, id);
  if (!f) return 'piesă inexistentă';
  const fl = f.furniture.label ?? 'Corp';
  return f.component ? `${f.component.label ?? f.component.type} · ${fl}` : fl;
}

export function dims(f: Furniture) {
  if (f.dimensions_mm) return f.dimensions_mm;
  let maxX = 0;
  let maxY = 0;
  let maxZ = 0;
  for (const c of f.components) {
    for (const [x, y] of c.outline_mm) {
      maxX = Math.max(maxX, c.position_mm[0] + x);
      maxY = Math.max(maxY, c.position_mm[1] + y);
    }
    maxZ = Math.max(maxZ, c.position_mm[2] + c.thickness_mm);
  }
  return { width: maxX, height: maxY, depth: maxZ };
}

export function outlineSize(c: Component) {
  const xs = c.outline_mm.map((v) => v[0]);
  const ys = c.outline_mm.map((v) => v[1]);
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

export const isFront = (c: Component) => c.type === 'door' || c.type === 'drawer_front' || c.type === 'mirror' || (c.type === 'handle' && !c.id.includes('drawer'));

export const lei = (minor: number | null | undefined) => (minor == null ? '—' : `${new Intl.NumberFormat('ro-RO').format(Math.round(minor / 100))} lei`);
export const cmLabel = (mm: number) => `${Math.round(mm / 10)} cm`;

/** Mobilierul unei variante de ofertă: plăcile de corp trec în materialul variantei; spatele, blatul și accesoriile rămân. */
export function swapMaterials(furniture: Furniture[], swaps: Record<string, string> | undefined): Furniture[] {
  if (!swaps || !Object.keys(swaps).length) return furniture;
  return furniture.map((f) => ({
    ...f,
    components: f.components.map((c) => ((c.kind ?? 'board') === 'board' && swaps[c.material_id] ? { ...c, material_id: swaps[c.material_id] } : c)),
  }));
}
