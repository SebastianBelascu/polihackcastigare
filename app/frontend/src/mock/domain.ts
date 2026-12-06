// Serviciul de domeniu SIMULAT: versiuni, validare, estimare, ofertă, comenzi.
// Folosit și de rutele REST, și de workflow (aceleași reguli pentru editări manuale și AI).

import type { AiUsage, Estimate, Order, ProjectSnapshot, Quote, Version } from '../contract/snapshot';
import { db, now, save, uid, type ProjectRow, type VersionRow } from './db';
import { buildFurniture, type WardrobeParams } from './engine/wardrobe';
import { validate } from './engine/validate';
import { calculate, type PriceCalc } from './engine/pricing';
import { AI_WARN, MATERIALS, RATES, materialRow } from './engine/catalog';

export function available(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(db.inventory)) out[k] = Math.max(0, v - (db.reserved[k] ?? 0));
  return out;
}

export function aiUsage(p: ProjectRow): AiUsage {
  const status = p.ai.used >= p.ai.limit ? 'quota_exhausted' : p.ai.used >= p.ai.limit * AI_WARN ? 'warning' : 'available';
  return { used_tokens: p.ai.used, limit_tokens: p.ai.limit, status, warn_at_tokens: Math.round(p.ai.limit * AI_WARN), access_request: p.ai.request };
}

export function publicSnapshot(p: ProjectRow): ProjectSnapshot {
  const status: ProjectSnapshot['status'] = p.order_id
    ? 'ordered'
    : p.quote_id
      ? 'quote_ready'
      : p.room.measurements_status !== 'confirmed'
        ? 'room_setup'
        : p.furniture.length
          ? 'design_review'
          : 'collecting_requirements';
  return structuredClone({
    project_id: p.id,
    version_id: p.current_version_id,
    status,
    requirements: p.requirements,
    room: p.room,
    furniture: p.furniture.map(buildFurniture),
    validation: p.validation,
    estimate: p.estimate,
    ai_usage: aiUsage(p),
    pending_interaction: p.pending ? { id: p.pending.id, kind: p.pending.kind, surface_id: p.pending.surface_id } : null,
    quote_id: p.quote_id,
    order_id: p.order_id,
  });
}

export function versionsOf(p: ProjectRow): Version[] {
  return p.versions
    .map((v) => ({ id: v.id, number: v.number, parent_id: v.parent_id, author: v.author, description: v.description, created_at: v.created_at, current: v.id === p.current_version_id, restored_from: v.restored_from }))
    .reverse();
}

export function validateList(p: ProjectRow, list: WardrobeParams[]) {
  return validate(p.room.geometry ?? null, p.room.measurements_status === 'confirmed', list);
}

/** Commit tranzacțional: versiune nouă, validare, estimare marcată neactuală. */
export function commit(p: ProjectRow, furniture: WardrobeParams[], description: string, author: VersionRow['author'], restoredFrom: string | null = null) {
  const number = p.versions.length + 1;
  const v: VersionRow = {
    id: `v${number}`,
    number,
    parent_id: p.current_version_id,
    restored_from: restoredFrom,
    author,
    description,
    created_at: now(),
    furniture: structuredClone(furniture),
  };
  p.versions.push(v);
  p.current_version_id = v.id;
  p.furniture = structuredClone(furniture);
  p.validation = validateList(p, p.furniture);
  p.estimate = { ...p.estimate, status: p.furniture.length ? 'stale' : 'incomplete' };
  p.pending = null;
  if (p.quote_id) {
    const q = db.quotes[p.quote_id];
    if (q && q.status === 'final') q.status = 'superseded';
    p.quote_id = null;
  }
  p.updated_at = now();
  if (p.furniture.length) p.title = p.furniture.map((f) => f.label).join(', ');
  save();
  return v;
}

export function priceFor(p: ProjectRow, list = p.furniture): PriceCalc {
  return calculate(list, p.assessment, { shipping: true, installation: true }, available());
}

