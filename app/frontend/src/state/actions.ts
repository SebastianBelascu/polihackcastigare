// Acțiunile aplicației: fiecare trece prin API (REST) sau prin agent (AG-UI).
// Nicio regulă de business aici: frontendul trimite intenția și afișează ce confirmă backendul.

import { agent, api, ApiError, apiKind, auth, capabilities, newKey, usingMock } from '../api';
import { config } from '../config';
import { fetchRoles } from '../api/dani';
import type { ClientDetails, ComponentPatch } from '../api';
import { toSurface } from '../api/a2uiAdapter';
import { session, type Role } from '../api/session';
import type { AgUiEvent, ActivityEntry, RunAgentInput } from '../contract/agui';
import { AGENT_LABEL } from '../contract/agui';
import type { A2UISurface } from '../contract/a2ui';
import type { Furniture, Order, ProjectSnapshot, RoomGeometry } from '../contract/snapshot';
import { dims, findPart, partLabel } from '../lib/model';
import { toWorld } from '../lib/room';
import { withTexture } from '../lib/textures';
import { briefData, briefSummary } from '../lib/brief';
import { kitchenData, kitchenPlan, kitchenSummary } from '../lib/kitchen';
import { placeData, placeSummary } from '../lib/place';
import { applyPatch } from './patch';
import { logActivity, notify, UI_STORAGE_KEY, useApp, type Step, type SurfaceState } from './store';

const get = useApp.getState;
const set = useApp.setState;

// ---------- utilitare ----------

/** „v3” dacă backendul dă numărul versiunii, altfel ID-ul. */
export function versionLabel(snap: Pick<ProjectSnapshot, 'version_id' | 'version_number'> | null | undefined): string {
  if (!snap) return '';
  return snap.version_number != null ? `v${snap.version_number}` : (snap.version_id ?? '');
}

async function rest<T>(label: string, fn: () => Promise<T>): Promise<T> {
  logActivity('REST', label);
  return fn();
}

export function handleError(e: unknown, fallback = 'Ceva n-a mers. Încearcă din nou.') {
  if (e instanceof ApiError) {
    if (e.status === 409) {
      notify(e.body.message || 'Proiectul s-a schimbat între timp; am încărcat versiunea curentă.', 'error');
      void refresh();
    } else notify(e.body.message || fallback, 'error');
    logActivity('REST', `eroare ${e.status} ${e.body.code}`, e.body.message);
    return;
  }
  console.error(e);
  notify(usingMock ? fallback : 'Nu ajung la server. Verifică conexiunea.', 'error');
}

let lastVersion: string | null | undefined;
let versionsTimer: number | undefined;

export function setSnapshot(snap: ProjectSnapshot) {
  const s = get();
  const exists = (id: string) => !!findPart(snap, id);
  const selection = s.selection.filter(exists);
  if (selection.length < s.selection.length && s.selection.length) notify('Selecția s-a golit: piesa nu mai există în versiunea nouă.');
  set({ snapshot: snap, selection, preview: null });
  if (snap.version_id !== lastVersion) {
    lastVersion = snap.version_id;
    clearTimeout(versionsTimer);
    versionsTimer = window.setTimeout(loadVersions, 150);
  }
}

export async function refresh() {
  const pid = get().projectId;
  if (!pid) return;
  try {
    setSnapshot(await api.getProject(pid));
  } catch (e) {
    handleError(e);
  }
}

export async function loadVersions() {
  const pid = get().projectId;
  if (!pid) return;
  try {
    set({ versions: await api.listVersions(pid) });
  } catch {
    /* istoricul e opțional pentru UI */
  }
}

// ---------- pornire ----------

let booting: Promise<void> | null = null;
/** O singură pornire, chiar dacă StrictMode montează App de două ori. */
export function boot() {
  booting ??= doBoot();
  return booting;
}

