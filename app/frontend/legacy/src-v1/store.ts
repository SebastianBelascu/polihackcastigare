import { create } from 'zustand';
import type { AgentName, ChatMessage, DesignOptions, FurnitureModule, Order, OrderStatus, Thread } from './types';
import type { A2UISurface, AgentEvent, JsonPatchOp, SharedState } from './agents/protocol';
import { HARDWARE_STOCK, MATERIALS } from './lib/catalog';
import { quote } from './lib/pricing';

export type Step = 'camera' | 'mobilier' | 'oferta' | 'comanda';
export type Role = 'client' | 'atelier';
export type Protocol = 'AG-UI' | 'A2UI' | 'A2A' | 'MCP';

export interface LogEntry {
  id: number;
  ts: number;
  agent: AgentName;
  protocol: Protocol;
  label: string;
  detail?: string;
}

export interface Photo { id: string; url: string; name: string }

export const THREAD_OF: Record<AgentName, Thread> = {
  vision: 'client', design: 'client', supply: 'client', offer: 'client', docs: 'atelier', supplier: 'atelier',
};

interface AppState extends SharedState {
  role: Role;
  step: Step;
  photos: Photo[];
  planImage: string | null;
  selectedId: string | null;
  messages: ChatMessage[];
  surfaces: Record<string, A2UISurface & { closed?: boolean }>;
  log: LogEntry[];
  busy: Record<Thread, boolean>;
  discount: number;
  orders: Order[];
  activeOrderId: string | null;
  stock: Record<string, number>;
  view: 'plan' | '3d';
  notice: string | null;

  set: (p: Partial<AppState>) => void;
  addUserMessage: (thread: Thread, text: string) => void;
  updateModule: (id: string, p: Partial<FurnitureModule>) => void;
  removeModule: (id: string) => void;
  setSurfaceData: (surfaceId: string, path: string, value: string | number) => void;
  applyEvent: (agent: AgentName, e: AgentEvent) => void;
  placeOrder: (client: Order['client']) => Order;
  setOrderStatus: (id: string, status: OrderStatus) => void;
  resetDesign: () => void;
}

const defaultOptions: DesignOptions = { material: 'pal', color: 'alb', handles: 'bara', budget: 0 };

let logId = 0;
const toolNames = new Map<string, string>();

function applyPatch(state: SharedState, ops: JsonPatchOp[]): SharedState {
  const next = structuredClone(state) as unknown as Record<string, unknown>;
  for (const op of ops) {
    const keys = op.path.split('/').slice(1);
    const last = keys.pop()!;
    let target: Record<string, unknown> | unknown[] = next;
    for (const k of keys) target = (target as Record<string, unknown>)[k] as Record<string, unknown>;
    if (Array.isArray(target)) {
      const i = last === '-' ? target.length : Number(last);
      if (op.op === 'remove') target.splice(i, 1);
      else if (op.op === 'add') target.splice(i, 0, op.value);
      else target[i] = op.value;
    } else if (op.op === 'remove') delete target[last];
    else target[last] = op.value;
  }
  return next as unknown as SharedState;
}

