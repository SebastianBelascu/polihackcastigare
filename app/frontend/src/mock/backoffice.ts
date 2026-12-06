// Back office-ul SIMULAT: aceleași forme ca rutele /admin/* din backendul real
// (backend-dani/backend/app/services/backoffice.py), calculate din „baza de date” din browser.
// Documentele generate sunt text simplu aici; pe backendul real sunt PDF-uri.

import { ApiError } from '../api/backend';
import type {
  AdminOverview,
  ArchiveEntry,
  ArchiveFile,
  ArchiveFolder,
  NamedBlob,
  OfferRow,
  Order,
  OrderStage,
  PeriodStats,
  PurchaseOrder,
  Quote,
  StockOverview,
  StockRow,
} from '../contract/snapshot';
import { db, emptyProject, now, save, uid } from './db';
import { assess } from './agents/pricingAgent';
import { renderDocument } from './agents/execution';
import { commit, createQuote, orderFromQuote, recomputeEstimate } from './domain';
import { MATERIALS, SUPPLIER, materialRow } from './engine/catalog';
import { newWardrobe } from './engine/wardrobe';
import { originOnWall, rectOutline, rotationForWall, walls } from '../lib/room';

type MockOrder = (typeof db.orders)[string];
const DAY = 864e5;
const lei = (minor: number) => `${(minor / 100).toLocaleString('ro-RO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} lei`;
const roDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('ro-RO') : '—');

export function stageOf(o: MockOrder | Order): OrderStage {
  if (o.status === 'rejected' || o.company_review?.decision === 'rejected') return 'rejected';
  if (o.production_authorized || o.status === 'in_production' || o.status === 'delivered') return 'production';
  return o.company_review?.decision === 'accepted' ? 'in_work' : 'to_confirm';
}

const orderNumber = (o: MockOrder) => o.id;
const offerNumber = (q: Quote) => `OF-${(q.created_at ?? now()).slice(0, 4)}-${q.id.replace(/^quote_/, '').toUpperCase()}`;

/** O intrare pe ofertă: variantele altei oferte nu se numără separat. */
function heads(): Quote[] {
  const variantIds = new Set<string>();
  for (const q of Object.values(db.quotes)) for (const v of q.variants ?? []) if (v.quote_id !== q.id) variantIds.add(v.quote_id);
  return Object.values(db.quotes).filter((q) => !variantIds.has(q.id));
}

const createdAt = (q: Quote) => q.created_at ?? db.projects[q.project_id]?.created_at ?? now();
const groupIds = (q: Quote) => [q.id, ...(q.variants ?? []).map((v) => v.quote_id)];
const orderOfGroup = (q: Quote) => Object.values(db.orders).find((o) => groupIds(q).includes(o.quote_id)) ?? null;

// ---------------------------------------------------------------------------- privire de ansamblu

