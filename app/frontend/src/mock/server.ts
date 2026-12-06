// Backendul SIMULAT: implementează exact interfața REST și streamul AG-UI.
// Se înlocuiește cu backendul real setând VITE_API_URL (vezi src/config.ts).

import type { AgentClient, Backend } from '../api/backend';
import { ApiError } from '../api/backend';
import { session } from '../api/session';
import { config } from '../config';
import type { AgUiEvent } from '../contract/agui';
import type { Material } from '../contract/snapshot';
import { db, emptyProject, now, resetDb, save, uid, type ProjectRow } from './db';
import { aiUsage, available, commit, createQuote, headOf, orderFromQuote, orderView, publicSnapshot, recomputeEstimate, validateList, versionsOf } from './domain';
import { confirmRoomGeometry, startReconstruction } from './roomService';
import { runWorkflow } from './workflow';
import { MATERIALS, RATES } from './engine/catalog';
import { buildFurniture, move, newWardrobe, resize, setMaterial } from './engine/wardrobe';
import { prepare, renderDocument } from './agents/execution';
import { assess } from './agents/pricingAgent';
import { originOnWall, rectOutline, rotationForWall, walls } from '../lib/room';
import * as office from './backoffice';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms * config.mockSpeed));
const latency = () => sleep(120 + Math.random() * 120);