export function comparable(p: ProjectRow, c: PriceCalc) {
  const b = p.requirements.budget;
  let amount = c.total;
  if (b && !b.includes_tax) amount -= c.tax;
  if (b && !b.includes_shipping) amount -= Math.round(c.transport_price * (1 + RATES.tax));
  if (b && !b.includes_installation) amount -= Math.round(c.installation_price * (1 + RATES.tax));
  return amount;
}

/** Recalculare controlată pentru versiunea curentă. */
export function recomputeEstimate(p: ProjectRow): Estimate {
  if (!p.furniture.length) {
    p.estimate = { status: 'incomplete', version_id: p.current_version_id, total_minor: null, currency: 'RON', missing: ['mobilier'] };
  } else if (p.validation.status === 'invalid') {
    p.estimate = { status: 'incomplete', version_id: p.current_version_id, total_minor: null, currency: 'RON', missing: ['un design valid'] };
  } else {
    const c = priceFor(p);
    const b = p.requirements.budget;
    const cmp = comparable(p, c);
    const budget_status = !b || b.amount_minor === null ? 'no_budget' : cmp <= b.amount_minor ? 'within' : 'over';
    p.estimate = {
      status: p.room.measurements_status === 'confirmed' ? 'valid' : 'preliminary',
      version_id: p.current_version_id,
      total_minor: c.total,
      currency: 'RON',
      includes: { tax: true, shipping: true, installation: true },
      budget_status,
      over_budget_minor: budget_status === 'over' && b?.amount_minor != null ? cmp - b.amount_minor : null,
      delivery_days: c.delivery_days,
      missing: c.nest.oversize.length ? ['piese mai mari decât placa'] : [],
    };
  }
  p.updated_at = now();
  save();
  return p.estimate;
}

function quoteOf(p: ProjectRow, list: WardrobeParams[], c: PriceCalc, valid: string): Quote {
  return {
    id: uid('quote'),
    project_id: p.id,
    version_id: p.current_version_id!,
    created_at: now(),
    status: 'final',
    lines: [
      { label: 'Mobilier la comandă', detail: 'Materiale, debitare, cant, feronerie, asamblare, ambalare', amount_minor: c.product_price },
      { label: 'Transport', detail: 'Până la ușa ta, în oraș', amount_minor: c.transport_price },
      { label: 'Montaj', detail: 'Montaj complet și fixare de perete', amount_minor: c.installation_price },
    ],
    services: { included: ['Transport', 'Montaj', 'Fixare de perete', 'Garanție 2 ani'], excluded: ['Demontarea mobilierului vechi', 'Lucrări de zidărie sau electrice'] },
    subtotal_minor: c.price_without_tax,
    tax_minor: c.tax,
    tax_label: RATES.tax_label,
    total_minor: c.total,
    currency: 'RON',
    valid_until: valid,
    delivery_days: c.delivery_days,
    furniture_summary: list.map((f) => {
      const mats = [...new Set([f.carcass_material, f.front_material])].map((m) => materialRow(m).name).join(' / ');
      return `${f.label}: ${f.width / 10} × ${f.depth / 10} × ${f.height / 10} cm, ${f.door_ids.length} uși, ${mats}`;
    }),
    pdf_url: null,
    variants: [],
    email: null,
  };
}

const TIER_LABELS: Record<number, string[]> = { 1: ['Varianta ta'], 2: ['Economic', 'Premium'], 3: ['Economic', 'Standard', 'Premium'] };