export function overview(days: number): AdminOverview {
  const t = Date.now();
  const hs = heads();
  const orders = Object.values(db.orders);
  const win = (n: number): PeriodStats => {
    const since = t - n * DAY;
    const offered = hs.filter((q) => Date.parse(createdAt(q)) >= since);
    const ordered = orders.filter((o) => Date.parse(o.created_at) >= since && stageOf(o) !== 'rejected');
    return {
      days: n,
      offers: offered.length,
      orders: ordered.length,
      confirmed: ordered.filter((o) => o.company_review?.decision === 'accepted').length,
      offered_minor: offered.reduce((s, q) => s + q.total_minor, 0),
      ordered_minor: ordered.reduce((s, o) => s + o.total_minor, 0),
      conversion_pct: offered.length ? Math.round((100 * ordered.length) / offered.length) : null,
    };
  };
  const d = Math.max(7, Math.min(days, 365));
  const bucket = d <= 31 ? 'day' : d <= 120 ? 'week' : 'month';
  const keyOf = (iso: string) => {
    const x = new Date(iso);
    x.setHours(0, 0, 0, 0);
    if (bucket === 'week') x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    if (bucket === 'month') x.setDate(1);
    return x.toISOString().slice(0, 10);
  };
  const points = new Map<string, { start: string; offers: number; orders: number; offered_minor: number }>();
  const start = new Date(t - (d - 1) * DAY);
  start.setHours(0, 0, 0, 0);
  for (let x = start.getTime(); x <= t; x += DAY) {
    const k = keyOf(new Date(x).toISOString());
    if (!points.has(k)) points.set(k, { start: k, offers: 0, orders: 0, offered_minor: 0 });
  }
  for (const q of hs) {
    if (Date.parse(createdAt(q)) < start.getTime()) continue;
    const p = points.get(keyOf(createdAt(q)));
    if (p) {
      p.offers++;
      p.offered_minor += q.total_minor;
    }
  }
  for (const o of orders) {
    if (Date.parse(o.created_at) < start.getTime() || stageOf(o) === 'rejected') continue;
    const p = points.get(keyOf(o.created_at));
    if (p) p.orders++;
  }
  const furniture = new Map<string, number>();
  for (const q of hs) if (Date.parse(createdAt(q)) >= t - d * DAY) for (const f of db.projects[q.project_id]?.versions.find((v) => v.id === q.version_id)?.furniture ?? []) furniture.set(f.label.split(' ')[0], (furniture.get(f.label.split(' ')[0]) ?? 0) + 1);
  const stages: AdminOverview['stages'] = {};
  for (const o of orders) stages[stageOf(o)] = (stages[stageOf(o)] ?? 0) + 1;
  return {
    generated_at: now(),
    periods: { week: win(7), month: win(30), quarter: win(90), year: win(365), all: win(365 * 50) },
    series: { days: d, bucket, points: [...points.values()] },
    stages,
    awaiting_client: hs.filter((q) => q.status === 'final' && Date.parse(q.valid_until) > t).length,
    to_confirm: orders.filter((o) => stageOf(o) === 'to_confirm').length,
    stock_alerts: stock().materials.filter((m) => m.status !== 'ok').length,
    furniture: [...furniture].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, count]) => ({ name, count })),
  };
}

// ---------------------------------------------------------------------------- stoc și aprovizionare

export function stock(): StockOverview {
  const needs = new Map<string, StockRow['orders']>();
  for (const o of Object.values(db.orders)) {
    const st = stageOf(o);
    if (st === 'production' || st === 'rejected') continue;
    for (const m of o.materials)
      (needs.get(m.material_id) ?? needs.set(m.material_id, []).get(m.material_id)!).push({
        order_id: o.id,
        number: orderNumber(o),
        project_id: o.project_id,
        project_name: db.projects[o.project_id]?.title ?? o.title,
        client: o.client.company_name || o.client.name,
        stage: st,
        accepted_at: o.created_at,
        sheets: m.sheets_needed,
      });
  }
  const pos = Object.values(db.purchase_orders).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const sum = (status: PurchaseOrder['status'], mid: string) => pos.filter((p) => p.status === status).reduce((s, p) => s + p.lines.filter((l) => l.material_id === mid).reduce((x, l) => x + l.sheets, 0), 0);
  const materials: StockRow[] = MATERIALS.filter((m) => m.sheet_w > 0).map((m) => {
    const list = needs.get(m.id) ?? [];
    const reserved = list.reduce((s, x) => s + x.sheets, 0);
    const onHand = db.inventory[m.id] ?? 0;
    const onOrder = sum('sent', m.id);
    const min = db.min_stock?.[m.id] ?? 0;
    const toOrder = Math.max(0, reserved + min - onHand - onOrder);
    return {
      material_id: m.id,
      name: m.name,
      type: m.kind,
      thickness_mm: m.thickness_mm,
      sheet_mm: [m.sheet_w, m.sheet_h],
      on_hand: onHand,
      reserved,
      free: onHand - reserved,
      on_order: onOrder,
      in_draft: sum('draft', m.id),
      min_stock: min,
      to_order: toOrder,
      status: onHand + onOrder < reserved ? 'short' : toOrder > 0 ? 'low' : 'ok',
      locations: ['Depozit'],
      updated_at: null,
      supplier: { id: 'supplier_demo', name: SUPPLIER, article_code: m.id.toUpperCase(), price_minor: m.sheet_price_minor, stock: 100 },
      orders: list.sort((a, b) => a.accepted_at.localeCompare(b.accepted_at)),
    };
  });
  return { materials, purchase_orders: structuredClone(pos.slice(0, 100)) };
}

export function setStock(mid: string, b: { quantity?: number; min_stock?: number }): StockOverview {
  if (b.quantity != null) db.inventory[mid] = Math.max(0, b.quantity);
  if (b.min_stock != null) (db.min_stock ??= {})[mid] = Math.max(0, b.min_stock);
  save();
  return stock();
}

