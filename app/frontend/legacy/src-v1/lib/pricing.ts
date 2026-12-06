import type { DesignOptions, FurnitureModule } from '../types';
import { BUSINESS_RULES as R, HANDLES, HARDWARE_STOCK, materialById, templateById } from './catalog';

export interface Panel {
  moduleId: string;
  module: string;
  part: string;
  length: number;
  width: number;
  qty: number;
  material: 'corp' | 'hdf';
  edge: number; // metri de cant pe bucată
}

const T = 18; // grosimea plăcii

/** Lista de debitare, derivată din modulele parametrice. Aceeași sursă ca randarea 3D. */
export function cutList(modules: FurnitureModule[]): Panel[] {
  const out: Panel[] = [];
  for (const m of modules) {
    const t = templateById(m.templateId);
    const doors = t?.doors ?? 0;
    const drawers = t?.drawers ?? 0;
    const shelves = t?.shelves ?? 0;
    const inner = m.w - 2 * T;
    const add = (part: string, length: number, width: number, qty: number, material: Panel['material'] = 'corp', edgeSides = 1) =>
      qty > 0 && out.push({ moduleId: m.id, module: m.name, part, length: Math.round(length), width: Math.round(width), qty, material, edge: (edgeSides * length) / 1000 });

    if (m.templateId === 'pat') {
      add('Laterală pat', m.d, m.h, 2);
      add('Tăblie / picioare', m.w, m.h, 2);
      add('Sertar pat (front)', m.d / 2 - 20, 200, drawers, 'corp', 2);
      continue;
    }
    if (m.templateId === 'birou') {
      add('Blat', m.w, m.d, 1, 'corp', 2);
      add('Laterală', m.d, m.h - T, 2);
      add('Front sertar', 400, 160, drawers, 'corp', 2);
      add('Corp sertare', m.d - 50, 150, drawers * 2);
      continue;
    }
    add('Laterală', m.h, m.d, 2);
    add('Blat / fund', inner, m.d, 2);
    add('Spate', m.w - 4, m.h - 4, 1, 'hdf', 0);
    add('Polită', inner - 2, m.d - 20, shelves);
    if (doors) add('Ușă', m.h - 4, m.w / doors - 4, doors, 'corp', 2);
    if (drawers) {
      const fh = doors ? 180 : (m.h - 100) / drawers;
      add('Front sertar', m.w - 4, fh - 4, drawers, 'corp', 2);
      add('Corp sertar', m.d - 50, 150, drawers * 2);
    }
  }
  return out;
}

export function panelArea(panels: Panel[], material: Panel['material']) {
  return panels.filter((p) => p.material === material).reduce((s, p) => s + (p.length * p.width * p.qty) / 1e6, 0);
}

export interface Hardware { hinges: number; slides: number; handles: number }

export function hardwareFor(modules: FurnitureModule[]): Hardware {
  let hinges = 0, slides = 0, handles = 0;
  for (const m of modules) {
    const t = templateById(m.templateId);
    if (!t) continue;
    hinges += t.doors * (m.h > 1500 ? 3 : 2);
    slides += t.drawers;
    handles += t.doors + t.drawers;
  }
  return { hinges, slides, handles };
}

export interface Quote {
  boardM2: number;
  hdfM2: number;
  edgeM: number;
  panels: number;
  lines: { label: string; value: number }[];
  cost: number;
  listPrice: number;
  discount: number;
  total: number;
  profit: number;
  volumeM3: number;
}

export function quote(modules: FurnitureModule[], opt: DesignOptions, discountPct = 0): Quote {
  const panels = cutList(modules);
  const mat = materialById(opt.material);
  const boardM2 = panelArea(panels, 'corp') * 1.12; // +12% pierderi la debitare
  const hdfM2 = panelArea(panels, 'hdf');
  const edgeM = panels.reduce((s, p) => s + p.edge * p.qty, 0);
  const pieces = panels.reduce((s, p) => s + p.qty, 0);
  const hw = hardwareFor(modules);
  const handle = HANDLES.find((h) => h.id === opt.handles) ?? HANDLES[0];
  const volumeM3 = modules.reduce((s, m) => s + (m.w * m.d * m.h) / 1e9, 0);

  const lines = [
    { label: `${mat.name}, ${boardM2.toFixed(1)} m²`, value: boardM2 * mat.pricePerM2 },
    { label: `Spate HDF, ${hdfM2.toFixed(1)} m²`, value: hdfM2 * 25 },
    { label: `Cant ABS, ${edgeM.toFixed(0)} m`, value: edgeM * R.edgeBandingPerM },
    { label: `Feronerie: ${hw.hinges} balamale, ${hw.slides} glisiere`, value: hw.hinges * R.hingePrice + hw.slides * R.slidePrice },
    { label: `${handle.name}, ${hw.handles} buc.`, value: hw.handles * handle.price },
    { label: `Manoperă, ${pieces} piese`, value: pieces * R.labourPerPanel },
    { label: `Transport și montaj`, value: modules.length ? R.transportBase + volumeM3 * R.transportPerM3 : 0 },
  ];
  const cost = lines.reduce((s, l) => s + l.value, 0);
  const listPrice = cost / (1 - R.margin);
  const d = Math.min(Math.max(discountPct, 0), R.maxDiscount);
  const total = listPrice * (1 - d);
  return { boardM2, hdfM2, edgeM, panels: pieces, lines, cost, listPrice, discount: d, total, profit: total - cost, volumeM3 };
}

export interface StockCheck {
  item: string;
  need: number;
  have: number;
  unit: string;
  ok: boolean;
}

export function stockCheck(modules: FurnitureModule[], opt: DesignOptions, stock: Record<string, number>): StockCheck[] {
  const q = quote(modules, opt);
  const hw = hardwareFor(modules);
  const mat = materialById(opt.material);
  const rows = [
    { item: mat.name, need: q.boardM2, have: stock[mat.id] ?? 0, unit: 'm²' },
    { item: 'Balamale', need: hw.hinges, have: stock.balamale ?? HARDWARE_STOCK.balamale, unit: 'buc.' },
    { item: 'Glisiere', need: hw.slides, have: stock.glisiere ?? HARDWARE_STOCK.glisiere, unit: 'buc.' },
    { item: 'Mânere', need: hw.handles, have: stock.manere ?? HARDWARE_STOCK.manere, unit: 'buc.' },
  ];
  return rows.map((r) => ({ ...r, ok: r.have >= r.need }));
}

export const lei = (v: number) =>
  new Intl.NumberFormat('ro-RO', { style: 'currency', currency: 'RON', maximumFractionDigits: 0 }).format(v);