const listeners = new Set<(projectId: string) => void>();
/** Mock-ul anunță schimbările făcute în fundal (job de reconstrucție, livrare furnizor). */
export function onMockChange(fn: (projectId: string) => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const changed = (id: string) => listeners.forEach((l) => l(id));

function project(id: string): ProjectRow {
  const p = db.projects[id];
  if (!p) throw new ApiError(404, { code: 'NOT_FOUND', message: 'Proiectul nu există.' });
  return p;
}

function checkVersion(p: ProjectRow, expected: string | null | undefined) {
  if ((expected ?? null) !== p.current_version_id)
    throw new ApiError(409, { code: 'VERSION_CONFLICT', message: 'Proiectul s-a schimbat între timp. Am încărcat versiunea curentă.', current_version_id: p.current_version_id ?? undefined });
}

function staffOnly() {
  if (session.role !== 'staff') throw new ApiError(403, { code: 'FORBIDDEN', message: 'Doar personalul atelierului are acces.' });
}

function order(id: string) {
  const o = db.orders[id];
  if (!o) throw new ApiError(404, { code: 'NOT_FOUND', message: 'Comanda nu există.' });
  if (session.role !== 'staff' && !db.projects[o.project_id]) throw new ApiError(403, { code: 'FORBIDDEN', message: 'Nu ai acces la comandă.' });
  return o;
}

const view = (o: (typeof db.orders)[string]) => orderView(o, session.role === 'staff' ? 'staff' : 'client');

function refreshNeeds(o: (typeof db.orders)[string]) {
  const av = available();
  o.materials = o.materials.map((m) => ({ ...m, sheets_in_stock: av[m.material_id] ?? 0, missing: Math.max(0, m.sheets_needed - (av[m.material_id] ?? 0)) }));
  if (o.materials.every((m) => m.missing === 0)) o.documentation.blockers = o.documentation.blockers.filter((b) => b.code !== 'MATERIAL_SHORTAGE');
}

export const mockBackend: Backend = {
  async listProjects() {
    await latency();
    return Object.values(db.projects)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map((p) => {
        const heads = Object.values(db.quotes).filter((q) => q.project_id === p.id && headOf(q.id)?.id === q.id);
        const latest = heads.sort((a, b) => b.valid_until.localeCompare(a.valid_until))[0];
        const o = p.order_id ? db.orders[p.order_id] : null;
        const g = p.room.geometry;
        const xs = g?.outline_mm.map((v) => v[0]) ?? [];
        const zs = g?.outline_mm.map((v) => v[1]) ?? [];
        return {
          project_id: p.id,
          title: p.title,
          status: publicSnapshot(p).status,
          updated_at: p.updated_at,
          created_at: p.created_at,
          summary: {
            version_number: p.versions.find((v) => v.id === p.current_version_id)?.number ?? null,
            furniture: p.furniture.map((f) => f.label),
            room: g ? { width_mm: Math.max(...xs) - Math.min(...xs), depth_mm: Math.max(...zs) - Math.min(...zs), height_mm: g.height_mm, confirmed: p.room.measurements_status === 'confirmed' } : null,
            offers: heads.length,
            latest_quote: latest ? { id: latest.id, status: latest.status, total_minor: latest.total_minor, currency: latest.currency, created_at: latest.valid_until, variants: Math.max(1, latest.variants?.length ?? 0) } : null,
            order: o ? { id: o.id, status: o.status, total_minor: o.total_minor, currency: 'RON' as const, accepted_at: o.created_at } : null,
          },
        };
      });
  },
  async listQuotes(id) {
    await latency();
    const p = project(id);
    return Object.values(db.quotes)
      .filter((q) => q.project_id === id && headOf(q.id)?.id === q.id)
      .sort((a, b) => b.valid_until.localeCompare(a.valid_until))
      .map((q) => {
        const v = p.versions.find((x) => x.id === q.version_id);
        return { quote: q, created_at: new Date(Date.parse(q.valid_until) - RATES.quote_valid_days * 864e5).toISOString(), version_number: v?.number ?? null, room: p.room.geometry ?? null, furniture: (v?.furniture ?? []).map(buildFurniture) };
      });
  },
  async createProject(b) {
    await latency();
    const id = uid('project');
    db.projects[id] = emptyProject(id, b.description ?? '');
    save();
    return publicSnapshot(db.projects[id]);
  },
  async getProject(id) {
    await latency();
    return publicSnapshot(project(id));
  },
  async uploadAssets(id, files) {
    await sleep(400);
    const p = project(id);
    const assets = p.room.assets ?? [];
    for (const f of files) {
      if (!f.type.startsWith('image/')) throw new ApiError(415, { code: 'UNSUPPORTED_FILE', message: `${f.name} nu e o imagine.` });
      if (f.size > 15e6) throw new ApiError(413, { code: 'FILE_TOO_LARGE', message: `${f.name} are peste 15 MB.` });
      assets.push({ id: uid('asset'), kind: 'photo', name: f.name, url: URL.createObjectURL(f), status: 'uploaded' });
    }
    p.room.assets = assets;
    save();
    startReconstruction(p, () => changed(p.id));
    return publicSnapshot(p);
  },
  async removeAsset(id, assetId) {
    await latency();
    const p = project(id);
    p.room.assets = (p.room.assets ?? []).filter((a) => a.id !== assetId);
    save();
    return publicSnapshot(p);
  },
  async roomFromPlan(f) {
    // fără model în browser: un răspuns fix, ca demo-ul să meargă și offline
    await sleep(1800);
    if (!f.type.startsWith('image/')) throw new ApiError(415, { code: 'UNSUPPORTED_FILE', message: 'Trimite o imagine (JPG sau PNG) cu planul.' });
    return {
      outline_mm: [[0, 0], [4200, 0], [4200, 2100], [2600, 2100], [2600, 3400], [0, 3400]],
      height_mm: 2600,
      openings: [
        { id: 'window_plan_0', type: 'window', wall_index: 0, offset_mm: 1400, width_mm: 1200, height_mm: 1400, sill_mm: 900 },
        { id: 'door_plan_1', type: 'door', wall_index: 4, offset_mm: 300, width_mm: 900, height_mm: 2100 },
      ],
      notes: 'Bucătărie în L, 4,20 × 3,40 m, cu o fereastră pe peretele de sus și ușa pe peretele de jos (răspuns simulat).',
    };
  },
  async confirmRoom(id, b) {
    await latency();
    const p = project(id);
    checkVersion(p, b.expected_version_id);
    confirmRoomGeometry(p, b.geometry);
    return publicSnapshot(p);
  },
  async patchComponent(id, cid, b) {
    await latency();
    const p = project(id);
    checkVersion(p, b.expected_version_id);
    const f = p.furniture.find((x) => cid === x.id || cid.startsWith(`${x.id}.`));
    if (!f) throw new ApiError(404, { code: 'UNKNOWN_COMPONENT', message: 'Piesa nu există în versiunea curentă.' });
    const c = b.changes;
    let next = f;
    const what: string[] = [];
    if (cid === f.id) {
      if (c.width_mm !== undefined || c.height_mm !== undefined || c.depth_mm !== undefined) {
        next = resize(next, { width: c.width_mm, height: c.height_mm, depth: c.depth_mm }).params;
        if (c.width_mm !== undefined) what.push(`lățime ${Math.round(c.width_mm / 10)} cm`);
        if (c.height_mm !== undefined) what.push(`înălțime ${Math.round(c.height_mm / 10)} cm`);
        if (c.depth_mm !== undefined) what.push(`adâncime ${Math.round(c.depth_mm / 10)} cm`);
      }
      if (c.position_mm || c.rotation_rad) {
        next = move(next, c.position_mm ?? next.position, c.rotation_rad ? c.rotation_rad[1] : undefined);
        what.push(c.rotation_rad ? 'rotit' : 'mutat');
      }
      if (c.material_id) {
        next = setMaterial(next, c.material_id);
        what.push(`material ${MATERIALS.find((m) => m.id === c.material_id)?.name ?? c.material_id}`);
      }
    } else {
      if (c.width_mm || c.height_mm || c.depth_mm || c.position_mm)
        throw new ApiError(422, { code: 'UNSUPPORTED_OPERATION', message: 'Dimensiunile și poziția se schimbă pe tot corpul, nu pe o singură piesă.' });
      if (c.material_id) {
        next = setMaterial(next, c.material_id, [cid.replace(/\.handle$/, '')]);
        what.push(`material ${MATERIALS.find((m) => m.id === c.material_id)?.name ?? c.material_id}`);
      }
    }
    if (c.material_id && !MATERIALS.some((m) => m.id === c.material_id && m.kind === 'board'))
      throw new ApiError(422, { code: 'INVALID_MATERIAL', message: 'Materialul nu e în catalog.' });
    const list = p.furniture.map((x) => (x.id === f.id ? next : x));
    const v = validateList(p, list);
    if (v.status === 'invalid') {
      const issues = v.issues.filter((i) => i.severity === 'error');
      throw new ApiError(422, { code: 'VALIDATION_FAILED', message: issues[0]?.message ?? 'Modificarea nu trece validarea.', issues });
    }
    commit(p, list, `${f.label}: ${what.join(', ') || 'modificat'}`, 'client');
    return publicSnapshot(p);
  },
  async removeFurniture(id, fid, b) {
    await latency();
    const p = project(id);
    checkVersion(p, b.expected_version_id);
    const f = p.furniture.find((x) => x.id === fid);
    if (!f) throw new ApiError(404, { code: 'UNKNOWN_COMPONENT', message: 'Corpul nu mai există în versiunea curentă.' });
    commit(p, p.furniture.filter((x) => x.id !== fid), `${f.label}: scos din proiect`, 'client');
    return publicSnapshot(p);
  },
  async listVersions(id) {
    await latency();
    return versionsOf(project(id));
  },
  async restoreVersion(id, b) {
    await latency();
    const p = project(id);
    checkVersion(p, b.expected_version_id);
    const t = p.versions.find((v) => v.id === b.target_version_id);
    if (!t) throw new ApiError(404, { code: 'NOT_FOUND', message: 'Versiunea nu există.' });
    commit(p, t.furniture, `Revenire la ${t.id}: ${t.description}`, 'client', t.id);
    return publicSnapshot(p);
  },
  async estimate(id, b) {
    const p = project(id);
    checkVersion(p, b.expected_version_id);
    await sleep(450);
    if (!p.assessment && p.furniture.length) p.assessment = assess(p.furniture, p.room.geometry ?? null, p.room.measurements_status === 'confirmed');
    recomputeEstimate(p);
    return publicSnapshot(p);
  },
  async createQuote(id, b) {
    await sleep(350);
    const p = project(id);
    checkVersion(p, b.expected_version_id);
    if (!p.furniture.length) throw new ApiError(422, { code: 'EMPTY_DESIGN', message: 'Nu există mobilier de ofertat.' });
    if (p.validation.status === 'invalid') throw new ApiError(422, { code: 'DESIGN_INVALID', message: 'Designul are probleme nerezolvate.', issues: p.validation.issues });
    if (p.room.measurements_status !== 'confirmed') throw new ApiError(422, { code: 'ROOM_UNCONFIRMED', message: 'Oferta finală cere cotele camerei confirmate.' });
    const existing = p.quote_id ? db.quotes[p.quote_id] : null;
    if (existing && existing.version_id === p.current_version_id && existing.status === 'final') return existing;
    if (p.estimate.status !== 'valid' || p.estimate.version_id !== p.current_version_id) recomputeEstimate(p);
    return createQuote(p);
  },
  async getQuote(qid) {
    await latency();
    const q = db.quotes[qid];
    if (!q) throw new ApiError(404, { code: 'NOT_FOUND', message: 'Oferta nu există.' });
    return q;
  },
  async acceptQuote(qid, b) {
    await sleep(400);
    const q = db.quotes[qid];
    if (!q) throw new ApiError(404, { code: 'NOT_FOUND', message: 'Oferta nu există.' });
    const p = project(q.project_id);
    if (p.order_id && db.orders[p.order_id]?.quote_id === qid) return view(db.orders[p.order_id]);
    if (q.status !== 'final') throw new ApiError(409, { code: 'QUOTE_NOT_ACCEPTABLE', message: 'Oferta nu mai e valabilă: designul s-a schimbat după emiterea ei.' });
    if (b.expected_version_id !== q.version_id || p.current_version_id !== q.version_id)
      throw new ApiError(409, { code: 'VERSION_CONFLICT', message: 'Oferta e pentru altă versiune decât cea curentă.' });
    if (new Date(q.valid_until) < new Date()) throw new ApiError(409, { code: 'QUOTE_EXPIRED', message: 'Oferta a expirat.' });
    if (!b.client.name.trim() || !b.client.phone.trim()) throw new ApiError(422, { code: 'MISSING_CLIENT', message: 'Completează numele și telefonul.' });
    return view(orderFromQuote(p, q, b.client));
  },
  async confirmPayment(oid) {
    await sleep(700);
    const o = order(oid);
    if (o.payment.status !== 'confirmed') {
      o.payment = { status: 'confirmed', demo: true };
      o.status = 'paid';
      save();
    }
    return view(o);
  },
  async getAiUsage(id) {
    await latency();
    return aiUsage(project(id));
  },
  async requestAiAccess(id, b) {
    await latency();
    const p = project(id);
    const rid = uid('req');
    db.access_requests[rid] = { id: rid, project_id: p.id, reason: b.reason, status: 'pending', created_at: now(), used_tokens: p.ai.used, limit_tokens: p.ai.limit };
    p.ai.request = { id: rid, status: 'pending', reason: b.reason };
    save();
    return aiUsage(p);
  },
  async getOrder(oid) {
    await latency();
    return view(order(oid));
  },
  async getOrderDocuments(oid) {
    await latency();
    return view(order(oid)).documentation.documents;
  },
  async download(doc) {
    const m = doc.url.match(/^mock:\/\/([^/]+)\/(\w+)$/);
    if (!m) throw new ApiError(404, { code: 'NOT_FOUND', message: 'Document necunoscut.' });
    const o = order(m[1]);
    const text = renderDocument(o, o.furniture_params, m[2] as never) ?? '';
    return new Blob([text.startsWith('0\nSECTION') ? text : '﻿' + text], { type: doc.mime });
  },
  async getMaterials(): Promise<Material[]> {
    await latency();
    return MATERIALS.map(({ id, name, kind, thickness_mm, color_hex, texture, available, note, demo }) => ({ id, name, kind, thickness_mm, color_hex, texture, available, note, demo }));
  },
  async listOrders() {
    await latency();
    staffOnly();
    return Object.values(db.orders)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map(view);
  },
  async getInventory() {
    await latency();
    staffOnly();
    return Object.entries(db.inventory).map(([material_id, sheets]) => ({ material_id, sheets, reserved: db.reserved[material_id] ?? 0 }));
  },
  async decideProcurement(oid, pid, b) {
    await sleep(300);
    staffOnly();
    const o = order(oid);
    if (!o.procurement || o.procurement.id !== pid) throw new ApiError(404, { code: 'NOT_FOUND', message: 'Comanda către furnizor nu există.' });
    if (o.procurement.status !== 'proposed') return view(o);
    if (b.decision === 'reject') {
      o.procurement.status = 'rejected';
      save();
      return view(o);
    }
    o.procurement.status = 'ordered';
    o.procurement.eta = new Date(Date.now() + 864e5).toISOString();
    save();
    const proc = o.procurement;
    setTimeout(() => {
      proc.status = 'received';
      for (const l of proc.lines) db.inventory[l.material_id] = (db.inventory[l.material_id] ?? 0) + l.sheets;
      refreshNeeds(o);
      save();
      changed(o.project_id);
    }, 5000 * Math.max(config.mockSpeed, 0.05));
    return view(o);
  },
  async technicalReview(oid, b) {
    await sleep(300);
    staffOnly();
    const o = order(oid);
    if (o.documentation.status !== 'preliminary' && o.documentation.status !== 'approved')
      throw new ApiError(409, { code: 'NOT_READY', message: 'Documentația nu e gata pentru verificare.' });
    if (b.decision === 'approve') {
      o.documentation.status = 'approved';
      o.documentation.documents = o.documentation.documents.map((d) => ({ ...d, status: 'generated' }));
      o.documentation.blockers = o.documentation.blockers.filter((x) => x.code !== 'HINGE_SPEC_PRELIMINARY');
      o.status = 'approved';
    } else {
      o.documentation.blockers.push({ code: 'CHANGES_REQUESTED', severity: 'blocking', message: b.note || 'Atelierul a cerut modificări.' });
    }
    save();
    return view(o);
  },
  async releaseProduction(oid) {
    await sleep(300);
    staffOnly();
    const o = order(oid);
    if (o.status === 'in_production') return view(o);
    refreshNeeds(o);
    if (o.status !== 'approved') throw new ApiError(409, { code: 'NOT_APPROVED', message: 'Documentația trebuie aprobată tehnic înainte de producție.' });
    if (o.payment.status !== 'confirmed') throw new ApiError(409, { code: 'NOT_PAID', message: 'Plata nu e confirmată.' });
    if (o.company_review?.decision !== 'accepted') throw new ApiError(409, { code: 'NOT_CONFIRMED', message: 'Firma nu a confirmat încă comanda. Confirm-o din „De confirmat”.' });
    const missing = o.materials.filter((m) => m.missing > 0);
    if (missing.length) throw new ApiError(409, { code: 'MATERIAL_SHORTAGE', message: 'Nu sunt toate plăcile în stoc.' });
    for (const m of o.materials) db.inventory[m.material_id] = Math.max(0, (db.inventory[m.material_id] ?? 0) - m.sheets_needed);
    o.status = 'in_production';
    o.production_authorized = true;
    save();
    return view(o);
  },
  async listAccessRequests() {
    await latency();
    staffOnly();
    return Object.values(db.access_requests).sort((a, b) => b.created_at.localeCompare(a.created_at));
  },
  // ---------- back office ----------
  async adminOverview(days) {
    await latency();
    staffOnly();
    return office.overview(days);
  },
  async adminStock() {
    await latency();
    staffOnly();
    return office.stock();
  },
  async setStock(mid, b) {
    await latency();
    staffOnly();
    return office.setStock(mid, b);
  },
  async proposePurchaseOrders(lines) {
    await sleep(300);
    staffOnly();
    return office.proposePurchaseOrders(lines);
  },
  async purchaseOrderAction(id, action, note) {
    await latency();
    staffOnly();
    const po = office.purchaseOrderAction(id, action, note);
    if (action === 'receive') for (const o of Object.values(db.orders)) refreshNeeds(o);
    return po;
  },
  async purchaseOrderPdf(id) {
    staffOnly();
    return office.purchaseOrderText(id);
  },
  async adminOffers() {
    await latency();
    staffOnly();
    return office.offers();
  },
  async reviewOrder(oid, b) {
    await sleep(250);
    staffOnly();
    office.reviewOrder(oid, b);
    changed(db.orders[oid].project_id);
  },
  async archive() {
    await latency();
    staffOnly();
    return office.archive();
  },
  async archiveFolder(pid) {
    await latency();
    staffOnly();
    return office.folder(pid);
  },
  async archiveFile(pid, f) {
    staffOnly();
    return office.archiveFile(pid, f);
  },
  async archiveZip(pid) {
    staffOnly();
    return office.folderZip(pid);
  },
  async decideAccessRequest(rid, b) {
    await latency();
    staffOnly();
    const r = db.access_requests[rid];
    if (!r) throw new ApiError(404, { code: 'NOT_FOUND', message: 'Cererea nu există.' });
    if (r.status === 'pending') {
      r.status = b.decision === 'approve' ? 'approved' : 'rejected';
      const p = db.projects[r.project_id];
      if (p) {
        if (b.decision === 'approve') p.ai.limit += b.extra_tokens ?? 40000;
        p.ai.request = { id: r.id, status: r.status, reason: r.reason };
        changed(p.id);
      }
      save();
    }
    return r;
  },
};

// ---------- AG-UI ----------

function channel<T>() {
  const buf: T[] = [];
  let done = false;
  let wake: (() => void) | null = null;
  return {
    push(v: T) {
      buf.push(v);
      wake?.();
      wake = null;
    },
    close() {
      done = true;
      wake?.();
      wake = null;
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (buf.length) {
          yield buf.shift()!;
          continue;
        }
        if (done) return;
        await new Promise<void>((r) => (wake = r));
      }
    },
  };
}