/** Pe backendul real: cere login dacă nu există sesiune, apoi află rolurile (GET /me). */
async function identify(): Promise<boolean> {
  if (usingMock) return true;
  if (!auth.signedIn) {
    set({ needsLogin: true, ready: false });
    return false;
  }
  if (apiKind === 'dani') {
    const roles = await fetchRoles(config.apiUrl);
    const staff = roles.some((r) => ['designer', 'technical', 'commercial', 'admin'].includes(r));
    session.setAllowed(staff ? ['client', 'staff'] : ['client']);
    session.setAdmin(roles.includes('admin'));
  }
  set({ needsLogin: false, user: auth.email, role: session.role });
  return true;
}

export async function signIn(email: string, password: string) {
  await auth.signIn(email, password);
  booting = null;
  set({ needsLogin: false, bootError: null });
  await boot();
}

/** Cont nou. Întoarce 'confirm_email' dacă Supabase cere confirmare pe mail înainte de login. */
export async function signUp(email: string, password: string) {
  const r = await auth.signUp(email, password);
  if (r === 'signed_in') {
    booting = null;
    set({ needsLogin: false, bootError: null });
    await boot();
  }
  return r;
}

export function signOut() {
  auth.signOut();
  localStorage.removeItem(UI_STORAGE_KEY);
  location.reload();
}

async function doBoot() {
  try {
    if (!(await identify())) return;
    const mats = await api.getMaterials();
    set({ materials: Object.fromEntries(mats.map((m) => [m.id, withTexture(m)])) });
    let pid = get().projectId;
    let snap: ProjectSnapshot | null = null;
    if (pid) {
      try {
        snap = await api.getProject(pid);
      } catch (e) {
        // 422: id din alt backend (de ex. din mock) sau stricat; îl uităm și facem proiect nou
        if (!(e instanceof ApiError && (e.status === 404 || e.status === 403 || e.status === 422))) throw e;
        pid = null;
      }
    }
    if (!snap) {
      snap = await api.createProject({});
      set({ projectId: snap.project_id, messages: [], surfaces: {}, step: 'camera', quote: null, order: null, redo: [] });
    }
    await enterProject(snap, get().step);
    set({ ready: true });
  } catch (e) {
    console.error(e);
    if (e instanceof ApiError && e.status === 401 && !usingMock) {
      booting = null;
      set({ needsLogin: true });
      return;
    }
    set({ bootError: e instanceof ApiError ? e.body.message : 'Nu ajung la server.' });
  }
}

/** Arată proiectul: snapshotul, oferta sau comanda lui și pasul potrivit (cel cerut, dacă se poate). */
async function enterProject(snap: ProjectSnapshot, wanted: Step) {
  setSnapshot(snap);
  let step = wanted;
  if (step === 'comanda' && !snap.order_id) step = 'mobilier';
  if (step === 'oferta' && !snap.furniture.length) step = 'mobilier';
  let quote = null;
  let order = null;
  if (snap.order_id) {
    step = 'comanda';
    order = await api.getOrder(snap.order_id);
  } else if (snap.quote_id) quote = await api.getQuote(snap.quote_id).catch(() => null);
  if (step === 'oferta' && !quote) step = 'mobilier';
  set({ step, quote, order });
}

export async function newProject() {
  try {
    const snap = await rest('POST /projects', () => api.createProject({}));
    set({ projectId: snap.project_id, messages: [], surfaces: {}, step: 'camera', quote: null, order: null, redo: [], selection: [], activity: [], historyOpen: false });
    setSnapshot(snap);
  } catch (e) {
    handleError(e);
  }
}

/** Deschide un proiect din istoric: scena, mobilierul, oferta sau comanda lui, exact cum sunt pe server. */
export async function openProject(projectId: string) {
  if (projectId === get().projectId) return set({ historyOpen: false });
  try {
    const snap = await rest('GET /projects/{id}', () => api.getProject(projectId));
    running?.abort();
    // conversația ține de proiectul vechi; cea nouă pornește curată
    set({ projectId, messages: [], surfaces: {}, redo: [], selection: [], preview: null, busy: false, runStep: null, historyOpen: false });
    lastVersion = undefined;
    await enterProject(snap, snap.order_id ? 'comanda' : snap.quote_id ? 'oferta' : snap.furniture.length ? 'mobilier' : 'camera');
  } catch (e) {
    handleError(e, 'Proiectul nu s-a putut deschide.');
  }
}

