// Pricing Engine SIMULAT, determinist (BACKEND.md §9). Bani în unități minore, fără float în totaluri.

import type { MaterialNeed, PricingAssessment, QuoteLine } from '../../contract/snapshot';
import { bom, type Bom } from './bom';
import { materialRow, RATES } from './catalog';
import { nest, type NestResult } from './nesting';
import type { WardrobeParams } from './wardrobe';

export interface PriceCalc {
  bom: Bom;
  nest: NestResult;
  cost_lines: QuoteLine[];
  cost_total: number;
  product_price: number;
  transport_price: number;
  installation_price: number;
  price_without_tax: number;
  tax: number;
  total: number;
  labor_hours: number;
  needs: MaterialNeed[];
  delivery_days: number;
}

const round10lei = (minor: number) => Math.round(minor / 1000) * 1000;

export function standardHours(b: Bom, corpuri: number) {
  return Math.round((corpuri * 1.2 + b.counts.doors * 0.25 + b.counts.drawers * 0.4 + b.counts.shelves * 0.08 + b.counts.dividers * 0.2) * 10) / 10;
}

export function calculate(
  list: WardrobeParams[],
  assessment: PricingAssessment | null,
  opts: { shipping: boolean; installation: boolean },
  available: Record<string, number>,
): PriceCalc {
  const b = bom(list);
  const n = nest(b.pieces);

  let materials = 0;
  const sheetsLabel: string[] = [];
  const needs: MaterialNeed[] = [];
  for (const m of n.materials) {
    const row = materialRow(m.material_id);
    materials += m.sheets.length * row.sheet_price_minor;
    sheetsLabel.push(`${m.sheets.length} × ${row.name}`);
    const stock = available[m.material_id] ?? 0;
    needs.push({ material_id: m.material_id, sheets_needed: m.sheets.length, sheets_in_stock: stock, missing: Math.max(0, m.sheets.length - stock) });
  }
  const edge = Math.round(b.ops.edge_m * RATES.edge_per_m);
  const hardware = b.hardware.reduce((s, h) => s + h.qty * h.unit_minor, 0);
  const machining = b.ops.cuts * RATES.cut + b.ops.holes * RATES.hole;
  const std = standardHours(b, list.length);
  const extra = assessment ? assessment.labor_estimates.reduce((s, l) => s + l.person_hours, 0) : 0;
  const labor_hours = Math.round((std + extra) * 10) / 10;
  const labor = Math.round(labor_hours * RATES.labor_hour);
  const packaging = RATES.packaging * list.length;
  const transport = opts.shipping ? RATES.transport : 0;
  const installation = opts.installation ? RATES.installation * list.length : 0;

  const cost_lines: QuoteLine[] = [
    { label: 'Plăci', detail: sheetsLabel.join(', '), amount_minor: materials },
    { label: 'Cant', detail: `${b.ops.edge_m} m`, amount_minor: edge },
    { label: 'Feronerie', detail: b.hardware.map((h) => `${h.qty} ${h.label.toLowerCase()}`).join(', '), amount_minor: hardware },
    { label: 'Debitare și găurire', detail: `${b.ops.cuts} tăieturi, ${b.ops.holes} găuri`, amount_minor: machining },
    { label: 'Manoperă', detail: `${std} h standard${extra ? ` + ${extra} h estimate de agentul de ofertare` : ''}`, amount_minor: labor },
    { label: 'Ambalare', amount_minor: packaging },
  ];
  if (transport) cost_lines.push({ label: 'Transport', amount_minor: transport });
  if (installation) cost_lines.push({ label: 'Montaj', amount_minor: installation });

  const productCost = materials + edge + hardware + machining + labor + packaging;
  const cost_total = productCost + transport + installation;
  const product_price = round10lei(productCost / (1 - RATES.margin));
  const transport_price = round10lei(transport / (1 - RATES.margin));
  const installation_price = round10lei(installation / (1 - RATES.margin));
  const price_without_tax = product_price + transport_price + installation_price;
  const tax = Math.round(price_without_tax * RATES.tax);
  const lead = Math.max(0, ...needs.filter((x) => x.missing > 0).map((x) => materialRow(x.material_id).lead_days));

  return {
    bom: b,
    nest: n,
    cost_lines,
    cost_total,
    product_price,
    transport_price,
    installation_price,
    price_without_tax,
    tax,
    total: price_without_tax + tax,
    labor_hours,
    needs,
    delivery_days: RATES.workshop_days + lead,
  };
}