/** Oferta, plus același mobilier în cea mai ieftină și cea mai scumpă altă placă de corp (Economic / Standard / Premium). */
export function createQuote(p: ProjectRow): Quote {
  const valid = new Date(Date.now() + RATES.quote_valid_days * 864e5).toISOString();
  const head = quoteOf(p, p.furniture, priceFor(p), valid);
  const body = [...new Set(p.furniture.flatMap((f) => [f.carcass_material, f.front_material]))];
  const options = MATERIALS.filter((m) => m.kind === 'board' && m.available && !(body.length === 1 && body[0] === m.id)).sort((a, b) => a.sheet_price_minor - b.sheet_price_minor);
  const picked = options.length > 2 ? [options[0], options[options.length - 1]] : options;
  const entries = [{ quote: head, swaps: {} as Record<string, string>, materials: body }];
  for (const m of picked) {
    const list = p.furniture.map((f) => ({ ...f, carcass_material: m.id, front_material: m.id }));
    const q = quoteOf(p, list, priceFor(p, list), valid);
    db.quotes[q.id] = q;
    entries.push({ quote: q, swaps: Object.fromEntries(body.filter((b) => b !== m.id).map((b) => [b, m.id])), materials: [m.id] });
  }
  entries.sort((a, b) => a.quote.total_minor - b.quote.total_minor);
  const labels = TIER_LABELS[entries.length];
  head.variants =
    entries.length < 2
      ? []
      : entries.map((e, i) => ({
          quote_id: e.quote.id,
          label: labels[i],
          design: e.quote === head,
          swaps: e.swaps,
          body_material_ids: e.materials,
          status: e.quote.status,
          subtotal_minor: e.quote.subtotal_minor,
          tax_minor: e.quote.tax_minor,
          total_minor: e.quote.total_minor,
          pdf_url: null,
        }));
  db.quotes[head.id] = head;
  p.quote_id = head.id;
  save();
  return head;
}

/** Oferta care conține varianta `qid` (sau oferta însăși). */
export function headOf(qid: string): Quote | undefined {
  // întâi oferta care o conține ca variantă: varianta e și ea un rând în db.quotes
  return Object.values(db.quotes).find((q) => q.variants?.some((v) => v.quote_id === qid)) ?? db.quotes[qid];
}

export function orderFromQuote(p: ProjectRow, q: Quote, client: Order['client']) {
  const v = p.versions.find((x) => x.id === q.version_id)!;
  // varianta aleasă la acceptare schimbă plăcile corpului: comanda se calculează pe ele
  const head = headOf(q.id);
  const swaps = head?.variants?.find((x) => x.quote_id === q.id)?.swaps ?? {};
  const furniture = v.furniture.map((f) => ({ ...f, carcass_material: swaps[f.carcass_material] ?? f.carcass_material, front_material: swaps[f.front_material] ?? f.front_material }));
  const c = calculate(furniture, p.assessment, { shipping: true, installation: true }, available());
  const id = `CMD-${1040 + Object.keys(db.orders).length + 1}`;
  const order: Order & { furniture_params: WardrobeParams[] } = {
    id,
    project_id: p.id,
    quote_id: q.id,
    version_id: q.version_id,
    created_at: now(),
    client,
    title: v.furniture.map((f) => f.label).join(', ') || 'Mobilier',
    status: 'awaiting_payment',
    total_minor: q.total_minor,
    payment: { status: 'pending', demo: true },
    documentation: { status: 'not_started', documents: [], blockers: [], explanation: null, operations: [] },
    materials: c.needs,
    procurement: null,
    production_authorized: false,
    internal: {
      cost_lines: c.cost_lines,
      cost_total_minor: c.cost_total,
      price_without_tax_minor: c.price_without_tax,
      margin_pct: Math.round(RATES.margin * 100),
      sheets: c.nest.materials.map((m) => ({ material_id: m.material_id, sheets: m.sheets.length, utilization: Math.round(m.utilization * 100) / 100 })),
      assessment: p.assessment,
    },
    furniture_params: structuredClone(furniture),
  };
  db.orders[id] = order;
  q.status = 'accepted';
  // celelalte variante ale ofertei rămân neacceptate
  if (head?.variants?.length) {
    for (const x of head.variants) {
      x.status = x.quote_id === q.id ? 'accepted' : 'superseded';
      const other = db.quotes[x.quote_id];
      if (other && other.id !== q.id && other.status === 'final') other.status = 'superseded';
    }
  }
  p.order_id = id;
  save();
  return order;
}

/** Proiecția comenzii pentru rol: clientul nu primește costuri interne (FRONTEND.md §8). */
export function orderView(o: Order & { furniture_params: WardrobeParams[] }, role: 'client' | 'staff') {
  const { furniture_params, internal, ...rest } = structuredClone(o);
  const furniture = furniture_params.map(buildFurniture);
  if (role === 'staff') return { ...rest, internal, furniture } as Order;
  return { ...rest, furniture, procurement: null } as Order;
}