export function setRole(role: Role) {
  session.setRole(role);
  set({ role, selection: [] });
}

export function goto(step: Step) {
  set({ step, selection: step === 'mobilier' ? get().selection : [] });
}

// ---------- selecție ----------

export function select(id: string | null, additive = false) {
  if (!id) return set({ selection: [] });
  const cur = get().selection;
  if (additive) set({ selection: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] });
  else set({ selection: cur.length === 1 && cur[0] === id ? [] : [id] });
}

// ---------- agent (AG-UI) ----------

function initialData(sf: A2UISurface): Record<string, unknown> {
  const p = sf.props as Record<string, unknown>;
  switch (sf.component) {
    case 'BudgetForm':
      return { amount_minor: p.amount_minor ?? null, strict: p.strict ?? false, includes_tax: p.includes_tax ?? true, includes_shipping: p.includes_shipping ?? true, includes_installation: p.includes_installation ?? true };
    case 'ConfirmationDialog':
      return { candidate_id: p.candidate_id };
    case 'PriceOptions': {
      const opts = (p.options as { id: string; within_budget: boolean | null }[]) ?? [];
      return { option_id: (opts.find((o) => o.within_budget) ?? opts[0])?.id ?? null };
    }
    case 'ValidationIssues':
      return { alternative_id: ((p.alternatives as { id: string }[]) ?? [])[0]?.id ?? null };
    case 'MaterialSelector':
      return { material_id: p.selected ?? ((p.options as { material_id: string }[]) ?? [])[0]?.material_id, component_ids: p.component_ids ?? [] };
    case 'QuotaNotice':
      return { reason: '' };
    case 'RoomDimensionsForm':
      return { geometry: p.geometry };
    case 'KitchenBrief':
      return { walls: p.walls ?? [], layout: p.layout ?? 'line', wall_index: p.wall_index, second_wall_index: p.second_wall_index ?? null, lengths: p.lengths ?? {}, island: !!p.island, island_length_mm: p.island_length_mm ?? 1800, height_mm: p.height_mm, appliances: p.appliances, tall_oven: !!p.tall_oven, upper: p.upper ?? 'cabinet', material_id: p.material_id ?? null, front_material_id: p.front_material_id ?? null, upper_front_material_id: p.upper_front_material_id ?? null, accent_material_id: p.accent_material_id ?? null, back_material_id: p.back_material_id ?? null, worktop_material_id: p.worktop_material_id ?? null, handle_id: p.handle_id ?? null, door_accessory_id: p.door_accessory_id ?? null, door_style: 'panel', rounded_end: p.rounded_end ?? null };
    case 'PlacePicker':
      return { request: p.request ?? '', spots: p.wall_index != null ? [{ wall_index: p.wall_index, offset_mm: p.offset_mm ?? 0, width_mm: p.width_mm ?? null }] : [], active: p.wall_index ?? null };
    case 'WardrobeBrief':
      return { type: p.type ?? 'wardrobe', width_mm: p.width_mm, height_mm: p.height_mm, depth_mm: p.depth_mm, doors: p.doors, drawers: p.drawers ?? 0, shelves: p.shelves, material_id: p.material_id ?? null, back_material_id: p.back_material_id ?? null };
    default:
      return {};
  }
}