export function proposePurchaseOrders(lines?: { material_id: string; sheets: number }[]): PurchaseOrder[] {
  const want = (lines ?? stock().materials.filter((m) => m.to_order > 0).map((m) => ({ material_id: m.material_id, sheets: m.to_order }))).filter((l) => l.sheets > 0);
  if (!want.length) throw new ApiError(422, { code: 'NOTHING_TO_ORDER', message: 'Nu e nimic de comandat: stocul acoperă toate comenzile deschise.' });
  let po = Object.values(db.purchase_orders).find((p) => p.status === 'draft');
  if (!po) {
    const id = uid('po');
    po = { id, number: `CA-${new Date().getFullYear()}-${id.slice(3).toUpperCase()}`, status: 'draft', supplier_id: 'supplier_demo', supplier: SUPPLIER, lines: [], total_minor: 0, currency: 'RON', note: '', created_at: now(), sent_at: null, received_at: null };
    db.purchase_orders[id] = po;
  }
  po.lines = want.map((l) => {
    const m = materialRow(l.material_id);
    const sheets = Math.ceil(l.sheets);
    return { material_id: m.id, name: m.name, article_code: m.id.toUpperCase(), thickness_mm: m.thickness_mm, sheet_mm: [m.sheet_w, m.sheet_h], sheets, unit_price_minor: m.sheet_price_minor, total_minor: m.sheet_price_minor * sheets };
  });
  po.total_minor = po.lines.reduce((s, l) => s + l.total_minor, 0);
  save();
  return [structuredClone(po)];
}

export function purchaseOrderAction(id: string, action: 'send' | 'receive' | 'cancel', note?: string): PurchaseOrder {
  const po = db.purchase_orders[id];
  if (!po) throw new ApiError(404, { code: 'NOT_FOUND', message: 'Comanda la furnizor nu există.' });
  const [from, to] = ({ send: [['draft'], 'sent'], receive: [['sent'], 'received'], cancel: [['draft', 'sent'], 'cancelled'] } as const)[action];
  if (po.status === to) return structuredClone(po);
  if (!(from as readonly string[]).includes(po.status)) throw new ApiError(409, { code: 'BAD_STATE', message: 'Comanda la furnizor nu poate trece în starea asta.' });
  po.status = to;
  if (note) po.note = note;
  if (to === 'sent') po.sent_at = now();
  if (to === 'received') {
    po.received_at = now();
    for (const l of po.lines) db.inventory[l.material_id] = (db.inventory[l.material_id] ?? 0) + l.sheets;
  }
  save();
  return structuredClone(po);
}

export function purchaseOrderText(id: string): NamedBlob {
  const po = db.purchase_orders[id];
  if (!po) throw new ApiError(404, { code: 'NOT_FOUND', message: 'Comanda la furnizor nu există.' });
  const text = [
    `COMANDĂ DE APROVIZIONARE ${po.number} (demo)`,
    `Furnizor: ${po.supplier} · Data: ${roDate(po.created_at)}`,
    '',
    ...po.lines.map((l, i) => `${i + 1}. ${l.article_code}  ${l.name}  ${l.sheet_mm.join(' × ')} mm  ${l.sheets} buc × ${lei(l.unit_price_minor)} = ${lei(l.total_minor)}`),
    '',
    `Total fără TVA: ${lei(po.total_minor)}`,
    po.note ? `Observații: ${po.note}` : '',
  ].join('\n');
  return { name: `Comanda aprovizionare ${po.number}.txt`, blob: new Blob(['﻿' + text], { type: 'text/plain' }) };
}

// ---------------------------------------------------------------------------- oferte și confirmări