export const useApp = create<AppState>((set, get) => ({
  room: null,
  modules: [],
  options: defaultOptions,
  deliveryDays: null,

  role: 'client',
  step: 'camera',
  photos: [],
  planImage: null,
  selectedId: null,
  messages: [],
  surfaces: {},
  log: [],
  busy: { client: false, atelier: false },
  discount: 0,
  orders: [],
  activeOrderId: null,
  stock: { ...Object.fromEntries(MATERIALS.map((m) => [m.id, m.stockM2])), ...HARDWARE_STOCK },
  view: '3d',
  notice: null,

  set: (p) => set(p),

  addUserMessage: (thread, text) =>
    set((s) => ({ messages: [...s.messages, { id: `u${Date.now()}`, thread, role: 'user', text }] })),

  updateModule: (id, p) => set((s) => ({ modules: s.modules.map((m) => (m.id === id ? { ...m, ...p } : m)) })),

  removeModule: (id) => set((s) => ({ modules: s.modules.filter((m) => m.id !== id), selectedId: s.selectedId === id ? null : s.selectedId })),

  setSurfaceData: (surfaceId, path, value) =>
    set((s) => {
      const sf = s.surfaces[surfaceId];
      if (!sf) return {};
      return { surfaces: { ...s.surfaces, [surfaceId]: { ...sf, data: { ...sf.data, [path]: value } } } };
    }),

  applyEvent: (agent, e) => {
    const s = get();
    const thread = THREAD_OF[agent];
    const log = (protocol: Protocol, label: string, detail?: string) =>
      set((st) => ({ log: [...st.log.slice(-199), { id: ++logId, ts: Date.now(), agent, protocol, label, detail }] }));

    switch (e.type) {
      case 'RUN_STARTED':
        set({ busy: { ...s.busy, [thread]: true } });
        log('AG-UI', 'RUN_STARTED');
        break;
      case 'RUN_FINISHED':
        set({ busy: { ...get().busy, [thread]: false } });
        log('AG-UI', 'RUN_FINISHED');
        break;
      case 'RUN_ERROR':
        set({ busy: { ...s.busy, [thread]: false }, messages: [...s.messages, { id: `err${Date.now()}`, thread, role: 'agent', agent, text: e.message }] });
        log('AG-UI', 'RUN_ERROR', e.message);
        break;
      case 'TEXT_MESSAGE_START':
        set({ messages: [...s.messages, { id: e.messageId, thread, role: 'agent', agent, text: '', pending: true }] });
        break;
      case 'TEXT_MESSAGE_CONTENT':
        set({ messages: s.messages.map((m) => (m.id === e.messageId ? { ...m, text: m.text + e.delta } : m)) });
        break;
      case 'TEXT_MESSAGE_END': {
        const msg = s.messages.find((m) => m.id === e.messageId);
        set({ messages: s.messages.map((m) => (m.id === e.messageId ? { ...m, pending: false } : m)) });
        log('AG-UI', 'TEXT_MESSAGE', msg?.text.slice(0, 90));
        break;
      }
      case 'TOOL_CALL_START':
        toolNames.set(e.toolCallId, e.toolCallName);
        break;
      case 'TOOL_CALL_ARGS':
        log('MCP', `tools/call ${toolNames.get(e.toolCallId) ?? ''}`, e.delta.slice(0, 120));
        break;
      case 'TOOL_CALL_END':
        toolNames.delete(e.toolCallId);
        break;
      case 'STATE_SNAPSHOT':
        set({ ...e.snapshot });
        log('AG-UI', 'STATE_SNAPSHOT');
        break;
      case 'STATE_DELTA': {
        const shared: SharedState = { room: s.room, modules: s.modules, options: s.options, deliveryDays: s.deliveryDays };
        const next = applyPatch(shared, e.delta);
        set({ ...next, selectedId: next.modules.some((m) => m.id === s.selectedId) ? s.selectedId : null });
        log('AG-UI', 'STATE_DELTA', e.delta.map((d) => `${d.op} ${d.path}`).join(', '));
        break;
      }
      case 'CUSTOM':
        if (e.name === 'a2ui') {
          const sf = e.value;
          const exists = s.messages.some((m) => m.surfaceId === sf.surfaceId && !s.surfaces[sf.surfaceId]?.closed);
          set({
            surfaces: { ...s.surfaces, [sf.surfaceId]: sf },
            messages: exists ? s.messages : [...s.messages, { id: `sf_${sf.surfaceId}_${Date.now()}`, thread, role: 'agent', agent, text: '', surfaceId: sf.surfaceId }],
          });
          log('A2UI', `surface ${sf.surfaceId}`, `${sf.components.length} componente`);
        } else if (e.name === 'a2ui_close') {
          const sf = s.surfaces[e.value.surfaceId];
          if (sf) set({ surfaces: { ...s.surfaces, [sf.surfaceId]: { ...sf, closed: true } } });
          log('A2UI', `close ${e.value.surfaceId}`);
        } else if (e.name === 'a2a') {
          const v = e.value;
          log('A2A', `${v.from} → ${v.to} · ${v.method}`, `${v.direction === 'request' ? 'skill ' + v.skill + ': ' : ''}${v.summary}`);
        } else if (e.name === 'app') {
          const v = e.value;
          if (v.kind === 'documents') set({ orders: s.orders.map((o) => (o.id === v.orderId ? { ...o, documents: v.documents } : o)) });
          if (v.kind === 'order_status') get().setOrderStatus(v.orderId, v.status);
          if (v.kind === 'stock') {
            const stock = { ...s.stock };
            for (const [k, d] of Object.entries(v.delta)) stock[k] = (stock[k] ?? 0) + d;
            set({ stock });
          }
          log('AG-UI', `CUSTOM ${v.kind}`);
        }
        break;
    }
  },

  placeOrder: (client) => {
    const s = get();
    const q = quote(s.modules, s.options, s.discount);
    const order: Order = {
      id: `CMD-${String(1040 + s.orders.length + 1)}`,
      createdAt: Date.now(),
      client,
      modules: structuredClone(s.modules),
      options: { ...s.options },
      total: Math.round(q.total),
      deliveryDays: s.deliveryDays ?? 9,
      status: 'platita',
      documents: [],
    };
    set({ orders: [...s.orders, order], activeOrderId: order.id });
    return order;
  },

  setOrderStatus: (id, status) => set((s) => ({ orders: s.orders.map((o) => (o.id === id ? { ...o, status } : o)) })),

  resetDesign: () => set({ modules: [], selectedId: null, deliveryDays: null, options: defaultOptions, discount: 0 }),
}));

export const sharedState = (): SharedState => {
  const s = useApp.getState();
  return { room: s.room, modules: s.modules, options: s.options, deliveryDays: s.deliveryDays };
};
