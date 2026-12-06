// Orchestratorul SIMULAT (în backendul real: LangGraph, BACKEND.md §3). Emite exact
// evenimentele AG-UI pe care le va trimite POST /agent, inclusiv urma A2A/MCP pentru jurnal.

import type { AgUiEvent, AgentId, ActivityEntry, RunAgentInput } from '../contract/agui';
import type { A2UISurface, PriceOptionsProps } from '../contract/a2ui';
import type { Budget, RoomGeometry, Vec3 } from '../contract/snapshot';
import { config } from '../config';
import { db, save, uid, type Candidate } from './db';
import { aiUsage, available, commit, comparable, orderView, priceFor, publicSnapshot, recomputeEstimate, validateList } from './domain';
import { FINISHES, MATERIALS, RULES, materialRow } from './engine/catalog';
import { briefData } from '../lib/brief';
import {
  addDrawer,
  addShelf,
  buildFurniture,
  doorWidth,
  newWardrobe,
  partInfo,
  removeParts,
  resize,
  setMaterial,
  type WardrobeParams,
} from './engine/wardrobe';
import { calculate } from './engine/pricing';
import { interpret, type Intent, type SelectedPart } from './agents/design';
import { assess } from './agents/pricingAgent';
import { prepare } from './agents/execution';
import { cm, originOnWall, rotationForWall, walls } from '../lib/room';
import { confirmRoomGeometry } from './roomService';

const lei = (minor: number | null | undefined) => (minor == null ? '—' : `${new Intl.NumberFormat('ro-RO').format(Math.round(minor / 100))} lei`);

/** Oprire după un RUN_ERROR deja emis. */
class SkipFinish extends Error {}

const TOKENS = { interpret: 900, design: 1600, pricing: 1200, execution: 2600, greet: 300 };

export interface Emitter {
  push(e: AgUiEvent): void;
}