function applyEvent(e: AgUiEvent) {
  const s = get();
  switch (e.type) {
    case 'RUN_STARTED':
      set({ busy: true });
      logActivity('AG-UI', 'RUN_STARTED', e.runId);
      return;
    case 'RUN_FINISHED':
      set({ busy: false, runStep: null });
      logActivity('AG-UI', 'RUN_FINISHED');
      return;
    case 'RUN_ERROR':
      set({ busy: false, runStep: null, messages: [...s.messages, { id: newKey(), role: 'assistant', text: e.message, error: true }] });
      logActivity('AG-UI', `RUN_ERROR ${e.code ?? ''}`, e.message);
      if (e.code === 'VERSION_CONFLICT') void refresh();
      return;
    case 'STEP_STARTED':
      set({ runStep: e.stepName });
      logActivity('LangGraph', e.stepName);
      return;
    case 'STEP_FINISHED':
      return;
    case 'TEXT_MESSAGE_START':
      set({ messages: [...s.messages, { id: e.messageId, role: 'assistant', text: '', pending: true }] });
      return;
    case 'TEXT_MESSAGE_CONTENT':
      set({ messages: s.messages.map((m) => (m.id === e.messageId ? { ...m, text: m.text + e.delta } : m)) });
      return;
    case 'TEXT_MESSAGE_END': {
      const m = s.messages.find((x) => x.id === e.messageId);
      set({ messages: s.messages.map((x) => (x.id === e.messageId ? { ...x, pending: false } : x)) });
      logActivity('AG-UI', 'TEXT_MESSAGE', m?.text.slice(0, 100));
      return;
    }
    case 'TOOL_CALL_START':
      logActivity('AG-UI', `TOOL_CALL ${e.toolCallName}`);
      return;
    case 'TOOL_CALL_ARGS':
    case 'TOOL_CALL_END':
    case 'TOOL_CALL_RESULT':
      return;
    case 'STATE_SNAPSHOT':
      setSnapshot(e.snapshot);
      logActivity('AG-UI', 'STATE_SNAPSHOT', `versiunea ${versionLabel(e.snapshot) || '—'}`);
      return;
    case 'STATE_DELTA': {
      if (!s.snapshot) return void refresh();
      try {
        const next = applyPatch(s.snapshot, e.delta);
        set({ snapshot: next });
        if (next.version_id !== lastVersion) setSnapshot(next);
      } catch {
        logActivity('AG-UI', 'STATE_DELTA respins', 'reîncarc snapshotul autoritativ');
        void refresh();
      }
      logActivity('AG-UI', 'STATE_DELTA', e.delta.map((d) => `${d.op} ${d.path}`).join(', '));
      return;
    }
    case 'CUSTOM': {
      if (e.name === 'a2ui.surface') {
        const sf = toSurface(e.value);
        if (!sf) {
          logActivity('A2UI', 'suprafață respinsă', 'componentă necunoscută sau acțiuni nepermise');
          return;
        }
        const st: SurfaceState = { ...sf, data: initialData(sf) };
        const shown = s.messages.some((m) => m.surfaceId === sf.surfaceId);
        set({
          surfaces: { ...s.surfaces, [sf.surfaceId]: st },
          messages: shown ? s.messages : [...s.messages, { id: newKey(), role: 'assistant', text: '', surfaceId: sf.surfaceId }],
        });
        logActivity('A2UI', sf.component, sf.title);
      } else if (e.name === 'a2ui.delete') {
        const v = e.value as { surfaceId: string };
        const sf = s.surfaces[v.surfaceId];
        if (sf) set({ surfaces: { ...s.surfaces, [v.surfaceId]: { ...sf, closed: true } } });
        logActivity('A2UI', 'închisă', v.surfaceId);
      } else if (e.name === 'activity') {
        const a = e.value as ActivityEntry;
        const from = AGENT_LABEL[a.from] ?? a.from;
        const to = a.to in AGENT_LABEL ? AGENT_LABEL[a.to as keyof typeof AGENT_LABEL] : a.to;
        logActivity(a.protocol, a.protocol === 'MCP' ? `${from} · ${a.method}` : `${from} → ${to} · ${a.method}`, a.summary);
      } else if (e.name === 'order.updated') {
        set({ order: e.value as Order });
      } else {
        logActivity('AG-UI', `CUSTOM ${e.name}`);
      }
      return;
    }
  }
}

let running: AbortController | null = null;