export function offers(): OfferRow[] {
  const t = Date.now();
  return heads()
    .sort((a, b) => createdAt(b).localeCompare(createdAt(a)))
    .map((q) => {
      const o = orderOfGroup(q);
      const p = db.projects[q.project_id];
      const group = q.variants?.length ? q.variants : [{ quote_id: q.id, label: 'Ofertă', total_minor: q.total_minor, status: q.status }];
      const totals = group.map((v) => v.total_minor);
      const chosen = o ? group.find((v) => v.quote_id === o.quote_id) : undefined;
      const stage: OfferRow['stage'] = o ? 'accepted' : q.status === 'superseded' ? 'superseded' : q.status === 'expired' || Date.parse(q.valid_until) <= t ? 'expired' : 'awaiting_client';
      return {
        id: q.id,
        number: offerNumber(q),
        project_id: q.project_id,
        project_name: p?.title ?? 'Proiect',
        stage,
        client: o ? o.client.company_name || o.client.name : 'Client (cont demo)',
        client_email: null,
        created_at: createdAt(q),
        valid_until: q.valid_until,
        currency: 'RON',
        total_minor: chosen?.total_minor ?? q.total_minor,
        min_minor: Math.min(...totals),
        max_minor: Math.max(...totals),
        variants: group.map((v) => ({ quote_id: v.quote_id, label: v.label, total_minor: v.total_minor, status: v.status, pdf_asset_id: null })),
        pdf_asset_id: null,
        furniture: q.furniture_summary.map((s) => s.split(':')[0]),
        order: o ? { id: o.id, stage: stageOf(o), accepted_at: o.created_at, company_review: o.company_review ?? null, total_minor: o.total_minor, chosen: chosen && 'label' in chosen ? chosen.label : null } : null,
      };
    });
}

export function reviewOrder(oid: string, b: { decision: 'accepted' | 'rejected'; note: string; delivery_date?: string | null }) {
  const o = db.orders[oid];
  if (!o) throw new ApiError(404, { code: 'NOT_FOUND', message: 'Comanda nu există.' });
  if (o.company_review?.decision === b.decision) return;
  if (o.company_review || o.production_authorized) throw new ApiError(409, { code: 'ALREADY_DECIDED', message: 'Comanda are deja o decizie a firmei.' });
  if (b.decision === 'rejected' && b.note.trim().length < 5) throw new ApiError(422, { code: 'REASON_REQUIRED', message: 'Scrie clientului motivul refuzului (minimum 5 caractere).' });
  o.company_review = { decision: b.decision, note: b.note.trim(), delivery_date: b.delivery_date || null, by_email: 'atelier@demo', at: now() };
  if (b.decision === 'rejected') o.status = 'rejected';
  save();
}

// ---------------------------------------------------------------------------- arhivă

const GENERATED: Record<string, [string, string, boolean]> = {
  'fisa-proiect': ['Fișa proiectului', 'Rezumatul dosarului: client, versiuni, oferte, comandă', false],
  'fisa-montaj': ['Fișă de montaj', 'Pentru echipa de montaj: produse, accesorii, pași, verificări', false],
  'pv-predare': ['Proces-verbal de predare-primire', 'Se semnează la livrare; de aici curge garanția', false],
  garantie: ['Certificat de garanție și instrucțiuni', 'Pentru client: garanție, condiții, întreținere', false],
  'bon-consum': ['Bon de consum materiale', 'Intern: plăci, cant și accesorii scoase din gestiune', true],
};
const DOC_TITLE: Record<string, string> = { bom: 'Lista de materiale', cut_list: 'Lista de debitare', nesting: 'Plan de debitare', dxf: 'Plan de debitare DXF', report: 'Raport tehnic de producție', assembly: 'Plan de asamblare' };

const orderOf = (pid: string) => Object.values(db.orders).filter((o) => o.project_id === pid).sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;
const orderRef = (o: MockOrder | null) => (o ? { id: o.id, number: orderNumber(o), stage: stageOf(o), total_minor: o.total_minor, accepted_at: o.created_at, company_review: o.company_review ?? null } : null);

export function archive(): ArchiveEntry[] {
  const hs = heads();
  return Object.values(db.projects)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .map((p) => {
      const o = orderOf(p.id);
      return {
        project_id: p.id,
        name: p.title,
        status: p.order_id ? 'ordered' : 'design_review',
        created_at: p.created_at,
        updated_at: p.updated_at,
        client: o ? o.client.company_name || o.client.name : 'Client (cont demo)',
        client_email: null,
        city: o?.client.city ?? null,
        offers: hs.filter((q) => q.project_id === p.id).length,
        files: 1 + hs.filter((q) => q.project_id === p.id).length + (o ? 4 + o.documentation.documents.length : 0),
        order: orderRef(o),
      };
    });
}

