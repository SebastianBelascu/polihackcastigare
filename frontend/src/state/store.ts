// Starea frontendului. Snapshotul vine de la backend și e sursa adevărului;
// restul (selecție, preview, vedere, chat) e stare locală de UI (FRONTEND.md §7).

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { A2UISurface } from '../contract/a2ui';
import type { Material, Order, ProjectSnapshot, Quote, Vec3, Version } from '../contract/snapshot';
import type { Role } from '../api/session';
import { session } from '../api/session';

export type Step = 'camera' | 'mobilier' | 'oferta' | 'comanda';
export type Protocol = 'AG-UI' | 'A2UI' | 'A2A' | 'MCP' | 'LangGraph' | 'REST';

export interface ChatMsg {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  pending?: boolean;
  error?: boolean;
  surfaceId?: string;
  chips?: string[];
}

export interface SurfaceState extends A2UISurface {
  data: Record<string, unknown>;
  closed?: boolean;
  sent?: string;
}

export interface ActivityRow {
  id: number;
  ts: number;
  protocol: Protocol;
  label: string;
  detail?: string;
}

export interface Preview {
  furnitureId: string;
  position?: Vec3;
  scale?: Vec3;
}

export interface Notice {
  id: number;
  kind: 'info' | 'error' | 'success';
  text: string;
}

export interface AppState {
  ready: boolean;
  bootError: string | null;
  projectId: string | null;
  snapshot: ProjectSnapshot | null;
  materials: Record<string, Material>;
  versions: Version[];
  role: Role;
  step: Step;

  selection: string[];
  interior: boolean;
  view: { mode: '3d' | 'front' | 'top'; nonce: number };
  preview: Preview | null;

  messages: ChatMsg[];
  surfaces: Record<string, SurfaceState>;
  activity: ActivityRow[];
  activityOpen: boolean;
  busy: boolean;
  runStep: string | null;
  notice: Notice | null;

  quote: Quote | null;
  order: Order | null;
  redo: string[];

  set: (p: Partial<AppState>) => void;
}

export const useApp = create<AppState>()(
  persist(
    (set) => ({
      ready: false,
      bootError: null,
      projectId: null,
      snapshot: null,
      materials: {},
      versions: [],
      role: session.role,
      step: 'camera',

      selection: [],
      interior: false,
      view: { mode: '3d', nonce: 0 },
      preview: null,

      messages: [],
      surfaces: {},
      activity: [],
      activityOpen: false,
      busy: false,
      runStep: null,
      notice: null,

      quote: null,
      order: null,
      redo: [],

      set: (p) => set(p),
    }),
    {
      name: 'cota.ui.v2',
      partialize: (s) => ({
        projectId: s.projectId,
        step: s.step,
        messages: s.messages.filter((m) => !m.pending).slice(-80),
        surfaces: s.surfaces,
      }),
    },
  ),
);

let activityId = 0;
export function logActivity(protocol: Protocol, label: string, detail?: string) {
  useApp.setState((s) => ({ activity: [...s.activity.slice(-299), { id: ++activityId, ts: Date.now(), protocol, label, detail }] }));
}

let noticeId = 0;
export function notify(text: string, kind: Notice['kind'] = 'info') {
  const id = ++noticeId;
  useApp.setState({ notice: { id, kind, text } });
  window.setTimeout(() => {
    if (useApp.getState().notice?.id === id) useApp.setState({ notice: null });
  }, kind === 'error' ? 7000 : 4200);
}