export async function runAgent(opts: { message?: string; action?: { surfaceId: string; name: string; data: Record<string, unknown>; interaction_id?: string }; trigger?: 'session_start' | 'order_paid' | 'order_accepted'; orderId?: string }) {
  const s = get();
  if (!s.projectId || !s.snapshot) return;
  running?.abort();
  running = new AbortController();
  const input: RunAgentInput = {
    threadId: `thread_${s.projectId}`,
    runId: newKey(),
    state: { project_id: s.projectId, version_id: s.snapshot.version_id },
    messages: s.messages
      .filter((m) => !m.surfaceId && !m.pending && !m.error && m.text)
      .slice(-20)
      .map((m) => ({ id: m.id, role: m.role, content: m.text })),
    tools: [],
    context: [{ description: 'Pasul din aplicație', value: s.step }],
    forwardedProps: {
      project_id: s.projectId,
      expected_version_id: s.snapshot.version_id,
      selected_component_ids: s.selection,
      role: s.role,
      ...(opts.action ? { a2ui_action: { ...opts.action, expected_version_id: s.snapshot.version_id } } : {}),
      ...(opts.trigger ? { trigger: opts.trigger } : {}),
      ...(opts.orderId ? { order_id: opts.orderId } : {}),
    },
  };
  logActivity('AG-UI', 'POST /agent', opts.message ? `„${opts.message.slice(0, 60)}”` : opts.action ? `acțiune ${opts.action.name}` : opts.trigger);
  set({ busy: true });
  try {
    for await (const ev of agent.run(input, running.signal)) applyEvent(ev);
  } catch (e) {
    if ((e as Error).name !== 'AbortError') {
      console.error(e);
      applyEvent({ type: 'RUN_ERROR', message: 'Conexiunea cu asistentul s-a întrerupt. Proiectul e salvat; încearcă din nou.', code: 'STREAM' });
    }
  } finally {
    if (get().busy) set({ busy: false, runStep: null });
  }
}

export async function sendMessage(text: string) {
  const s = get();
  const t = text.trim();
  if (!t || s.busy) return;
  const chips = s.selection.map((id) => partLabel(s.snapshot, id));
  set({ messages: [...s.messages, { id: newKey(), role: 'user', text: t, chips: chips.length ? chips : undefined }] });
  await runAgent({ message: t });
}

export function setSurfaceData(surfaceId: string, patch: Record<string, unknown>) {
  const sf = get().surfaces[surfaceId];
  if (!sf) return;
  set({ surfaces: { ...get().surfaces, [surfaceId]: { ...sf, data: { ...sf.data, ...patch } } } });
}

export async function submitSurface(surfaceId: string, name: string) {
  const sf = get().surfaces[surfaceId];
  if (!sf || sf.closed || get().busy) return;
  if (!sf.actions.some((a) => a.name === name)) return;
  set({ surfaces: { ...get().surfaces, [surfaceId]: { ...sf, sent: name } } });
  // formularul de dulap apare în chat și ca mesajul clientului, ca să se vadă ce s-a cerut
  if (sf.component === 'WardrobeBrief' && name === 'submit_brief')
    set({ messages: [...get().messages, { id: newKey(), role: 'user', text: briefSummary(briefData(sf.data), get().materials) }] });
  if (sf.component === 'KitchenBrief' && name === 'submit_kitchen') {
    const k = kitchenData(sf.data);
    const plan = kitchenPlan(k);
    if (typeof plan === 'string') {
      notify(plan, 'error');
      return set({ surfaces: { ...get().surfaces, [surfaceId]: { ...sf, sent: undefined } } });
    }
    set({ messages: [...get().messages, { id: newKey(), role: 'user', text: kitchenSummary(k) }] });
  }
  if (sf.component === 'PlacePicker' && name === 'submit_place') {
    const pl = placeData(sf.data);
    if (!pl.spots.length || !pl.request) {
      notify(!pl.spots.length ? 'Alege întâi locul pe plan: clic pe un perete (sau pe mai mulți).' : 'Scrie ce pun acolo.');
      return set({ surfaces: { ...get().surfaces, [surfaceId]: { ...sf, sent: undefined } } });
    }
    set({ messages: [...get().messages, { id: newKey(), role: 'user', text: placeSummary(pl) }] });
  }
  await runAgent({ action: { surfaceId, name, data: sf.data, interaction_id: sf.interaction_id } });
}

// ---------- editări manuale (REST) ----------

