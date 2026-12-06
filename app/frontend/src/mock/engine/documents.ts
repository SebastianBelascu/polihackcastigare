// Generatoare SIMULATE de documente tehnice (BACKEND.md §10.4).
// DXF-ul e generic (contururi de piese pe plăci): se deschide în orice CAD, dar NU e program CNC.

import type { Bom } from './bom';
import type { NestResult } from './nesting';
import { materialRow } from './catalog';

const ascii = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7E]/g, '');
const csvCell = (v: string | number) => {
  const s = String(v);
  return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows: (string | number)[][]) => rows.map((r) => r.map(csvCell).join(';')).join('\n');

export function cutListCsv(b: Bom, versionId: string) {
  return csv([
    ['# Lista de taiere', `versiunea ${versionId}`, 'PRELIMINAR - de verificat de tehnolog'],
    ['ID', 'Corp', 'Piesa', 'Material', 'Lungime (mm)', 'Latime (mm)', 'Grosime (mm)', 'Buc', 'Fibra pe lungime', 'Cant (m)'],
    ...b.pieces.map((p) => [p.id, p.furniture, p.label, materialRow(p.material_id).name, p.length, p.width, p.thickness, 1, p.grain ? 'da' : 'nu', p.edge_m]),
  ]);
}

export function bomCsv(b: Bom, versionId: string) {
  const byMat = new Map<string, number>();
  for (const p of b.pieces) byMat.set(p.material_id, (byMat.get(p.material_id) ?? 0) + (p.length * p.width) / 1e6);
  return csv([
    ['# Lista de materiale (BOM)', `versiunea ${versionId}`],
    ['Tip', 'Cod', 'Descriere', 'Cantitate', 'UM'],
    ...[...byMat].map(([id, m2]) => ['placa', id, materialRow(id).name, m2.toFixed(2), 'm2 net']),
    ['cant', 'EDGE', 'Cant ABS', b.ops.edge_m, 'm'],
    ...b.hardware.map((h) => ['feronerie', h.code, h.label, h.qty, 'buc']),
  ]);
}

export function nestingDxf(n: NestResult) {
  const out: string[] = ['0', 'SECTION', '2', 'ENTITIES'];
  const line = (layer: string, x1: number, y1: number, x2: number, y2: number) =>
    out.push('0', 'LINE', '8', layer, '10', String(x1), '20', String(y1), '30', '0', '11', String(x2), '21', String(y2), '31', '0');
  const rect = (layer: string, x: number, y: number, w: number, h: number) => {
    line(layer, x, y, x + w, y);
    line(layer, x + w, y, x + w, y + h);
    line(layer, x + w, y + h, x, y + h);
    line(layer, x, y + h, x, y);
  };
  const text = (layer: string, x: number, y: number, h: number, t: string) =>
    out.push('0', 'TEXT', '8', layer, '10', String(x), '20', String(y), '30', '0', '40', String(h), '1', ascii(t));

  n.materials.forEach((m, gi) => {
    const oy = gi * (m.sheet_h + 800);
    m.sheets.forEach((s, si) => {
      const ox = si * (m.sheet_w + 400);
      rect('PLACA', ox, oy, m.sheet_w, m.sheet_h);
      text('ETICHETE', ox, oy + m.sheet_h + 60, 60, `${materialRow(m.material_id).name} - placa ${s.index}/${m.sheets.length} - ${Math.round(s.utilization * 100)}%`);
      for (const p of s.placements) {
        rect('PIESE', ox + p.x, oy + p.y, p.w, p.h);
        text('ETICHETE', ox + p.x + 20, oy + p.y + 30, Math.min(40, p.h / 3), `${p.label} ${p.w}x${p.h}${p.rotated ? ' R' : ''}`);
      }
    });
  });
  out.push('0', 'ENDSEC', '0', 'EOF');
  return out.join('\n');
}

export function productionReport(input: {
  orderId: string;
  versionId: string;
  title: string;
  bom: Bom;
  nest: NestResult;
  operations: string[];
  blockers: { code: string; message: string }[];
  assumptions: string[];
  explanation: string;
}) {
  const { bom: b, nest: n } = input;
  return [
    `RAPORT DE PRODUCȚIE — PRELIMINAR`,
    `Comanda ${input.orderId} · ${input.title} · versiunea ${input.versionId}`,
    `Documentul nu autorizează producția. Necesită verificarea tehnică a atelierului.`,
    '',
    'FLUXUL DE FABRICAȚIE',
    ...input.operations.map((o, i) => `${i + 1}. ${o}`),
    '',
    'CONSUM (simulare de nesting, euristică)',
    ...n.materials.map((m) => `- ${materialRow(m.material_id).name}: ${m.sheets.length} plăci, utilizare medie ${Math.round(m.utilization * 100)}%`),
    `- Cant: ${b.ops.edge_m} m`,
    ...b.hardware.map((h) => `- ${h.label}: ${h.qty} buc`),
    '',
    'BLOCAJE ȘI DATE LIPSĂ',
    ...(input.blockers.length ? input.blockers.map((x) => `- [${x.code}] ${x.message}`) : ['- niciunul']),
    '',
    'IPOTEZE',
    ...input.assumptions.map((a) => `- ${a}`),
    '',
    'EXPLICAȚIE',
    input.explanation,
  ].join('\n');
}

export function assemblyPlan(b: Bom, title: string) {
  return [
    `PLAN DE ASAMBLARE — ${title} (preliminar)`,
    '',
    '1. Verifică piesele după lista de tăiere și etichete.',
    '2. Montează excentricele în laterale, bază și blatul de sus.',
    `3. Asamblează carcasa pe podea, cu fața în sus; apoi ${b.counts.dividers ? `cei ${b.counts.dividers} separatori` : 'fără separatori'}.`,
    '4. Prinde spatele din HDF în cuie/capse, verificând diagonalele (carcasa la echer).',
    '5. Ridică dulapul, fixează-l de perete cu 2 colțare.',
    `6. Montează glisierele și cele ${b.counts.drawers} sertare.`,
    `7. Pune suporții și cele ${b.counts.shelves} polițe, apoi bara de haine.`,
    `8. Agață cele ${b.counts.doors} uși pe balamale și reglează rosturile la 3 mm.`,
    '9. Montează mânerele și curăță.',
  ].join('\n');
}