export function folder(pid: string): ArchiveFolder {
  const p = db.projects[pid];
  if (!p) throw new ApiError(404, { code: 'NOT_FOUND', message: 'Proiectul nu există.' });
  const o = orderOf(pid);
  const gen = (kind: string): ArchiveFile => ({ id: kind, name: `${GENERATED[kind][0]}.txt`, source: 'generated', kind, mime: 'text/plain', size: null, created_at: null, internal: GENERATED[kind][2], note: GENERATED[kind][1] });
  const quotes = heads().filter((q) => q.project_id === pid);
  return {
    project_id: p.id,
    name: p.title,
    status: p.order_id ? 'ordered' : 'design_review',
    created_at: p.created_at,
    updated_at: p.updated_at,
    client: o ? o.client.company_name || o.client.name : 'Client (cont demo)',
    client_email: null,
    client_details: o?.client ?? null,
    versions: p.versions.length,
    order: orderRef(o),
    sections: [
      { key: 'proiect', title: 'Dosar', files: [gen('fisa-proiect')] },
      {
        key: 'oferte',
        title: 'Oferte',
        files: quotes.map((q) => ({ id: `oferta:${q.id}`, name: `Oferta ${offerNumber(q)}.txt`, source: 'generated' as const, kind: `oferta:${q.id}`, mime: 'text/plain', size: null, created_at: createdAt(q), internal: false, note: q.status === 'accepted' || orderOfGroup(q) ? 'acceptată' : q.status === 'superseded' ? 'neleasă' : 'trimisă' })),
      },
      ...(o
        ? [
            {
              key: 'productie',
              title: 'Producție (intern)',
              files: [
                ...o.documentation.documents.map((d) => ({ id: d.id, name: `${DOC_TITLE[d.type] ?? d.name}${d.name.match(/\.\w+$/)?.[0] ?? '.txt'}`, source: 'asset' as const, asset_id: d.url, kind: d.type, mime: d.mime, size: null, created_at: o.created_at, internal: true, note: d.status === 'preliminary' ? 'preliminar' : null })),
                gen('bon-consum'),
              ],
            },
            { key: 'montaj', title: 'Montaj, predare și garanție', files: [gen('fisa-montaj'), gen('pv-predare'), gen('garantie')] },
          ]
        : []),
    ],
  };
}

function generatedText(pid: string, kind: string): string {
  const p = db.projects[pid];
  const o = orderOf(pid);
  const items = (o?.furniture_params ?? p.furniture).map((f, i) => `${i + 1}. ${f.label}: ${f.width / 10} × ${f.height / 10} × ${f.depth / 10} cm, ${materialRow(f.carcass_material).name}`);
  const client = o ? [o.client.company_name, o.client.name, [o.client.street, o.client.city].filter(Boolean).join(', '), o.client.phone].filter(Boolean).join('\n') : '—';
  if (kind.startsWith('oferta:')) {
    const q = db.quotes[kind.slice(7)];
    return [`OFERTĂ DE PREȚ ${offerNumber(q)} (demo)`, `Data: ${roDate(createdAt(q))} · valabilă până la ${roDate(q.valid_until)}`, '', ...q.furniture_summary, '', ...q.lines.map((l) => `${l.label}: ${lei(l.amount_minor)}`), `Total: ${lei(q.total_minor)}`].join('\n');
  }
  const head = `${GENERATED[kind][0].toUpperCase()} (demo) · ${p.title}${o ? ` · comanda ${o.id}` : ''}`;
  switch (kind) {
    case 'fisa-proiect':
      return [head, '', `Creat: ${roDate(p.created_at)} · versiuni: ${p.versions.length}`, '', 'Client:', client, '', 'Mobilier:', ...items, '', `Oferte: ${heads().filter((q) => q.project_id === pid).length}`, o ? `Comandă: ${o.id}, ${lei(o.total_minor)}, ${stageOf(o)}` : 'Fără comandă'].join('\n');
    case 'fisa-montaj':
      return [head, '', 'Client și adresa de montaj:', client, '', `Termen promis: ${o?.company_review?.delivery_date ?? '—'}`, '', 'Produse:', ...items, '', 'Înainte de montaj: acces, perete verificat, pardoseală la nivel.', 'Pași: carcasă → spate la echer → ancorare de perete → polițe/sertare → uși, rosturi 2–3 mm → mânere.', '', 'Montator: ____________   Client: ____________'].join('\n');
    case 'pv-predare':
      return [head, '', 'Predător: atelierul · Primitor:', client, '', 'Produse predate (conform: da/nu):', ...items, '', `Valoare comandă: ${o ? lei(o.total_minor) : '—'}`, 'Beneficiarul a recepționat cantitativ și calitativ produsele. Garanția de 2 ani curge de azi.', '', 'Am predat: ____________   Am primit: ____________'].join('\n');
    case 'garantie':
      return [head, '', 'Cumpărător:', client, '', 'Produse (garanție 24 luni, OUG 140/2021):', ...items, '', 'Întreținere: lavetă umedă bine stoarsă; fără apă pe cant; umiditate 40–65%; polițe încărcate uniform; corpurile înalte rămân ancorate.'].join('\n');
    case 'bon-consum':
      return [head, '', ...(o?.materials ?? []).map((m, i) => `${i + 1}. Placă ${materialRow(m.material_id).name}: ${m.sheets_needed} buc × ${lei(materialRow(m.material_id).sheet_price_minor)}`), '', 'Gestionar: ____________   Șef producție: ____________'].join('\n');
  }
  throw new ApiError(404, { code: 'NOT_FOUND', message: 'Document necunoscut.' });
}