export const mockAgent: AgentClient = {
  run(input) {
    const ch = channel<AgUiEvent>();
    runWorkflow(input, { push: (e) => ch.push(structuredClone(e)) }).finally(() => ch.close());
    return ch;
  },
};

// ---------- utilitare de demo (doar în mock) ----------

export const mockDemo = {
  reset() {
    resetDb();
    seed();
    location.reload();
  },
  quotaNearLimit(projectId: string) {
    const p = db.projects[projectId];
    if (!p) return;
    p.ai.used = Math.max(p.ai.used, p.ai.limit - 500);
    save();
    changed(projectId);
  },
};

/** O comandă mai veche, ca atelierul să nu fie gol la prima deschidere. */
function seed() {
  if (Object.keys(db.orders).length) return;
  const id = uid('project');
  const p = emptyProject(id, 'Bibliotecă închisă pentru living');
  db.projects[id] = p;
  p.room.geometry = { outline_mm: rectOutline(4800, 3600), height_mm: 2700, openings: [] };
  p.room.measurements_status = 'confirmed';
  const wall = walls(p.room.geometry.outline_mm)[0];
  const w = newWardrobe({ id: 'wardrobe_1', label: 'Bibliotecă living', width: 1200, height: 2200, depth: 450, position: originOnWall(wall, 300, 1200), rotY: rotationForWall(wall), material: 'pal_alb' });
  p.furniture_seq = 1;
  commit(p, [w], 'Bibliotecă living adăugată', 'design_agent');
  p.assessment = assess(p.furniture, p.room.geometry, true);
  recomputeEstimate(p);
  const q = createQuote(p);
  const o = orderFromQuote(p, q, { name: 'Mihai Ionescu', city: 'Florești', phone: '0740 000 000' });
  o.payment = { status: 'confirmed', demo: true };
  const r = prepare(o, o.furniture_params, available());
  o.documentation = { status: 'approved', documents: r.documents.map((d) => ({ ...d, status: 'generated' })), blockers: [], explanation: r.explanation, operations: r.operations };
  o.materials = r.needs.map((n) => ({ ...n, missing: 0 }));
  o.status = 'in_production';
  o.production_authorized = true;
  o.created_at = new Date(Date.now() - 3 * 864e5).toISOString();
  o.company_review = { decision: 'accepted', note: '', delivery_date: null, by_email: 'atelier@demo', at: o.created_at };
  save();
}

seed();
office.seedHistory();
