// Documentation & Execution Agent SIMULAT (BACKEND.md §10). Coordonează generatoarele deterministe,
// raportează blocajele și explică fluxul. Nu aprobă producția și nu modifică versiunea acceptată.

import type { Blocker, Order, OrderDocument, Procurement } from '../../contract/snapshot';
import { bom } from '../engine/bom';
import { nest } from '../engine/nesting';
import { assemblyPlan, bomCsv, cutListCsv, nestingDxf, productionReport } from '../engine/documents';
import { materialRow, SUPPLIER } from '../engine/catalog';
import type { WardrobeParams } from '../engine/wardrobe';

export function prepare(order: Order, params: WardrobeParams[], available: Record<string, number>) {
  const b = bom(params);
  const n = nest(b.pieces);
  const needs = n.materials.map((m) => {
    const stock = available[m.material_id] ?? 0;
    return { material_id: m.material_id, sheets_needed: m.sheets.length, sheets_in_stock: stock, missing: Math.max(0, m.sheets.length - stock) };
  });

  const blockers: Blocker[] = [
    ...needs.filter((x) => x.missing > 0).map((x) => ({ code: 'MATERIAL_SHORTAGE', severity: 'blocking' as const, message: `Lipsesc ${x.missing} plăci ${materialRow(x.material_id).name}. Tăierea nu poate porni până nu intră în stoc.` })),
    { code: 'HINGE_SPEC_PRELIMINARY', severity: 'warning', message: 'Găurirea pentru balamale folosește cota standard (Ø35, la 22 mm de margine). Confirmă modelul de balamale din stoc.' },
    ...(n.oversize.length ? [{ code: 'PIECE_EXCEEDS_SHEET', severity: 'blocking' as const, message: `${n.oversize.length} piese nu încap pe placă.` }] : []),
  ];

  const operations = [
    'Pregătirea plăcilor și verificarea fibrei',
    `Debitare (${b.ops.cuts} tăieturi, pe ${n.materials.reduce((s, m) => s + m.sheets.length, 0)} plăci)`,
    `Cantuire (${b.ops.edge_m} m)`,
    `Găurire pentru balamale, excentrice și suporți (${b.ops.holes} găuri)`,
    'Control dimensional și etichetare piese',
    'Preasamblare de probă a carcasei',
    'Ambalare pe colete',
    'Transport și montaj la client',
  ];

  const missing = needs.filter((x) => x.missing > 0);
  const explanation = [
    `Am analizat versiunea ${order.version_id} acceptată în oferta ${order.quote_id}.`,
    `Sunt ${b.pieces.length} piese din ${n.materials.length} materiale și ${b.hardware.reduce((s, h) => s + h.qty, 0)} piese de feronerie.`,
    missing.length
      ? `Lipsesc din stoc ${missing.map((x) => `${x.missing} plăci ${materialRow(x.material_id).name}`).join(' și ')}; am pregătit comanda către furnizor, dar trimiterea o aprobă atelierul.`
      : 'Toate plăcile sunt în stoc.',
    'Documentele sunt preliminare până la verificarea tehnică. DXF-ul conține contururile pieselor pe plăci și nu este un program CNC.',
  ].join(' ');

  const doc = (type: OrderDocument['type'], name: string, mime: string): OrderDocument => ({
    id: `${order.id}.${type}`,
    type,
    name,
    status: 'preliminary',
    url: `mock://${order.id}/${type}`,
    mime,
    version_id: order.version_id,
  });
  const documents = [
    doc('cut_list', `${order.id}-lista-taiere.csv`, 'text/csv'),
    doc('bom', `${order.id}-bom.csv`, 'text/csv'),
    doc('dxf', `${order.id}-nesting.dxf`, 'application/dxf'),
    doc('report', `${order.id}-raport-productie.txt`, 'text/plain'),
    doc('assembly', `${order.id}-asamblare.txt`, 'text/plain'),
  ];

  const procurement: Procurement | null = missing.length
    ? {
        id: `${order.id}.proc`,
        status: 'proposed',
        supplier: SUPPLIER,
        lines: missing.map((x) => ({ material_id: x.material_id, sheets: x.missing })),
        eta: null,
        email_draft: [
          `Bună ziua,`,
          ``,
          `Vă rugăm să ne livrați pentru comanda ${order.id}:`,
          ...missing.map((x) => `- ${x.missing} plăci ${materialRow(x.material_id).name}, 2800 × 2070 mm`),
          ``,
          `Livrare la atelier, cât mai repede. Mulțumim,`,
          `Atelierul lui Gheorghe`,
        ].join('\n'),
      }
    : null;

  return { documents, blockers, operations, explanation, needs, procurement, bom: b, nest: n };
}

/** Conținutul unui document, regenerat determinist din versiunea acceptată. */
export function renderDocument(order: Order, params: WardrobeParams[], type: OrderDocument['type']) {
  const b = bom(params);
  const n = nest(b.pieces);
  switch (type) {
    case 'cut_list':
      return cutListCsv(b, order.version_id);
    case 'bom':
      return bomCsv(b, order.version_id);
    case 'dxf':
    case 'nesting':
      return nestingDxf(n);
    case 'assembly':
      return assemblyPlan(b, order.title);
    case 'report':
      return productionReport({
        orderId: order.id,
        versionId: order.version_id,
        title: order.title,
        bom: b,
        nest: n,
        operations: order.documentation.operations,
        blockers: order.documentation.blockers,
        assumptions: ['Balamale aplicate standard', 'Kerf 4 mm, margini 10 mm', 'Fibra pe lungimea pieselor din PAL cu decor lemn'],
        explanation: order.documentation.explanation ?? '',
      });
  }
}