export async function runWorkflow(input: RunAgentInput, out: Emitter) {
  const fp = input.forwardedProps;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms * config.mockSpeed));
  const emit = (e: AgUiEvent) => out.push(e);
  emit({ type: 'RUN_STARTED', threadId: input.threadId, runId: input.runId });

  const p = db.projects[fp.project_id];
  if (!p) {
    emit({ type: 'RUN_ERROR', code: 'NOT_FOUND', message: 'Proiectul nu există sau nu ai acces la el.' });
    return;
  }

  // ---------- unelte de emisie ----------
  const activity = (protocol: ActivityEntry['protocol'], from: AgentId, to: string, method: string, summary: string, direction?: ActivityEntry['direction']) =>
    emit({ type: 'CUSTOM', name: 'activity', value: { protocol, from, to, method, summary, direction } satisfies ActivityEntry });
  const step = async <T,>(name: string, fn: () => T | Promise<T>): Promise<T> => {
    emit({ type: 'STEP_STARTED', stepName: name });
    await sleep(140);
    const r = await fn();
    emit({ type: 'STEP_FINISHED', stepName: name });
    return r;
  };
  const say = async (text: string) => {
    const id = uid('msg');
    emit({ type: 'TEXT_MESSAGE_START', messageId: id, role: 'assistant' });
    const parts = text.match(/\S+\s*/g) ?? [text];
    for (let i = 0; i < parts.length; i += 3) {
      emit({ type: 'TEXT_MESSAGE_CONTENT', messageId: id, delta: parts.slice(i, i + 3).join('') });
      await sleep(28);
    }
    emit({ type: 'TEXT_MESSAGE_END', messageId: id });
  };
  const snapshot = () => emit({ type: 'STATE_SNAPSHOT', snapshot: publicSnapshot(p) });
  const surface = (sf: A2UISurface) => emit({ type: 'CUSTOM', name: 'a2ui.surface', value: sf });
  const closeSurface = (surfaceId: string) => emit({ type: 'CUSTOM', name: 'a2ui.delete', value: { surfaceId } });
  const charge = (n: number) => {
    p.ai.used += n;
    save();
    emit({ type: 'STATE_DELTA', delta: [{ op: 'replace', path: '/ai_usage', value: aiUsage(p) }] });
  };
  const mcp = (agentId: AgentId, tool: string, summary: string) => activity('MCP', agentId, 'mcp', `tools/call ${tool}`, summary);
  const a2aCall = (to: AgentId, skill: string, summary: string) => activity('A2A', 'langgraph', to, 'message/send', `${skill}: ${summary}`, 'request');
  const a2aReply = (from: AgentId, summary: string) => activity('A2A', from, 'langgraph', 'task completed', summary, 'response');

  const quotaBlocked = () => p.ai.used >= p.ai.limit;
  const showQuota = async () => {
    const sid = uid('sf_quota');
    p.pending = { id: uid('int'), kind: 'quota', surface_id: sid };
    save();
    surface({
      surfaceId: sid,
      component: 'QuotaNotice',
      agent: 'langgraph',
      title: 'Ai folosit tot asistentul AI inclus',
      props: { used_tokens: p.ai.used, limit_tokens: p.ai.limit, request_status: p.ai.request?.status ?? 'none' },
      actions: [{ name: 'request_access', label: 'Solicită acces suplimentar', primary: true }],
      interaction_id: p.pending.id,
    });
  };

  // ---------- pipeline după orice commit: BOM → nesting → Pricing Agent → preț ----------
  const reprice = async (withAgent: boolean) => {
    emit({ type: 'STATE_DELTA', delta: [{ op: 'replace', path: '/estimate/status', value: 'calculating' }] });
    const c = await step('generate_bom', () => {
      activity('LangGraph', 'langgraph', 'engine', 'generate_bom', 'listă de piese și feronerie din versiunea curentă');
      return priceFor(p);
    });
    await step('simulate_nesting', () =>
      activity('LangGraph', 'langgraph', 'engine', 'simulate_nesting', c.nest.materials.map((m) => `${m.sheets.length} × ${materialRow(m.material_id).name}`).join(', ')),
    );
    if (withAgent && !quotaBlocked() && p.validation.status !== 'invalid') {
      await step('request_pricing_assessment', async () => {
        a2aCall('pricing', 'assess_manufacturing_labor', `versiunea ${p.current_version_id}, ${c.bom.pieces.length} piese`);
        mcp('pricing', 'get_standard_operation_times', 'debitare, cant, găurire, asamblare');
        mcp('pricing', 'search_similar_past_orders', 'dulapuri cu uși batante, 2023–2026');
        await sleep(200);
        p.assessment = assess(p.furniture, p.room.geometry ?? null, p.room.measurements_status === 'confirmed');
        charge(TOKENS.pricing);
        a2aReply('pricing', `complexitate ${p.assessment.complexity}, +${p.assessment.labor_estimates.reduce((s, l) => s + l.person_hours, 0)} h, încredere ${p.assessment.confidence}`);
      });
      await step('validate_assessment', () => activity('LangGraph', 'langgraph', 'engine', 'validate_assessment', 'schemă, unități și limite verificate'));
    }
    await step('calculate_prices', () => {
      recomputeEstimate(p);
      activity('LangGraph', 'langgraph', 'engine', 'calculate_prices', `total ${lei(p.estimate.total_minor)} cu TVA`);
    });
    emit({ type: 'STATE_DELTA', delta: [{ op: 'replace', path: '/estimate', value: p.estimate }] });
  };

  const commitAndPublish = async (list: WardrobeParams[], description: string, author: Candidate['author'] = 'design_agent') => {
    await step('commit_version', () => commit(p, list, description, author));
    await step('publish_design', snapshot);
    await reprice(true);
  };

  const budgetLine = () => {
    const e = p.estimate;
    if (e.total_minor == null) return '';
    if (e.budget_status === 'over') return ` E cu ${lei(e.over_budget_minor)} peste bugetul tău; scrie „mai ieftin” și îți arăt variante.`;
    if (e.budget_status === 'within') return ' Se încadrează în buget.';
    return '';
  };

  const showIssues = async (list: WardrobeParams[], intro: string, alternatives: { id: string; label: string; candidate: Candidate }[] = []) => {
    const v = validateList(p, list);
    // aceeași problemă repetată pe zeci de corpuri devine un singur rând
    const errors = v.issues.filter((i) => i.severity === 'error');
    const byCode = new Map<string, typeof errors>();
    for (const i of errors) byCode.set(i.code, [...(byCode.get(i.code) ?? []), i]);
    const issues = [...byCode.values()].slice(0, 4).map((g) => (g.length > 1 ? { ...g[0], message: `${g[0].message} Încă ${g.length - 1} la fel.`, component_ids: g.flatMap((i) => i.component_ids) } : g[0]));
    const sid = uid('sf_issues');
    p.pending = { id: uid('int'), kind: 'clarification', surface_id: sid, candidates: Object.fromEntries(alternatives.map((a) => [a.id, a.candidate])) };
    save();
    await say(intro);
    surface({
      surfaceId: sid,
      component: 'ValidationIssues',
      agent: 'design',
      title: 'Nu se poate face așa',
      props: { issues, alternatives: alternatives.map((a) => ({ id: a.id, label: a.label })) },
      actions: [...(alternatives.length ? [{ name: 'choose_alternative', label: 'Aleg varianta', primary: true }] : []), { name: 'dismiss', label: 'Las cum e' }],
      interaction_id: p.pending.id,
    });
  };

  /** Validare + commit, sau explicarea problemelor (BACKEND.md §3.1: VALID → OK?). */
  const tryCommit = async (list: WardrobeParams[], description: string, okMessage: () => string, author: Candidate['author'] = 'design_agent') => {
    const v = await step('validate_design', () => {
      const r = validateList(p, list);
      activity('LangGraph', 'langgraph', 'engine', 'validate_design', r.status === 'invalid' ? `${r.issues.filter((i) => i.severity === 'error').length} erori` : 'fezabil');
      return r;
    });
    if (v.status === 'invalid') {
      await showIssues(list, 'Am verificat propunerea cu regulile atelierului și nu trece:');
      return false;
    }
    await commitAndPublish(list, description, author);
    await say(okMessage() + budgetLine());
    return true;
  };

  const askConfirm = async (candidate: Candidate, message: string, changes: string[]) => {
    const sid = uid('sf_confirm');
    const cid = uid('cand');
    p.pending = { id: uid('int'), kind: 'confirmation', surface_id: sid, candidates: { [cid]: candidate } };
    save();
    snapshot();
    surface({
      surfaceId: sid,
      component: 'ConfirmationDialog',
      agent: 'design',
      title: 'Confirmi schimbarea?',
      props: {
        message,
        changes,
        candidate_id: cid,
        // doar corpurile noi sau schimbate, ca miniatura din card să arate ce se aplică
        preview: candidate.furniture.filter((f) => JSON.stringify(f) !== JSON.stringify(p.furniture.find((o) => o.id === f.id))).map(buildFurniture),
      },
      actions: [
        { name: 'confirm', label: 'Da, aplică', primary: true },
        { name: 'cancel', label: 'Nu, las cum e' },
      ],
      interaction_id: p.pending.id,
    });
  };

  // ---------- plasare automată ----------
  const place = (w: number, d: number, others: WardrobeParams[]): { position: Vec3; rotY: number; wallLen: number } => {
    const g = p.room.geometry;
    if (!g) {
      const x = others.reduce((m, o) => Math.max(m, o.position[0] + o.width + 200), 0);
      return { position: [x, 0, 0], rotY: 0, wallLen: 0 };
    }
    const ws = [...walls(g.outline_mm)].sort((a, b) => b.length - a.length);
    for (const wall of ws) {
      if (wall.length < w) continue;
      const rotY = rotationForWall(wall);
      for (let off = 0; off + w <= wall.length; off += 50) {
        const position = originOnWall(wall, off, w);
        const test = newWardrobe({ id: '_t', label: 'test', width: w, height: 2000, depth: d, position, rotY, material: 'pal_alb' });
        const v = validate1(test, others);
        if (v) return { position, rotY, wallLen: wall.length };
      }
    }
    const wall = ws[0];
    return { position: originOnWall(wall, 0, w), rotY: rotationForWall(wall), wallLen: wall.length };
  };
  const validate1 = (test: WardrobeParams, others: WardrobeParams[]) => {
    const r = validateList(p, [...others, test]);
    return !r.issues.some((i) => i.severity === 'error' && i.component_ids.some((id) => id === test.id || id.startsWith(`${test.id}.`)));
  };
  const freeSpan = (others: WardrobeParams[]) => {
    const g = p.room.geometry;
    if (!g) return 2000;
    const ws = [...walls(g.outline_mm)].sort((a, b) => b.length - a.length);
    for (const want of [2000, 1800, 1600, 1400, 1200, 1000, 800, 600]) {
      for (const wall of ws) {
        if (wall.length < want) continue;
        const rotY = rotationForWall(wall);
        for (let off = 0; off + want <= wall.length; off += 50) {
          const test = newWardrobe({ id: '_t', label: 't', width: want, height: 2000, depth: 600, position: originOnWall(wall, off, want), rotY, material: 'pal_alb' });
          if (validate1(test, others)) return want;
        }
      }
    }
    return 1000;
  };

  const describe = (w: WardrobeParams) => {
    const parts = w.sections.map((s) =>
      s.kind === 'shelves' ? `${s.shelf_ids.length} polițe` : s.kind === 'hanging' ? 'bară de haine' : `bară de haine și ${s.drawer_ids.length} sertare`,
    );
    return `${w.door_ids.length} ${w.door_ids.length === 1 ? 'ușă' : 'uși'} (${parts.join(', apoi ')})`;
  };

  // ---------- rezolvarea selecției (FRONTEND.md §5) ----------
  const resolveSelection = (): { parts: SelectedPart[]; stale: string[] } => {
    const parts: SelectedPart[] = [];
    const stale: string[] = [];
    for (const id of fp.selected_component_ids ?? []) {
      const f = p.furniture.find((w) => id === w.id || id.startsWith(`${w.id}.`));
      const info = f ? partInfo(f, id) : null;
      if (!f || !info) stale.push(id);
      else parts.push({ id, type: info.type === 'handle' ? (id.includes('drawer') ? 'drawer_front' : 'door') : info.type, furnitureId: f.id });
    }
    return { parts, stale };
  };

  const targetFurniture = (parts: SelectedPart[]): WardrobeParams | null => {
    if (parts.length) return p.furniture.find((f) => f.id === parts[0].furnitureId) ?? null;
    return p.furniture.length === 1 ? p.furniture[0] : null;
  };
  const replaceIn = (list: WardrobeParams[], w: WardrobeParams) => list.map((x) => (x.id === w.id ? w : x));

  // ---------- intrări ----------

  try {
    if (fp.trigger === 'order_paid' && fp.order_id) {
      await orderPaid(fp.order_id);
    } else if (fp.trigger === 'session_start') {
      await sessionStart();
    } else if (fp.a2ui_action) {
      await handleAction();
    } else {
      const last = [...input.messages].reverse().find((m) => m.role === 'user');
      if (last) await handleMessage(last.content);
    }
    emit({ type: 'RUN_FINISHED', threadId: input.threadId, runId: input.runId });
  } catch (e) {
    if (e instanceof SkipFinish) return;
    console.error(e);
    emit({ type: 'RUN_ERROR', code: 'INTERNAL', message: 'A apărut o eroare în backendul simulat. Proiectul a rămas neschimbat.' });
  }

  // ======================================================================

  async function sessionStart() {
    if (quotaBlocked()) return showQuota();
    charge(TOKENS.greet);
    if (!p.furniture.length) {
      await say(
        p.room.measurements_status === 'confirmed'
          ? `Bună! Sunt asistentul de design. Camera are ${cm(p.room.geometry!.outline_mm.reduce((m, v) => Math.max(m, v[0]), 0))} pe ${cm(p.room.geometry!.outline_mm.reduce((m, v) => Math.max(m, v[1]), 0))}. Spune-mi ce dulap îți trebuie, cu cuvintele tale.`
          : 'Bună! Sunt asistentul de design. Spune-mi ce dulap îți trebuie. Fără cotele camerei pot face doar un corp de sine stătător, cu preț orientativ.',
      );
    } else {
      await say(`Bine ai revenit. Lucrăm pe versiunea ${p.current_version_id}: ${p.furniture.map((f) => `${f.label}, ${cm(f.width)}`).join('; ')}.`);
    }
    if (!p.requirements.budget_asked) {
      const sid = uid('sf_budget');
      p.pending = { id: uid('int'), kind: 'budget', surface_id: sid };
      save();
      surface({
        surfaceId: sid,
        component: 'BudgetForm',
        agent: 'design',
        title: 'Ai un buget în minte?',
        props: { amount_minor: null, strict: false, includes_tax: true, includes_shipping: true, includes_installation: true, note: 'Te ajută să-ți propun variante potrivite. Poți lăsa și fără limită.' },
        actions: [
          { name: 'submit_budget', label: 'Salvează bugetul', primary: true },
          { name: 'no_budget', label: 'Fără limită' },
        ],
        interaction_id: p.pending.id,
      });
    }
  }

  /** Formularul de dulap nou, ca în adaptorul backendului real. */
  function showBrief(note: string) {
    const g = p.room.geometry;
    const roomW = g ? Math.max(...g.outline_mm.map((v) => v[0])) - Math.min(...g.outline_mm.map((v) => v[0])) : 1200;
    const backs = MATERIALS.filter((m) => m.kind === 'back');
    surface({
      surfaceId: uid('sf_brief'),
      component: 'WardrobeBrief',
      agent: 'design',
      title: 'Dulapul tău',
      props: {
        note,
        width_mm: Math.min(1200, roomW),
        height_mm: Math.min(2200, (g?.height_mm ?? 2600) - 100),
        depth_mm: 600,
        doors: 2,
        shelves: 3,
        material_id: FINISHES[0],
        back_material_id: backs[0]?.id ?? null,
        body_options: FINISHES.map((id) => ({ material_id: id, name: materialRow(id).name, note: materialRow(id).note })),
        back_options: backs.map((m) => ({ material_id: m.id, name: m.name })),
        door_choices: [1, 2, 3, 4],
        max_shelves: 8,
      },
      actions: [
        { name: 'submit_brief', label: 'Propune dulapul', primary: true },
        { name: 'skip', label: 'Scriu eu' },
      ],
    });
  }

  async function handleAction() {
    const a = fp.a2ui_action!;
    const data = a.data ?? {};

    if (a.name === 'submit_brief') {
      closeSurface(a.surfaceId);
      // parserul simulat înțelege lățimea și materialul; restul îl alege singur (pe backendul real merge tot)
      const b = briefData(data);
      await handleMessage(`Vreau un dulap de ${Math.round(b.width_mm / 10)} cm${b.material_id ? ` din ${materialRow(b.material_id).name}` : ''}`);
      return;
    }
    if (a.name === 'skip') {
      closeSurface(a.surfaceId);
      return;
    }

    if (a.name === 'request_access') {
      const id = uid('req');
      const reason = String(data.reason ?? '').slice(0, 300) || 'Vreau să termin proiectul';
      db.access_requests[id] = { id, project_id: p.id, reason, status: 'pending', created_at: new Date().toISOString(), used_tokens: p.ai.used, limit_tokens: p.ai.limit };
      p.ai.request = { id, status: 'pending', reason };
      save();
      closeSurface(a.surfaceId);
      emit({ type: 'STATE_DELTA', delta: [{ op: 'replace', path: '/ai_usage', value: aiUsage(p) }] });
      await say('Am trimis cererea către atelier. Până se aprobă, poți modifica manual dulapul din panoul din stânga și poți vedea oferta.');
      return;
    }

    // Răspunsurile la o interacțiune trebuie să corespundă celei în așteptare (BACKEND.md §3.2).
    const needsPending = ['confirm', 'cancel', 'choose_option', 'choose_alternative', 'keep_current', 'dismiss', 'submit_budget', 'no_budget'];
    if (needsPending.includes(a.name) && (!p.pending || p.pending.surface_id !== a.surfaceId)) {
      closeSurface(a.surfaceId);
      await say('Propunerea asta nu mai e valabilă: proiectul s-a schimbat între timp. Spune-mi din nou ce vrei și refac calculul pe versiunea curentă.');
      return;
    }

    switch (a.name) {
      case 'submit_budget':
      case 'no_budget': {
        const amount = a.name === 'no_budget' ? null : Math.max(0, Math.round(Number(data.amount_minor ?? 0)));
        const budget: Budget = {
          amount_minor: a.name === 'no_budget' || !amount ? null : amount,
          currency: 'RON',
          strict: Boolean(data.strict),
          includes_tax: data.includes_tax !== false,
          includes_shipping: data.includes_shipping !== false,
          includes_installation: data.includes_installation !== false,
        };
        p.requirements = { ...p.requirements, budget, budget_asked: true };
        p.pending = null;
        if (p.furniture.length) recomputeEstimate(p);
        save();
        closeSurface(a.surfaceId);
        snapshot();
        await say(
          budget.amount_minor
            ? `Am notat: până în ${lei(budget.amount_minor)}${budget.strict ? ', limită fermă' : ', orientativ'}. ${p.furniture.length ? budgetLine() : 'Acum spune-mi ce dulap vrei.'}`
            : `Bine, fără limită de buget. ${p.furniture.length ? '' : 'Acum spune-mi ce dulap vrei.'}`,
        );
        if (!p.furniture.length) showBrief('Alege cotele și materialul, sau descrie-mi dulapul în chat.');
        return;
      }
      case 'cancel':
      case 'keep_current':
      case 'dismiss':
        p.pending = null;
        save();
        closeSurface(a.surfaceId);
        snapshot();
        await say('Am lăsat totul cum era.');
        return;
      case 'confirm':
      case 'choose_option':
      case 'choose_alternative': {
        const key = String(data.candidate_id ?? data.option_id ?? data.alternative_id ?? '');
        const cand = p.pending?.candidates?.[key];
        closeSurface(a.surfaceId);
        if (!cand) {
          p.pending = null;
          save();
          await say('Alege una dintre variante, te rog.');
          return;
        }
        p.pending = null;
        await tryCommit(cand.furniture, cand.description, () => `Gata: ${cand.description.toLowerCase()}. Versiunea nouă: ${p.current_version_id}.`, cand.author);
        return;
      }
      case 'choose_material': {
        const m = String(data.material_id ?? '');
        if (!FINISHES.includes(m)) return say('Materialul ăsta nu e în catalog.');
        const ids = Array.isArray(data.component_ids) ? (data.component_ids as string[]) : [];
        closeSurface(a.surfaceId);
        const list = p.furniture.map((f) => {
          const mine = ids.filter((id) => id.startsWith(`${f.id}.`) || id === f.id);
          return ids.length === 0 ? setMaterial(f, m) : mine.length ? setMaterial(f, m, mine) : f;
        });
        await tryCommit(list, `Material schimbat în ${materialRow(m).name}`, () => `Am schimbat în ${materialRow(m).name}.`);
        return;
      }
      case 'confirm_room': {
        closeSurface(a.surfaceId);
        confirmRoomGeometry(p, data.geometry as RoomGeometry);
        snapshot();
        await say('Am salvat cotele camerei. Spune-mi ce dulap vrei.');
        return;
      }
      default:
        await say('Acțiunea asta nu e permisă aici.');
    }
  }

  async function handleMessage(text: string) {
    if (fp.expected_version_id !== p.current_version_id) {
      snapshot();
      emit({ type: 'RUN_ERROR', code: 'VERSION_CONFLICT', message: 'Proiectul s-a schimbat între timp. Am încărcat versiunea curentă; trimite din nou mesajul.' });
      throw new SkipFinish();
    }
    if (quotaBlocked()) {
      await say('Ai ajuns la limita de utilizare a asistentului AI pentru proiectul ăsta.');
      return showQuota();
    }

    const { parts, stale } = resolveSelection();
    if (stale.length) {
      snapshot();
      await say('Piesa selectată nu mai există în versiunea curentă a proiectului, așa că n-am schimbat nimic. Selecteaz-o din nou în scena 3D.');
      return;
    }

    const intent: Intent = await step('interpret_intent', async () => {
      a2aCall('design', 'interpret_intent', `„${text.slice(0, 60)}”${parts.length ? `, selecție: ${parts.map((x) => x.id.split('.').pop()).join(', ')}` : ''}`);
      await sleep(220);
      charge(TOKENS.interpret);
      const i = interpret(text, { hasFurniture: p.furniture.length > 0, selected: parts });
      a2aReply('design', `intenție: ${i.kind}`);
      return i;
    });
    await step('route_intent', () => activity('LangGraph', 'langgraph', 'engine', 'route_intent', intent.kind));

    const designCall = async (summary: string, tools: [string, string][]) => {
      a2aCall('design', 'design', summary);
      for (const [t, s] of tools) mcp('design', t, s);
      await sleep(180);
      charge(TOKENS.design);
    };

    switch (intent.kind) {
      case 'create_design': {
        if (intent.count > 1) {
          const total = intent.total_width ?? intent.count * 600;
          const each = Math.floor(total / intent.count);
          await designCall(`${intent.count} corpuri în ${cm(total)}`, [['get_construction_rules', 'wardrobe'], ['propose_furniture', `${intent.count} × ${cm(each)}`]]);
          const list = [...p.furniture];
          let pos = place(Math.max(each, 1), 600, list);
          for (let i = 0; i < intent.count; i++) {
            const id = `_try_${i}`;
            list.push(newWardrobe({ id, label: `Dulapul propus ${i + 1}`, width: each, height: 2200, depth: 600, position: [pos.position[0] + i * each, 0, pos.position[2]], rotY: pos.rotY, material: 'pal_alb' }));
          }
          const fit = Math.floor(total / RULES.width.min);
          const alts: { id: string; label: string; candidate: Candidate }[] = [];
          if (total >= RULES.width.min) {
            pos = place(total, 600, p.furniture);
            const one = newWardrobe({ id: `wardrobe_${++p.furniture_seq}`, label: `Dulap ${p.furniture_seq}`, width: Math.min(total, RULES.width.max), height: 2200, depth: 600, position: pos.position, rotY: pos.rotY, material: 'pal_alb' });
            alts.push({ id: 'alt_one', label: `Un singur dulap de ${cm(one.width)}, cu ${one.door_ids.length} ${one.door_ids.length === 1 ? 'ușă' : 'uși'} și compartimente`, candidate: { furniture: [...p.furniture, one], description: `Dulap de ${cm(one.width)} adăugat`, author: 'design_agent' } });
          }
          save();
          await showIssues(
            list,
            `Am verificat cu regulile atelierului: ${intent.count} dulapuri în ${cm(total)} înseamnă ${cm(each)} pe dulap, iar un corp cu uși are cel puțin ${cm(RULES.width.min)}. ${fit >= 1 ? `Încap cel mult ${fit} ${fit === 1 ? 'corp' : 'corpuri'}.` : 'Nu încape niciun corp.'} Nu am schimbat proiectul.`,
            alts,
          );
          return;
        }
        const g = p.room.geometry;
        const maxH = g ? Math.min(RULES.height.max, g.height_mm - RULES.ceilingGap) : 2400;
        const height = intent.to_ceiling ? maxH : Math.min(intent.height ?? 2200, maxH);
        const width = intent.width ?? freeSpan(p.furniture);
        await designCall(`dulap nou${intent.width ? ` de ${cm(intent.width)}` : ''}`, [
          ['get_room_geometry', g ? `${g.outline_mm.length} pereți, ${cm(g.height_mm)} înălțime` : 'fără cameră'],
          ['get_available_wall_space', 'pereți fără uși și ferestre'],
          ['get_construction_rules', 'wardrobe, PAL 18 mm'],
          ['propose_furniture', `${cm(width)} × ${cm(height)} × 60 cm`],
        ]);
        const pos = place(width, 600, p.furniture);
        const id = `wardrobe_${++p.furniture_seq}`;
        const w = newWardrobe({ id, label: `Dulap ${p.furniture_seq}`, width, height, depth: 600, position: pos.position, rotY: pos.rotY, material: intent.material ?? 'pal_stejar' });
        save();
        await tryCommit([...p.furniture, w], `${w.label} adăugat (${cm(width)})`, () =>
          `Am pus un dulap de ${cm(width)} × ${cm(height)}${pos.wallLen ? `, lipit de peretele de ${cm(pos.wallLen)}` : ''}. Are ${describe(w)}. Apasă pe o ușă sau pe o poliță din scenă ca să o modifici, sau scrie-mi ce schimbi.`,
        );
        return;
      }

      case 'resize': {
        const f = targetFurniture(parts);
        if (!f) return say('Ai mai multe dulapuri. Apasă întâi pe cel pe care vrei să-l modifici.');
        const g = p.room.geometry;
        const cur = intent.dim === 'width' ? f.width : intent.dim === 'height' ? f.height : f.depth;
        let next = intent.mode === 'set' ? intent.value : cur + intent.value;
        if (intent.to_ceiling && g) next = Math.min(RULES.height.max, g.height_mm - RULES.ceilingGap);
        next = Math.round(next / 10) * 10;
        await designCall(`${intent.dim} ${cm(cur)} → ${cm(next)}`, [['get_component', f.id], ['propose_component_changes', `${intent.dim}_mm = ${next}`]]);
        const { params, doorsChanged } = resize(f, { [intent.dim]: next });
        const list = replaceIn(p.furniture, params);
        const dimName = intent.dim === 'width' ? 'Lățimea' : intent.dim === 'height' ? 'Înălțimea' : 'Adâncimea';
        if (doorsChanged) {
          const v = validateList(p, list);
          if (v.status === 'invalid') return showIssues(list, `${dimName} de ${cm(next)} nu se poate face:`);
          return askConfirm(
            { furniture: list, description: `${dimName} ${cm(cur)} → ${cm(next)}`, author: 'design_agent' },
            `La ${cm(next)} dulapul trece de la ${f.door_ids.length} la ${params.door_ids.length} uși, ca ușile să rămână între ${cm(RULES.door.min)} și ${cm(RULES.door.max)}. Compartimentele se refac.`,
            [`${dimName}: ${cm(cur)} → ${cm(next)}`, `Uși: ${f.door_ids.length} → ${params.door_ids.length}`, 'Polițele și sertarele revin la configurația standard'],
          );
        }
        await tryCommit(list, `${dimName} ${cm(cur)} → ${cm(next)}`, () => `${dimName} e acum ${cm(next)}. Restul pieselor s-au ajustat odată cu ea.`);
        return;
      }

      case 'door_wider': {
        const door = parts.find((x) => x.type === 'door')!;
        const f = p.furniture.find((x) => x.id === door.furnitureId)!;
        const n = f.door_ids.length;
        const next = f.width + intent.delta * n;
        await designCall(`ușa ${door.id.split('.').pop()} +${cm(intent.delta)}`, [['get_component', door.id], ['propose_component_changes', `door width +${intent.delta} mm`]]);
        const { params, doorsChanged } = resize(f, { width: next });
        const list = replaceIn(p.furniture, params);
        const v = validateList(p, list);
        if (v.status === 'invalid') return showIssues(list, `Ca ușa să fie cu ${cm(intent.delta)} mai lată, dulapul ar ajunge la ${cm(next)}, și asta nu se poate:`);
        return askConfirm(
          { furniture: list, description: `Uși mai late cu ${cm(intent.delta)} (dulap ${cm(next)})`, author: 'design_agent' },
          `Ușile unui dulap au aceeași lățime, deci dacă lățesc ușa selectată cu ${cm(intent.delta)}, toate cele ${n} cresc la fel și dulapul ajunge la ${cm(next)}.`,
          [`Ușile: ${cm(doorWidth(f))} → ${cm(doorWidth(params))}`, `Dulapul: ${cm(f.width)} → ${cm(next)}`, ...(doorsChanged ? ['Numărul de uși se schimbă'] : ['Blatul, baza, spatele și polițele se lungesc odată cu el'])],
        );
      }

      case 'change_material': {
        if (intent.material === '?') {
          const sid = uid('sf_mat');
          surface({
            surfaceId: sid,
            component: 'MaterialSelector',
            agent: 'design',
            title: 'Alege din catalog',
            props: { options: FINISHES.map((id) => ({ material_id: id, name: materialRow(id).name, note: materialRow(id).note })), component_ids: intent.scope === 'selection' ? parts.map((x) => x.id) : [] },
            actions: [{ name: 'choose_material', label: 'Folosește materialul', primary: true }],
          });
          return say(`${intent.note ?? ''} Atelierul lucrează cu materialele de mai jos.`);
        }
        const name = materialRow(intent.material).name;
        await designCall(`material ${name}`, [['get_construction_rules', `compatibilitate ${intent.material}`], ['propose_component_changes', `material_id = ${intent.material}`]]);
        let list: WardrobeParams[];
        let what: string;
        if (intent.scope === 'selection') {
          const ids = parts.map((x) => x.id.replace(/\.handle$/, ''));
          list = p.furniture.map((f) => {
            const mine = ids.filter((id) => id === f.id || id.startsWith(`${f.id}.`));
            return mine.length ? setMaterial(f, intent.material, mine) : f;
          });
          const labels = ids.map((id) => buildFurniture(p.furniture.find((f) => id.startsWith(f.id))!).components.find((c) => c.id === id)?.label ?? 'piesa').join(', ');
          what = `${labels} în ${name}`;
        } else if (intent.scope === 'fronts') {
          list = p.furniture.map((f) => ({ ...structuredClone(f), front_material: intent.material }));
          what = `ușile și sertarele în ${name}`;
        } else {
          list = p.furniture.map((f) => setMaterial(f, intent.material));
          what = `tot dulapul în ${name}`;
        }
        await tryCommit(list, `Material: ${what}`, () => `${intent.note ? intent.note + ' ' : ''}Am făcut ${what}.`);
        return;
      }

      case 'add_shelf': {
        const f = targetFurniture(parts);
        if (!f) return say('Apasă întâi pe dulapul în care vrei polița.');
        const selSec = parts.length ? partInfo(f, parts[0].id)?.sectionIndex ?? null : null;
        let si = selSec !== null && f.sections[selSec]?.kind === 'shelves' ? selSec : f.sections.findIndex((s) => s.kind === 'shelves');
        if (si < 0) si = selSec ?? 0;
        if (f.sections[si].shelf_ids.length >= RULES.maxShelvesPerSection) return say(`Compartimentul are deja ${RULES.maxShelvesPerSection} polițe, maximul pentru o distanță utilă între ele.`);
        await designCall('poliță nouă', [['propose_component_changes', `section ${si + 1}: +1 shelf`]]);
        const next = addShelf(f, si);
        await tryCommit(replaceIn(p.furniture, next), `Poliță adăugată în compartimentul ${si + 1}`, () =>
          `Am adăugat o poliță în compartimentul ${si + 1}; acum are ${next.sections[si].shelf_ids.length}, distanțate egal.${selSec !== null && selSec !== si ? ' Compartimentul selectat are bară de haine, așa că am pus-o în cel cu polițe.' : ''}`,
        );
        return;
      }

      case 'add_drawer': {
        const f = targetFurniture(parts);
        if (!f) return say('Apasă întâi pe dulapul în care vrei sertarul.');
        const selSec = parts.length ? partInfo(f, parts[0].id)?.sectionIndex ?? null : null;
        let si = selSec !== null && f.sections[selSec]?.kind !== 'shelves' ? selSec : f.sections.findIndex((s) => s.kind !== 'shelves');
        if (si < 0) return say('Dulapul ăsta are doar compartimente cu polițe. Sertarele interioare se pun sub bara de haine; lățește dulapul ca să apară un compartiment pentru haine.');
        await designCall('sertar nou', [['propose_component_changes', `section ${si + 1}: +1 drawer`]]);
        const next = addDrawer(f, si);
        await tryCommit(replaceIn(p.furniture, next), `Sertar adăugat în compartimentul ${si + 1}`, () => `Am pus încă un sertar sub bara de haine; acum sunt ${next.sections[si].drawer_ids.length}.`);
        return;
      }

      case 'remove_selected': {
        const f = targetFurniture(parts)!;
        const ids = parts.map((x) => x.id.replace(/\.handle$/, ''));
        const { params, removed } = removeParts(f, ids);
        if (!removed.length) return say('Pot scoate doar polițe și sertare. Lateralele, blatul, baza și ușile țin dulapul la un loc.');
        await designCall(`elimină ${removed.length} piese`, [['propose_component_changes', `remove ${removed.map((r) => r.split('.').pop()).join(', ')}`]]);
        await tryCommit(replaceIn(p.furniture, params), `${removed.length === 1 ? 'O piesă eliminată' : `${removed.length} piese eliminate`}`, () => `Am scos ${removed.length === 1 ? 'piesa selectată' : `${removed.length} piese`}. Celelalte s-au redistribuit.`);
        return;
      }

      case 'cheaper': {
        if (!p.furniture.length) return say('Încă nu avem mobilier. Spune-mi întâi ce dulap vrei.');
        await step('material_candidates', () => activity('LangGraph', 'langgraph', 'engine', 'material_candidates', `${FINISHES.length} finisaje compatibile`));
        const current = priceFor(p);
        const budget = p.requirements.budget?.amount_minor ?? null;
        const options: PriceOptionsProps['options'] = [];
        const candidates: Record<string, Candidate> = {};
        for (const m of FINISHES) {
          const list = p.furniture.map((f) => setMaterial(f, m));
          const c = calculate(list, p.assessment, { shipping: true, installation: true }, available());
          const same = p.furniture.every((f) => f.carcass_material === m && f.front_material === m && !Object.keys(f.overrides).length);
          if (same) continue;
          const id = `opt_${m}`;
          candidates[id] = { furniture: list, description: `Tot dulapul în ${materialRow(m).name}`, author: 'design_agent' };
          options.push({ id, title: materialRow(m).name, description: materialRow(m).note ?? '', total_minor: c.total, delta_minor: c.total - current.total, within_budget: budget == null ? null : comparable(p, c) <= budget, material_ids: [m] });
        }
        const mixId = 'opt_mix';
        const mix = p.furniture.map((f) => ({ ...setMaterial(f, 'pal_alb'), front_material: f.front_material }));
        const cm2 = calculate(mix, p.assessment, { shipping: true, installation: true }, available());
        if (p.furniture.some((f) => f.carcass_material !== 'pal_alb')) {
          candidates[mixId] = { furniture: mix, description: 'Carcasă PAL Alb, fronturile rămân', author: 'design_agent' };
          options.push({ id: mixId, title: 'Carcasă albă, fronturi neschimbate', description: 'Interiorul alb e mai luminos și mai ieftin; din afară arată la fel', total_minor: cm2.total, delta_minor: cm2.total - current.total, within_budget: budget == null ? null : comparable(p, cm2) <= budget, material_ids: ['pal_alb'] });
        }
        options.sort((a, b) => a.total_minor - b.total_minor);
        const top = options.slice(0, 3);
        const sid = uid('sf_price');
        p.pending = { id: uid('int'), kind: 'clarification', surface_id: sid, candidates };
        save();
        await step('calculate_prices', () => activity('LangGraph', 'langgraph', 'engine', 'calculate_prices', `${top.length} variante, ${options.length} evaluate`));
        await say(`Acum costă ${lei(current.total)}${budget != null ? `, bugetul tău e ${lei(budget)}` : ''}. Cel mai mult contează plăcile. Am calculat ${top.length} variante fără să schimb dimensiunile:`);
        surface({
          surfaceId: sid,
          component: 'PriceOptions',
          agent: 'pricing',
          title: 'Variante de preț',
          props: { options: top, budget_minor: budget, current_total_minor: current.total },
          actions: [
            { name: 'choose_option', label: 'Aleg varianta', primary: true },
            { name: 'keep_current', label: 'Rămân la ce am' },
          ],
          interaction_id: p.pending.id,
        });
        return;
      }

      case 'estimate_price': {
        if (!p.furniture.length) return say('Încă nu avem mobilier, deci nici preț. Spune-mi ce dulap vrei.');
        if (p.estimate.status !== 'valid' && p.estimate.status !== 'preliminary') await reprice(false);
        const e = p.estimate;
        return say(
          `${e.status === 'preliminary' ? 'Orientativ (cotele nu sunt confirmate): ' : ''}${lei(e.total_minor)} cu TVA, transport și montaj, pentru versiunea ${e.version_id}. Gata în aproximativ ${e.delivery_days} zile lucrătoare.${budgetLine()}`,
        );
      }

      case 'confirm_design':
        if (!p.furniture.length) return say('Încă nu avem nimic de ofertat. Spune-mi ce dulap vrei.');
        if (p.validation.status === 'invalid') return say('Designul are încă probleme de rezolvat, le vezi marcate cu roșu. Până nu le rezolvăm, nu pot face oferta.');
        return say('Super. Apasă „Vezi oferta” jos în dreapta: oferta se face exact pe versiunea asta și nu se mai schimbă după ce o accepți.');

      case 'explain': {
        const days = p.estimate.delivery_days ?? 10;
        const texts = {
          delivery: `Atelierul lucrează cam ${days} zile lucrătoare pentru proiectul ăsta, cu tot cu montajul. Dacă un material nu e pe stoc, se adaugă zilele de livrare de la furnizor; ți le spun în ofertă.`,
          materials: 'PAL-ul melaminat e plăcă presată cu folie decorativă: rezistent, ușor de curățat, cel mai folosit. MDF-ul vopsit are un aspect mat, uniform, dar e de trei ori mai scump și se ciobește mai ușor la colțuri.',
          process: 'După ce accepți oferta, agentul tehnic pregătește lista de tăiere și planul pe plăci. Gheorghe verifică totul, apoi piesele se taie, se cantuiesc și se găuresc. Dulapul se montează la tine în câteva ore.',
          general: 'Pot să-ți schimb dimensiunile, materialul, numărul de polițe sau sertare, și îți spun prețul pe loc. Apasă pe o piesă din scenă ca să lucrăm doar pe ea.',
        } as const;
        return say(texts[intent.topic]);
      }

      case 'unsupported':
        return say(`Atelierul nu face încă ${intent.what}. Ce pot propune: ${intent.alternative}.`);

      case 'needs_selection':
        return say(`Nu știu sigur la ce piesă te referi. Apasă pe ${intent.what} în scena 3D (apare jos în chat) și scrie din nou.`);

      default:
        return say('Nu sunt sigur ce vrei să schimb. Încearcă, de exemplu: „fă-l mai lat cu 20 cm”, „vreau ușile din nuc”, „mai adaugă o poliță” sau „mai ieftin”.');
    }
  }

  async function orderPaid(orderId: string) {
    const o = db.orders[orderId];
    if (!o || o.project_id !== p.id) throw new Error('order');
    if (o.payment.status !== 'confirmed') {
      await say('Plata nu este confirmată încă, așa că documentația nu pornește.');
      return;
    }
    if (o.documentation.status !== 'not_started') return;
    o.status = 'documentation';
    o.documentation.status = 'running';
    save();
    emit({ type: 'CUSTOM', name: 'order.updated', value: orderView(o, 'client') });
    await say('Plata e confirmată. Agentul tehnic pregătește acum documentația pentru atelier.');

    const r = await step('request_execution_assessment', async () => {
      a2aCall('execution', 'prepare_production_documentation', `${o.id}, versiunea ${o.version_id}, oferta ${o.quote_id}`);
      mcp('execution', 'get_approved_project', `${o.version_id} (imuabil)`);
      await sleep(150);
      mcp('execution', 'get_bill_of_materials', o.version_id);
      mcp('execution', 'get_nesting_results', o.version_id);
      mcp('execution', 'get_hardware_specifications', 'balamale: model nespecificat');
      await sleep(150);
      const res = prepare(o, o.furniture_params, available());
      mcp('execution', 'generate_cut_list', `${res.bom.pieces.length} piese`);
      mcp('execution', 'generate_dxf', `${res.nest.materials.reduce((s, m) => s + m.sheets.length, 0)} plăci`);
      mcp('execution', 'generate_production_report', 'preliminar');
      mcp('execution', 'validate_document_package', `${res.blockers.length} observații`);
      charge(TOKENS.execution);
      a2aReply('execution', `pachet preliminar: ${res.documents.length} documente, ${res.blockers.filter((b) => b.severity === 'blocking').length} blocaje`);
      return res;
    });

    await step('generate_documents', () => {
      o.documentation = { status: 'preliminary', documents: r.documents, blockers: r.blockers, explanation: r.explanation, operations: r.operations };
      o.materials = r.needs;
      o.procurement = r.procurement;
      o.status = 'technical_review';
      save();
    });
    await step('technical_review', () => activity('LangGraph', 'langgraph', 'engine', 'interrupt', 'așteaptă verificarea tehnică (om)'));
    emit({ type: 'CUSTOM', name: 'order.updated', value: orderView(o, 'client') });
    await say(
      `Documentația preliminară e gata și așteaptă verificarea lui Gheorghe.${r.procurement ? ' Câteva plăci trebuie aduse de la furnizor; atelierul aprobă comanda lor.' : ''} Te anunțăm când intră în producție.`,
    );
  }
}