export function archiveFile(pid: string, f: ArchiveFile): NamedBlob {
  if (f.source === 'asset') {
    const m = (f.asset_id ?? '').match(/^mock:\/\/([^/]+)\/(\w+)$/);
    const o = m && db.orders[m[1]];
    if (!o) throw new ApiError(404, { code: 'NOT_FOUND', message: 'Fișierul nu există.' });
    const text = renderDocument(o, o.furniture_params, m[2] as never) ?? '';
    return { name: f.name, blob: new Blob([text.startsWith('0\nSECTION') ? text : '﻿' + text], { type: f.mime }) };
  }
  return { name: f.name, blob: new Blob(['﻿' + generatedText(pid, f.kind)], { type: 'text/plain' }) };
}

export async function folderZip(pid: string): Promise<NamedBlob> {
  const tree = folder(pid);
  const files: { name: string; data: Uint8Array }[] = [];
  for (const [i, s] of tree.sections.entries())
    for (const f of s.files) files.push({ name: `${String(i + 1).padStart(2, '0')} ${s.title}/${f.name}`, data: new Uint8Array(await archiveFile(pid, f).blob.arrayBuffer()) });
  return { name: `Dosar ${tree.name}.zip`, blob: zip(files) };
}

// ---------------------------------------------------------------------------- ZIP fără compresie

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (d: Uint8Array) => {
  let c = 0xffffffff;
  for (const b of d) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function zip(files: { name: string; data: Uint8Array }[]): Blob {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const head = new DataView(new ArrayBuffer(30));
    [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, 0, 2], [12, 0x21, 2], [14, crc, 4], [18, f.data.length, 4], [22, f.data.length, 4], [26, name.length, 2], [28, 0, 2]].forEach(([o, v, n]) => (n === 4 ? head.setUint32(o, v, true) : head.setUint16(o, v, true)));
    const cd = new DataView(new ArrayBuffer(46));
    [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, 0, 2], [14, 0x21, 2], [16, crc, 4], [20, f.data.length, 4], [24, f.data.length, 4], [28, name.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, offset, 4]].forEach(([o, v, n]) => (n === 4 ? cd.setUint32(o, v, true) : cd.setUint16(o, v, true)));
    parts.push(new Uint8Array(head.buffer), name, f.data);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const size = central.reduce((s, c) => s + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  [[0, 0x06054b50, 4], [8, files.length, 2], [10, files.length, 2], [12, size, 4], [16, offset, 4]].forEach(([o, v, n]) => (n === 4 ? end.setUint32(o, v, true) : end.setUint16(o, v, true)));
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)] as BlobPart[], { type: 'application/zip' });
}

// ---------------------------------------------------------------------------- istoric demo