export async function estimate() {
  const s = get();
  if (!s.projectId || !s.snapshot) return;
  const before = s.snapshot.estimate.status;
  try {
    if (before === 'stale' || before === 'not_calculated') set({ snapshot: { ...s.snapshot, estimate: { ...s.snapshot.estimate, status: 'calculating' } } });
    setSnapshot(await rest('POST /estimate', () => api.estimate(s.projectId!, { expected_version_id: s.snapshot!.version_id })));
  } catch (e) {
    // fără asta bara rămâne la „Recalculez prețul” după o eroare (de ex. cota de AI terminată)
    const now = get().snapshot;
    if (now?.estimate.status === 'calculating') set({ snapshot: { ...now, estimate: { ...now.estimate, status: before } } });
    handleError(e);
  }
}

export async function patchComponent(componentId: string, changes: ComponentPatch['changes'], label = 'Modificare') {
  const s = get();
  if (!s.projectId || !s.snapshot) return false;
  try {
    const snap = await rest(`PATCH /components/${componentId.split('.').pop()}`, () =>
      api.patchComponent(s.projectId!, componentId, { expected_version_id: s.snapshot!.version_id, idempotency_key: newKey(), changes }),
    );
    set({ redo: [] });
    setSnapshot(snap);
    notify(`${label}: ${versionLabel(snap)}`, 'success');
    if (capabilities.autoEstimate) void estimate();
    return true;
  } catch (e) {
    set({ preview: null });
    handleError(e, 'Modificarea nu a fost acceptată.');
    return false;
  }
}

/** Rotește corpul în jurul centrului lui, ca să nu „sară” prin cameră. */
export function rotateFurniture(f: Furniture, deg: number) {
  const d = dims(f);
  const next = f.rotation_rad[1] + (deg * Math.PI) / 180;
  const center = toWorld([d.width / 2, d.depth / 2], f.position_mm, f.rotation_rad[1]);
  const corner = toWorld([-d.width / 2, -d.depth / 2], [center[0], 0, center[1]], next);
  return patchComponent(f.id, { position_mm: [Math.round(corner[0]), 0, Math.round(corner[1])], rotation_rad: [0, next, 0] }, `${f.label ?? 'Corpul'} rotit`);
}

/** Scoate corpul din proiect. E o versiune nouă: Ctrl+Z (Anulează) îl aduce înapoi. */
export async function removeFurniture(furnitureId: string) {
  const s = get();
  const f = s.snapshot?.furniture.find((x) => x.id === furnitureId);
  if (!s.projectId || !s.snapshot || !f || !api.removeFurniture) return false;
  try {
    const snap = await rest(`POST /furniture/${furnitureId.slice(0, 8)}/remove`, () =>
      api.removeFurniture!(s.projectId!, furnitureId, { expected_version_id: s.snapshot!.version_id, idempotency_key: newKey() }),
    );
    set({ redo: [], preview: null, selection: [] });
    setSnapshot(snap);
    notify(`${f.label ?? 'Corpul'} a fost scos din proiect. Anulează (Ctrl+Z) dacă te-ai răzgândit.`, 'success');
    if (capabilities.autoEstimate) void estimate();
    return true;
  } catch (e) {
    handleError(e, 'Corpul nu a putut fi scos.');
    return false;
  }
}

export async function restore(targetVersionId: string, mode: 'undo' | 'redo' | 'pick' = 'pick') {
  const s = get();
  if (!s.projectId || !s.snapshot) return;
  const from = s.snapshot.version_id;
  try {
    const snap = await rest('POST /versions/restore', () => api.restoreVersion(s.projectId!, { expected_version_id: from, target_version_id: targetVersionId }));
    setSnapshot(snap);
    if (mode === 'undo' && from) set({ redo: [...get().redo, from] });
    else if (mode === 'redo') set({ redo: get().redo.slice(0, -1) });
    else set({ redo: [] });
    if (capabilities.autoEstimate) void estimate();
  } catch (e) {
    handleError(e);
  }
}

/** Versiunea „dinainte” a celei curente, ținând cont că un restore creează o versiune nouă. */
export function undoTarget(): string | null {
  const { versions, snapshot } = get();
  const cur = versions.find((v) => v.id === snapshot?.version_id);
  if (!cur) return null;
  const base = cur.restored_from ? versions.find((v) => v.id === cur.restored_from) : cur;
  return base?.parent_id ?? null;
}

