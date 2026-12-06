// „Baza de date” a backendului simulat. Se păstrează în localStorage, ca un refresh să nu piardă proiectul.

import type {
  AccessRequest,
  PurchaseOrder,
  AiUsage,
  Estimate,
  Order,
  PricingAssessment,
  Quote,
  Requirements,
  Room,
  Validation,
} from '../contract/snapshot';
import type { WardrobeParams } from './engine/wardrobe';
import { AI_LIMIT, INITIAL_INVENTORY } from './engine/catalog';

export interface VersionRow {
  id: string;
  number: number;
  parent_id: string | null;
  restored_from: string | null;
  author: 'client' | 'design_agent' | 'staff' | 'system';
  description: string;
  created_at: string;
  furniture: WardrobeParams[];
}

export interface Candidate {
  furniture: WardrobeParams[];
  description: string;
  author: VersionRow['author'];
}

export interface PendingRow {
  id: string;
  kind: 'clarification' | 'confirmation' | 'budget' | 'room' | 'quota';
  surface_id: string | null;
  candidates?: Record<string, Candidate>;
}

export interface ProjectRow {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  requirements: Requirements;
  room: Room;
  furniture: WardrobeParams[];
  versions: VersionRow[];
  current_version_id: string | null;
  validation: Validation;
  estimate: Estimate;
  assessment: PricingAssessment | null;
  ai: { used: number; limit: number; request: AiUsage['access_request'] };
  pending: PendingRow | null;
  quote_id: string | null;
  order_id: string | null;
  furniture_seq: number;
}

export interface DbShape {
  projects: Record<string, ProjectRow>;
  quotes: Record<string, Quote>;
  orders: Record<string, Order & { furniture_params: WardrobeParams[] }>;
  inventory: Record<string, number>;
  reserved: Record<string, number>;
  access_requests: Record<string, AccessRequest>;
  /** comenzile la furnizor (back office) */
  purchase_orders: Record<string, PurchaseOrder>;
  /** stocul minim pe material, în plăci */
  min_stock: Record<string, number>;
  seq: number;
}

const KEY = 'cota.mockdb.v2';

function fresh(): DbShape {
  return { projects: {}, quotes: {}, orders: {}, inventory: { ...INITIAL_INVENTORY }, reserved: {}, access_requests: {}, purchase_orders: {}, min_stock: { pal_alb: 4, pal_stejar: 2, hdf_alb: 3 }, seq: 1000 };
}

function load(): DbShape {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...fresh(), ...JSON.parse(raw) };
  } catch {
    /* stare coruptă: pornim curat */
  }
  return fresh();
}

export const db: DbShape = load();

let saveTimer: number | undefined;
export function save() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(db));
    } catch {
      /* quota de localStorage depășită: mock-ul continuă în memorie */
    }
  }, 50);
}

export function resetDb() {
  localStorage.removeItem(KEY);
  Object.assign(db, fresh());
}

export const uid = (prefix: string) => `${prefix}_${(++db.seq).toString(36)}`;
export const now = () => new Date().toISOString();

export function emptyProject(id: string, description = ''): ProjectRow {
  return {
    id,
    title: 'Proiect nou',
    created_at: now(),
    updated_at: now(),
    requirements: { description, budget: null, budget_asked: false },
    room: { model_url: null, measurements_status: 'missing', reconstruction: { status: 'none', progress: null, message: null }, geometry: null, assets: [] },
    furniture: [],
    versions: [],
    current_version_id: null,
    validation: { status: 'incomplete', issues: [] },
    estimate: { status: 'incomplete', version_id: null, total_minor: null, currency: 'RON', missing: ['mobilier'] },
    assessment: null,
    ai: { used: 0, limit: AI_LIMIT, request: null },
    pending: null,
    quote_id: null,
    order_id: null,
    furniture_seq: 0,
  };
}