const CLIENTS = [
  { name: 'Andreea Pop', city: 'Cluj-Napoca', phone: '0744 112 233', street: 'Str. Observatorului 12' },
  { name: 'Radu Mureșan', city: 'Florești', phone: '0751 220 418', street: 'Str. Eroilor 40' },
  { name: 'Ioana Dragomir', city: 'Cluj-Napoca', phone: '0722 908 117', street: 'Calea Turzii 88' },
  { name: 'Mobila Nord SRL', city: 'Baia Mare', phone: '0262 210 300', street: 'Bd. București 5', type: 'company' as const, company_name: 'Mobila Nord SRL', cui: 'RO12345674' },
  { name: 'Vlad Tănase', city: 'Turda', phone: '0733 551 090', street: 'Str. Republicii 3' },
  { name: 'Elena Crișan', city: 'Apahida', phone: '0745 300 765', street: 'Str. Libertății 21' },
];
const KINDS = [
  { label: 'Dulap dormitor', w: 1800, h: 2400, d: 600 },
  { label: 'Bibliotecă living', w: 1200, h: 2200, d: 400 },
  { label: 'Dulap hol', w: 1000, h: 2300, d: 450 },
  { label: 'Dressing', w: 2400, h: 2500, d: 600 },
  { label: 'Dulap copii', w: 1400, h: 2000, d: 550 },
];
const BOARDS = ['pal_alb', 'pal_stejar', 'pal_nuc', 'pal_alb', 'mdf_salvie'];

/** Proiecte, oferte și comenzi din ultimele luni, ca privirea de ansamblu și arhiva să nu fie goale în demo. */
export function seedHistory() {
  if (Object.keys(db.projects).length > 3) return;
  // [zile în urmă, comandă: 0 nu, 1 de confirmat, 2 confirmată, 3 în producție, 4 refuzată]
  const plan: [number, number][] = [[118, 3], [104, 0], [96, 3], [83, 0], [77, 2], [69, 0], [61, 3], [55, 0], [47, 4], [40, 0], [33, 2], [26, 0], [19, 0], [12, 2], [8, 0], [5, 1], [3, 0], [1, 1]];
  plan.forEach(([ago, state], i) => {
    const when = new Date(Date.now() - ago * DAY - (i % 5) * 3.6e6).toISOString();
    const k = KINDS[i % KINDS.length];
    const id = uid('project');
    const p = emptyProject(id, k.label);
    p.title = `${k.label} · ${CLIENTS[i % CLIENTS.length].name.split(' ')[0]}`;
    p.created_at = p.updated_at = when;
    db.projects[id] = p;
    p.room.geometry = { outline_mm: rectOutline(4200, 3600), height_mm: 2700, openings: [] };
    p.room.measurements_status = 'confirmed';
    const wall = walls(p.room.geometry.outline_mm)[0];
    const w = newWardrobe({ id: 'wardrobe_1', label: k.label, width: k.w, height: k.h, depth: k.d, position: originOnWall(wall, 300, k.w), rotY: rotationForWall(wall), material: BOARDS[i % BOARDS.length] });
    p.furniture_seq = 1;
    commit(p, [w], `${k.label} adăugat`, 'design_agent');
    p.assessment = assess(p.furniture, p.room.geometry, true);
    recomputeEstimate(p);
    const q = createQuote(p);
    for (const qid of [q.id, ...(q.variants ?? []).map((v) => v.quote_id)]) {
      const x = db.quotes[qid];
      x.created_at = when;
      x.valid_until = new Date(Date.parse(when) + 14 * DAY).toISOString();
      if (x.status === 'final' && ago > 14) x.status = 'expired';
    }
    if (!state) return;
    const pick = q.variants?.[1]?.quote_id ?? q.id;
    const chosen = db.quotes[pick];
    chosen.status = 'final';
    const o = orderFromQuote(p, chosen, CLIENTS[i % CLIENTS.length]);
    const accepted = new Date(Date.parse(when) + 2 * DAY).toISOString();
    o.created_at = accepted;
    if (state >= 2 && state !== 4) o.company_review = { decision: 'accepted', note: '', delivery_date: new Date(Date.parse(accepted) + 30 * DAY).toISOString().slice(0, 10), by_email: 'atelier@demo', at: accepted };
    if (state === 4) {
      o.company_review = { decision: 'rejected', note: 'Nu putem livra MDF vopsit în termenul cerut.', delivery_date: null, by_email: 'atelier@demo', at: accepted };
      o.status = 'rejected';
    }
    if (state === 3) {
      o.payment = { status: 'confirmed', demo: true };
      o.status = 'in_production';
      o.production_authorized = true;
    }
  });
  save();
}