export const undo = () => {
  const t = undoTarget();
  if (t) void restore(t, 'undo');
};
export const redo = () => {
  const r = get().redo;
  if (r.length) void restore(r[r.length - 1], 'redo');
};

// ---------- camera ----------

export async function uploadPhotos(files: File[]) {
  const pid = get().projectId;
  if (!pid || !files.length) return;
  try {
    setSnapshot(await rest(`POST /assets (${files.length})`, () => api.uploadAssets(pid, files)));
  } catch (e) {
    handleError(e, 'Pozele nu s-au încărcat.');
  }
}

export async function removePhoto(assetId: string) {
  const pid = get().projectId;
  if (!pid) return;
  try {
    setSnapshot(await rest('DELETE /assets', () => api.removeAsset(pid, assetId)));
  } catch (e) {
    handleError(e);
  }
}

export async function confirmRoom(geometry: RoomGeometry) {
  const s = get();
  if (!s.projectId) return false;
  try {
    setSnapshot(await rest('POST /room/confirm', () => api.confirmRoom(s.projectId!, { expected_version_id: s.snapshot?.version_id ?? null, geometry })));
    return true;
  } catch (e) {
    handleError(e, 'Cotele nu au fost acceptate.');
    return false;
  }
}

// ---------- ofertă și comandă ----------

export async function openOffer() {
  const s = get();
  if (!s.projectId || !s.snapshot) return;
  try {
    const q = await rest('POST /quotes', () => api.createQuote(s.projectId!, { expected_version_id: s.snapshot!.version_id }));
    set({ quote: q, step: 'oferta', selection: [] });
    void refresh();
  } catch (e) {
    handleError(e, 'Oferta nu se poate genera acum.');
  }
}

/** `variantId`: varianta de material aleasă (Economic / Standard / Premium); lipsă = oferta însăși. */
export async function acceptQuote(client: ClientDetails, variantId?: string) {
  const { quote } = get();
  if (!quote) return false;
  const id = variantId ?? quote.id;
  try {
    const o = await rest('POST /quotes/accept', () => api.acceptQuote(id, { expected_version_id: quote.version_id, client, idempotency_key: `accept_${id}` }));
    set({ order: o, step: 'comanda' });
    void refresh();
    // fără plată demo, documentația pornește la acceptare (plata o confirmă atelierul separat)
    if (!capabilities.demoPayment)
      void runAgent({ trigger: 'order_accepted', orderId: o.id }).then(() => reloadOrder());
    return true;
  } catch (e) {
    handleError(e, 'Oferta nu a putut fi acceptată.');
    return false;
  }
}

export async function payDemo() {
  const { order } = get();
  if (!order) return;
  try {
    const o = await rest('POST /orders/payment/confirm', () => api.confirmPayment(order.id, { idempotency_key: `pay_${order.id}` }));
    set({ order: o });
    await runAgent({ trigger: 'order_paid', orderId: o.id });
    set({ order: await api.getOrder(o.id) });
  } catch (e) {
    handleError(e, 'Plata nu a fost confirmată.');
  }
}

/** Pornește din nou agentul tehnic pentru documentație (după o rulare eșuată). */
export async function retryDocumentation() {
  const { order } = get();
  if (!order || get().busy) return;
  set({ order: { ...order, documentation: { ...order.documentation, status: 'running' } } });
  await runAgent({ trigger: 'order_accepted', orderId: order.id });
  await reloadOrder();
}

export async function reloadOrder() {
  const { order } = get();
  if (!order) return;
  try {
    set({ order: await api.getOrder(order.id) });
  } catch {
    /* încercăm din nou la următorul interval */
  }
}

export async function requestAccess(reason: string) {
  const pid = get().projectId;
  if (!pid) return;
  try {
    const usage = await rest('POST /ai-access-requests', () => api.requestAiAccess(pid, { reason }));
    const s = get();
    if (s.snapshot) set({ snapshot: { ...s.snapshot, ai_usage: usage } });
    notify('Cererea a ajuns la atelier.', 'success');
  } catch (e) {
    handleError(e);
  }
}
