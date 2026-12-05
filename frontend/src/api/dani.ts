// ADAPTORUL pentru backendul echipei (FastAPI + LangGraph + A2A, branch `backend_dani`).
//
// Implementează aceeași interfață ca mock-ul (Backend + AgentClient) și traduce în ambele sensuri:
//   - snapshotul lui (name, parameters, cameră-cutie, issues cu component_id) → contractul nostru;
//   - A2UI v0.8 (surfaceUpdate / beginRendering) → ConfirmationDialog din catalogul nostru;
//   - `CUSTOM workflow.stage` → STEP_STARTED + urma A2A pentru jurnal;
//   - răspunsul la formular → RunAgentInput.resume (LangGraph interrupt);
//   - estimarea și documentația, care la el sunt stream-uri AG-UI, nu REST simplu.
// Ce nu are rută (stoc, aprovizionare, plată demo, mutare/rotire) e ascuns din UI prin capabilities.ts.
// Diferențele sunt descrise în context/BACKEND-DANI-vs-FRONTEND.md.

import type { AgentClient, Backend, ClientDetails, ComponentPatch } from './backend';
import { ApiError, newKey } from './backend';
import { auth } from './auth';
import { session } from './session';
import { capabilities } from './capabilities';
import { readSse } from './http';
import { rectOutline } from '../lib/room';
import { briefData, briefMessage } from '../lib/brief';
import { kitchenData, kitchenMessage } from '../lib/kitchen';
import { walls as roomWalls } from '../lib/room';
import { TEMPLATES, templateOf, type FurnitureKind } from '../lib/templates';
import type { AgUiEvent, ActivityEntry, RunAgentInput } from '../contract/agui';
import type { A2UISurface } from '../contract/a2ui';
import type {
  AccessRequest,
  AccessoryRow,
  ComponentTypeRow,
  AiUsage,
  ApiErrorBody,
  Asset,
  Blocker,
  Component,
  ComponentType,
  Estimate,
  Furniture,
  FurnitureOptions,
  Material,
  PartKind,
  Order,
  OrderDocument,
  OrderStatus,
  ProjectSnapshot,
  ProjectStatus,
  Quote,
  RoomGeometry,
  RoomOpening,
  ValidationIssue,
  Vec2,
  Vec3,
  Version,
} from '../contract/snapshot';

// ====================================================================================
// formatul backendului (doar câmpurile folosite)
// ====================================================================================

interface DBudget {
  amount_minor: number | null;
  currency: 'RON';
  strict: boolean;
  includes_tax: boolean;
  includes_shipping: boolean;
  includes_installation: boolean;
}
interface DRequirements {
  description: string;
  mandatory_requirements: string[];
  flexible_preferences: string[];
  budget: DBudget;
}
interface DRoom {
  width_mm: number;
  height_mm: number;
  depth_mm: number;
  /** Planul camerei (poligon X/Z); lipsă la proiectele vechi = dreptunghi width × depth. */
  outline_mm?: Vec2[] | null;
  openings?: RoomOpening[];
  measurements_status: 'unconfirmed' | 'confirmed';
  model_url: string | null;
}
interface DParams {
  width_mm: number;
  height_mm: number;
  depth_mm: number;
  shelves: number;
  doors: number;
  drawers?: number;
  material_id: string;
  back_material_id: string;
  handle_id?: string | null;
  door_style?: FurnitureOptions['door_style'];
  door_accessory_id?: string | null;
  rounded_end?: FurnitureOptions['rounded_end'];
}
interface DComponent {
  id: string;
  type: string;
  name: string;
  outline_mm: Vec2[];
  thickness_mm: number;
  position_mm: Vec3;
  rotation_rad: Vec3;
  material_id: string | null;
  kind?: PartKind;
  catalog_ref?: string | null;
  corner_radii_mm?: number[];
}
interface DFurniture {
  id: string;
  type: string;
  name: string;
  parameters: DParams;
  position_mm: Vec3;
  rotation_rad: Vec3;
  components: DComponent[];
}
interface DIssue {
  code: string;
  message: string;
  component_id?: string | null;
  severity: 'error' | 'warning';
}
interface DEstimate {
  id?: string;
  status: string;
  version_id?: string;
  total_minor?: number | null;
  currency?: 'RON';
  demo?: boolean;
  budget_difference_minor?: number | null;
}
interface DUsage {
  used_tokens: number;
  reserved_tokens: number;
  limit_tokens: number;
  status: 'available' | 'quota_exhausted';
}
interface DInteraction {
  id: string;
  kind: string;
  candidate_id?: string;
  expected_version_id: string;
  message?: string;
}
interface DSnapshot {
  project_id: string;
  name: string;
  version_id: string;
  version_number: number;
  status: string;
  requirements: DRequirements;
  room: DRoom | null;
  furniture: DFurniture[];
  validation: { status: string; issues: DIssue[] };
  estimate: DEstimate;
  ai_usage: DUsage | null;
  pending_interaction: DInteraction | null;
}
interface DQuote {
  id: string;
  version_id: string;
  estimate_id: string;
  status: string;
  currency: 'RON';
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  specifications_snapshot: { requirements?: DRequirements; room?: DRoom | null; furniture?: DFurniture[] };
  valid_until: string;
  pdf_asset_id: string | null;
  created_at?: string;
}
interface DOrder {
  id: string;
  quote_id: string;
  status: string;
  total_minor: number;
  currency: 'RON';
  deposit_required_minor: number;
  accepted_at: string;
  version_id: string;
  // câmpuri cerute în brief (P0-3); folosite dacă apar
  project_id?: string;
  project_name?: string;
  paid_minor?: number;
  package_id?: string | null;
  package_status?: string | null;
  production_job_id?: string | null;
  client?: ClientDetails | null;
  confirmation_asset_id?: string | null;
}
interface DPackage {
  id: string;
  order_id: string;
  status: string;
  created_at: string;
  manifest: {
    blockers?: string[];
    warnings?: string[];
    explanation?: string;
    version_id?: string;
    production_authorized?: boolean;
    resolutions?: { blocker: string; note: string; resolved_by: string; resolved_at: string }[];
  };
  files: { id: string; asset_id: string; type: string; validation_status: string }[];
}
interface DVersion {
  id: string;
  version_number: number;
  parent_version_id: string | null;
  restored_from_version_id: string | null;
  source: string;
  change_description: string | null;
  created_at: string;
}
interface DMaterial {
  id: string;
  name: string;
  thickness_mm: number;
  grain_required: boolean;
  properties: { color?: string; display_name?: string; texture?: string; texture_url?: string; kind?: string; demo?: boolean; available?: boolean };
}
interface DAccessRequest {
  id: string;
  quota_id: string;
  requested_tokens: number;
  reason: string;
  status: string;
  created_at: string;
}

// ====================================================================================
// starea locală a adaptorului (ce nu ține backendul, dar UI-ul are nevoie)
// ====================================================================================

interface ProjectMeta {
  budget_asked?: boolean;
  assets?: Asset[];
  quote_id?: string;
  order_id?: string;
  /** Bugetul/cerințele de la ultimul răspuns, ca să nu le pierdem la PATCH. */
}
interface OrderMeta {
  project_id: string;
  quote_id: string;
  title?: string;
  client?: ClientDetails;
  docs_running?: boolean;
  /** Rezultatul ultimei rulări a agentului tehnic, văzut de aici (clientul nu are acces la pachet). */
  docs_result?: 'done' | 'failed';
  /** Avans înregistrat din atelier (până apare paid_minor în GET /orders). */
  paid?: boolean;
}
interface Store {
  threads: Record<string, string>;
  projects: Record<string, ProjectMeta>;
  orders: Record<string, OrderMeta>;
  quotes: Record<string, string>; // quote → project
}

const STORE_KEY = 'cota.dani.v1';
const store: Store = (() => {
  try {
    return { threads: {}, projects: {}, orders: {}, quotes: {}, ...JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') };
  } catch {
    return { threads: {}, projects: {}, orders: {}, quotes: {} };
  }
})();
const persist = () => localStorage.setItem(STORE_KEY, JSON.stringify(store));
const pmeta = (pid: string) => (store.projects[pid] ??= {});

/** Ultimul snapshot brut per proiect: editările au nevoie de parametrii corpului și de ID-urile pieselor. */
const raw = new Map<string, DSnapshot>();

// ====================================================================================
// texte în română
// ====================================================================================

const MATERIAL_NAME: Record<string, string> = {
  pal_white: 'PAL alb',
  pal_oak: 'PAL stejar natur',
  pal_dark_oak: 'PAL stejar închis',
  hdf_back: 'HDF pentru spate',
};

const AXIS: Record<string, string> = { width: 'Lățimea', height: 'Înălțimea', depth: 'Adâncimea' };

function issueText(i: DIssue): string {
  switch (i.code) {
    case 'DIMENSION_LIMIT': {
      const m = /^(\w+): ([\d.]+) mm/.exec(i.message);
      return m ? `${AXIS[m[1]] ?? 'O dimensiune'} de ${Math.round(Number(m[2]) / 10)} cm e în afara limitelor atelierului.` : 'O dimensiune e în afara limitelor atelierului.';
    }
    case 'UNSUPPORTED_ROTATION':
      return 'Corpul se poate roti doar în jurul verticalei.';
    case 'BLOCKS_DOOR':
      return 'Corpul blochează ușa camerei.';
    case 'COVERS_WINDOW':
      return 'Corpul acoperă fereastra.';
    case 'SHELF_SPAN':
      return 'Polițele sunt prea lungi fără sprijin. Micșorează lățimea sau împarte corpul.';
    case 'COMPARTMENT_HEIGHT':
      return 'Prea multe polițe pentru înălțimea asta.';
    case 'NEGATIVE_POSITION':
      return 'Corpul iese din cameră.';
    case 'ROOM_BOUNDS':
      return 'Corpul nu încape în cameră.';
    case 'DOOR_CLEARANCE':
      return 'Nu rămâne destul loc în fața ușilor ca să se deschidă.';
    case 'COLLISION':
      return 'Corpul se suprapune cu alt corp.';
    case 'UNKNOWN_MATERIAL':
      return 'Materialul nu mai e în catalog.';
    case 'MATERIAL_THICKNESS':
      return 'Grosimea materialului nu se potrivește cu piesa.';
    case 'UNKNOWN_PART':
      return 'Un accesoriu (mâner, sticlă, oglindă) nu mai e activ în catalog. Alege altul.';
    case 'CORNER_RADIUS':
      return 'Raza colțului e prea mare pentru piesa asta. Micșoreaz-o.';
    case 'INVALID_PANEL':
    case 'EMPTY_PANEL':
      return 'O piesă are dimensiuni imposibile.';
    case 'UNCONFIRMED_ROOM':
      return 'Cotele camerei nu sunt confirmate. Prețul și potrivirea rămân orientative.';
    default:
      return i.message;
  }
}

const VERSION_CONFLICT = 'Proiectul s-a schimbat între timp; am încărcat versiunea curentă.';
const DETAIL_RO: [RegExp, string][] = [
  [/project (version )?changed|candidate version mismatch|not for the current project version|stale project version|superseded or not current|no longer complete/i, VERSION_CONFLICT],
  [/selection is (missing or )?stale/i, 'Piesa selectată nu mai există. Selecteaz-o din nou.'],
  [/opening .* does not fit on its wall/i, 'O ușă sau o fereastră nu încape pe peretele ei. Micșorează lățimea sau distanța de la colț.'],
  [/opening .* refers to a wall that does not exist/i, 'O ușă sau o fereastră e pe un perete care nu mai există.'],
  [/opening .* is taller than the room/i, 'O ușă sau o fereastră e mai înaltă decât camera.'],
  [/walls cross each other/i, 'Doi pereți se intersectează. Mută colțurile.'],
  [/every wall must be at least/i, 'Un perete are sub 20 cm.'],
  [/only boards take a sheet material/i, 'Sticla, oglinzile, mânerele și aparatele nu primesc material de placă.'],
  [/door_accessory_id is required/i, 'Alege din catalog sticla sau oglinda pentru uși.'],
  [/add furniture before estimating|no physical panels/i, 'Adaugă întâi un corp de mobilier.'],
  [/confirm room measurements/i, 'Confirmă cotele camerei înainte de ofertă.'],
  [/final quotes require complete estimates/i, 'Calculează întâi prețul.'],
  [/commercial assessment requires authorized review/i, 'Estimarea are nevoie de aprobarea atelierului înainte de ofertă.'],
  [/thread already has an active execution/i, 'Asistentul lucrează deja la o cerere. Așteaptă să termine.'],
  [/resolve the existing pending workflow/i, 'Răspunde întâi la propunerea deschisă.'],
  [/resolve manufacturing blockers/i, 'Pachetul are blocaje de fabricație și nu poate fi aprobat încă.'],
  [/valid technical approval without blockers/i, 'Producția cere aprobarea tehnică, fără blocaje.'],
  [/only a package awaiting technical review can change/i, 'Pachetul a fost deja aprobat sau respins; nu se mai poate modifica.'],
  [/blocker not found in this package/i, 'Blocajul nu mai există în pachet. Reîncarcă comanda.'],
  [/project already has an order/i, 'Proiectul are deja o comandă.'],
  [/required payment has not been verified/i, 'Avansul nu e confirmat încă în contabilitate.'],
  [/requires an authorized project staff role|administrator role required/i, 'Contul tău nu are rolul necesar pentru operația asta.'],
  [/invalid or expired access token/i, 'Sesiunea a expirat. Autentifică-te din nou.'],
  [/only the project owner may accept/i, 'Doar clientul care deține proiectul poate accepta oferta.'],
  [/not a valid Romanian CUI/i, 'CUI-ul firmei nu e valid. Verifică cifrele.'],
  [/company_name is required/i, 'Completează denumirea firmei.'],
  [/requires a commercial, technical or admin role/i, 'Exportul e disponibil doar pentru personalul firmei.'],
  [/unsupported asset type/i, 'Acceptăm doar JPG, PNG, PDF sau GLB.'],
  [/maximum asset size/i, 'Fișierul e prea mare (maxim 20 MB).'],
  [/invalid image|invalid pdf|invalid binary gltf/i, 'Fișierul nu se poate citi.'],
  [/insufficient declared supplier stock/i, 'Furnizorul nu are destule plăci pe stoc pentru varianta asta.'],
  [/pricing (rules|policy|rates)|construction rules/i, 'Atelierul nu are încă prețurile și regulile configurate (rulează seed-ul în backend).'],
  [/no supported change supplied/i, 'Modificarea asta nu e suportată încă de backend.'],
  [/candidate failed feasibility validation/i, 'Varianta nu trece verificarea de fabricație.'],
  [/cannot approve your own quota request/i, 'Nu poți aproba propria cerere.'],
  [/not found/i, 'Nu am găsit ce ai cerut. Poate a fost șters sau nu ai acces.'],
];

function toRo(detail: string): string {
  for (const [re, ro] of DETAIL_RO) if (re.test(detail)) return ro;
  return detail;
}

function errorBody(status: number, j: unknown): ApiErrorBody {
  const detail = (j as { detail?: unknown } | null)?.detail;
  const code = status === 409 ? 'VERSION_CONFLICT' : status === 422 ? 'VALIDATION_FAILED' : status === 429 ? 'QUOTA_EXHAUSTED' : status === 403 ? 'FORBIDDEN' : status === 404 ? 'NOT_FOUND' : status === 401 ? 'UNAUTHORIZED' : `HTTP_${status}`;
  if (detail && typeof detail === 'object' && Array.isArray((detail as { issues?: unknown }).issues)) {
    const issues = ((detail as { issues: DIssue[] }).issues ?? []).map(mapIssue);
    const first = issues.find((i) => i.severity === 'error') ?? issues[0];
    return { code: 'VALIDATION_FAILED', message: first ? first.message : 'Varianta nu trece verificarea de fabricație.', issues };
  }
  if (Array.isArray(detail)) {
    // erorile de validare ale modelului (ex. „Value error, Opening d does not fit on its wall”)
    const msg = String((detail[0] as { msg?: unknown } | undefined)?.msg ?? '').replace(/^Value error,\s*/i, '');
    const ro = msg ? toRo(msg) : '';
    return { code: 'BAD_REQUEST', message: ro && ro !== msg ? ro : 'Cererea nu are forma așteptată de backend.' };
  }
  if (typeof detail === 'string') return { code, message: toRo(detail) };
  return { code, message: status >= 500 ? 'Serverul a avut o problemă. Încearcă din nou.' : 'Cererea nu a fost acceptată.' };
}

// ====================================================================================
// traducerea snapshotului
// ====================================================================================

const PART_NAMES: Record<string, string> = {
  left: 'Lateral stânga', right: 'Lateral dreapta', bottom: 'Baza', top: 'Blatul de sus', back: 'Spatele',
  separator: 'Separatorul sertarelor', headboard: 'Tăblia de la cap', footboard: 'Tăblia de la picioare',
  rail_left: 'Lonjeronul stâng', rail_right: 'Lonjeronul drept', rail_center: 'Lonjeronul din mijloc', modesty: 'Panoul frontal',
};
const DRAWER_PARTS: Record<string, string> = { left: 'lateral stânga', right: 'lateral dreapta', back: 'spate', bottom: 'fund' };

function componentLabel(name: string): string {
  let m = /^(door|drawer)_(\d+)_(handle|mirror)$/.exec(name);
  if (m) return `${m[3] === 'handle' ? 'Mânerul' : 'Oglinda'} ${m[1] === 'door' ? 'ușii' : 'sertarului'} ${m[2]}`;
  m = /^(shelf|door|drawer|divider)_(\d+)$/.exec(name);
  if (m) return `${{ shelf: 'Polița', door: 'Ușa', drawer: 'Sertarul', divider: 'Montantul' }[m[1]]} ${m[2]}`;
  if ((m = /^shelf_(\d+)_(\d+)$/.exec(name))) return `Polița ${m[2]}, coloana ${m[1]}`;
  if ((m = /^drawer_(\d+)_(left|right|back|bottom)$/.exec(name))) return `Sertarul ${m[1]}, ${DRAWER_PARTS[m[2]]}`;
  return PART_NAMES[name] ?? name;
}

function componentType(c: DComponent): ComponentType {
  if (c.type === 'horizontal') return c.name === 'top' ? 'top' : 'bottom';
  if (c.kind === 'appliance') return 'appliance';
  if (['side', 'back', 'shelf', 'door', 'divider', 'drawer_front', 'plinth', 'rail', 'handle', 'top', 'bottom', 'mirror', 'leg', 'countertop'].includes(c.type)) return c.type as ComponentType;
  if (c.type === 'headboard' || c.type === 'footboard') return 'back';
  return 'divider';
}

function mapFurniture(list: DFurniture[]): Furniture[] {
  const counts = new Map<string, number>();
  list.forEach((f) => counts.set(f.name, (counts.get(f.name) ?? 0) + 1));
  const seen = new Map<string, number>();
  return list.map((f) => {
    const n = (seen.get(f.name) ?? 0) + 1;
    seen.set(f.name, n);
    const label = (counts.get(f.name) ?? 0) > 1 ? `${f.name} ${n}` : f.name;
    return {
      id: f.id,
      type: f.type,
      label,
      position_mm: f.position_mm,
      rotation_rad: f.rotation_rad,
      dimensions_mm: { width: f.parameters.width_mm, height: f.parameters.height_mm, depth: f.parameters.depth_mm },
      options: {
        handle_id: f.parameters.handle_id ?? null,
        door_style: f.parameters.door_style ?? 'panel',
        door_accessory_id: f.parameters.door_accessory_id ?? null,
        rounded_end: f.parameters.rounded_end ?? null,
      },
      components: f.components.map(
        (c): Component => ({
          id: c.id,
          type: componentType(c),
          label: componentLabel(c.name),
          outline_mm: c.outline_mm,
          thickness_mm: c.thickness_mm,
          position_mm: c.position_mm,
          rotation_rad: c.rotation_rad,
          material_id: c.material_id ?? '',
          kind: c.kind ?? 'board',
          catalog_ref: c.catalog_ref ?? null,
          corner_radii_mm: c.corner_radii_mm ?? [],
        }),
      ),
    };
  });
}

function mapIssue(i: DIssue): ValidationIssue {
  return { code: i.code, severity: i.severity === 'warning' ? 'warning' : 'error', message: issueText(i), component_ids: i.component_id ? [i.component_id] : [] };
}

function mapEstimate(e: DEstimate, versionId: string, budget: DBudget): Estimate {
  const base = { currency: 'RON' as const, includes: { tax: true, shipping: false, installation: false } };
  if (!e || e.status === 'pending' || !e.id) return { ...base, status: 'not_calculated', version_id: null, total_minor: null };
  const total = e.total_minor ?? null;
  const fresh = e.version_id === versionId;
  const status = e.status === 'complete' && fresh ? 'valid' : e.status === 'complete' || e.status === 'stale' ? 'stale' : total == null ? 'incomplete' : 'preliminary';
  const diff = e.budget_difference_minor ?? null;
  return {
    ...base,
    id: e.id,
    status,
    version_id: e.version_id ?? null,
    total_minor: total,
    budget_status: budget.amount_minor == null ? 'no_budget' : diff != null && diff > 0 ? 'over' : 'within',
    over_budget_minor: diff != null && diff > 0 ? diff : null,
    delivery_days: null,
  };
}

function mapUsage(u: DUsage | null): AiUsage {
  if (!u) return { used_tokens: 0, limit_tokens: 0, status: 'available' };
  const used = u.used_tokens + u.reserved_tokens;
  const warnAt = Math.round(u.limit_tokens * 0.8);
  return { used_tokens: used, limit_tokens: u.limit_tokens, warn_at_tokens: warnAt, status: u.status === 'quota_exhausted' ? 'quota_exhausted' : used >= warnAt ? 'warning' : 'available' };
}

const PROJECT_STATUS: ProjectStatus[] = ['collecting_requirements', 'room_setup', 'design_review', 'quote_ready', 'ordered'];

function mapSnapshot(d: DSnapshot): ProjectSnapshot {
  raw.set(d.project_id, d);
  const meta = pmeta(d.project_id);
  const b = d.requirements.budget;
  const asked = !!meta.budget_asked || b.amount_minor != null;
  const geometry: RoomGeometry | null = d.room
    ? { outline_mm: d.room.outline_mm?.length ? d.room.outline_mm : rectOutline(d.room.width_mm, d.room.depth_mm), height_mm: d.room.height_mm, openings: d.room.openings ?? [] }
    : null;
  return {
    project_id: d.project_id,
    version_id: d.version_id,
    version_number: d.version_number,
    status: (PROJECT_STATUS as string[]).includes(d.status) ? (d.status as ProjectStatus) : 'design_review',
    requirements: { description: d.requirements.description, budget: asked ? { ...b } : null, budget_asked: asked },
    room: {
      model_url: d.room?.model_url ?? null,
      measurements_status: d.room ? d.room.measurements_status : 'missing',
      geometry,
      assets: meta.assets ?? [],
    },
    furniture: mapFurniture(d.furniture),
    validation: {
      status: d.validation.status === 'valid' ? 'valid' : d.validation.status === 'invalid' ? 'invalid' : 'pending',
      issues: d.validation.issues.map(mapIssue),
    },
    estimate: mapEstimate(d.estimate, d.version_id, b),
    ai_usage: mapUsage(d.ai_usage),
    pending_interaction: d.pending_interaction ? { id: d.pending_interaction.id, kind: 'confirmation', surface_id: d.pending_interaction.id } : null,
    quote_id: meta.quote_id ?? null,
    order_id: meta.order_id ?? null,
  };
}

function mapMaterial(m: DMaterial): Material {
  const p = m.properties ?? {};
  const kind = p.kind === 'back' || p.kind === 'board' || p.kind === 'metal' || p.kind === 'countertop' ? p.kind : m.thickness_mm <= 4 ? 'back' : 'board';
  return {
    id: m.id,
    code: m.name,
    name: p.display_name ?? MATERIAL_NAME[m.name] ?? m.name.replace(/_/g, ' '),
    kind,
    thickness_mm: m.thickness_mm,
    color_hex: p.color ?? '#d9d4cb',
    texture: p.texture === 'wood' || p.texture === 'flat' || p.texture === 'metal' ? p.texture : m.grain_required ? 'wood' : 'flat',
    // poza texturii din catalog (Supabase Storage); fără ea, poza locală din src/assets/textures sau textura generată
    texture_url: typeof p.texture_url === 'string' && p.texture_url ? p.texture_url : null,
    available: p.available !== false,
    demo: !!p.demo,
  };
}

const VERSION_TEXT: [RegExp, string | ((m: RegExpExecArray) => string)][] = [
  [/^Project created$/, 'Proiect creat'],
  [/^Furniture added$/, 'Corp adăugat'],
  [/^Component .* modified$/, 'Modificare din inspector'],
  [/^Room measurements updated$/, 'Cotele camerei'],
  [/^Requirements updated$/, 'Bugetul și cerințele'],
  [/^Restored version (\d+)$/, (m) => `Revenire la v${m[1]}`],
];

function mapVersions(list: DVersion[]): Version[] {
  const top = Math.max(0, ...list.map((v) => v.version_number));
  return [...list].sort((a, b) => a.version_number - b.version_number).map((v) => {
    let description = v.change_description ?? '';
    for (const [re, t] of VERSION_TEXT) {
      const m = re.exec(description);
      if (m) {
        description = typeof t === 'string' ? t : t(m);
        break;
      }
    }
    if (v.source === 'agent' && description) description = `Asistent: ${description}`;
    return {
      id: v.id,
      number: v.version_number,
      parent_id: v.parent_version_id,
      author: v.source === 'agent' ? 'design_agent' : v.source === 'user' ? 'client' : 'system',
      description: description || `Versiunea ${v.version_number}`,
      created_at: v.created_at,
      current: v.version_number === top,
      restored_from: v.restored_from_version_id,
    };
  });
}

/** Ușile, sertarele și polițele pe care le are șablonul piesei (patul și biroul n-au). */
function partCounts(f: DFurniture): string[] {
  const t = templateOf(f.type);
  const p = f.parameters;
  const n = (v: number, one: string, many: string) => `${v} ${v === 1 ? one : many}`;
  return [
    ...(t.doors[1] ? [p.doors ? n(p.doors, 'ușă', 'uși') : 'fără uși'] : []),
    ...(t.drawers[1] ? [n(p.drawers ?? 0, 'sertar', 'sertare')] : []),
    ...(t.shelves[1] ? [n(p.shelves, 'poliță', 'polițe')] : []),
  ];
}

function furnitureSummary(list: DFurniture[] | undefined, mats: Map<string, string>): string[] {
  return (list ?? []).map((f) => {
    const p = f.parameters;
    const cm = (mm: number) => Math.round(mm / 10);
    const bits = [`${cm(p.width_mm)} × ${cm(p.height_mm)} × ${cm(p.depth_mm)} cm`, ...partCounts(f)];
    const mat = mats.get(p.material_id);
    if (mat) bits.push(mat);
    return `${f.name}: ${bits.join(', ')}`;
  });
}

const QUOTE_STATUS: Record<string, Quote['status']> = { sent: 'final', draft: 'final', accepted: 'accepted', superseded: 'superseded', expired: 'expired' };

const DOC_LABEL: Record<string, [OrderDocument['type'], string, string]> = {
  bom: ['bom', 'Lista de materiale (BOM)', 'text/csv'],
  cut_list: ['cut_list', 'Lista de debitare', 'text/csv'],
  dxf: ['dxf', 'Desene DXF pentru CNC', 'application/dxf'],
  report: ['report', 'Raport tehnic preliminar', 'application/pdf'],
  nesting: ['nesting', 'Așezarea pe plăci', 'application/json'],
  assembly: ['assembly', 'Instrucțiuni de montaj', 'application/pdf'],
};

const num = (v: unknown) => (v == null ? 0 : Number(v));

function mapPartRow(r: Record<string, unknown>): ComponentTypeRow {
  return {
    id: String(r.id), key: String(r.key), name: String(r.name), role: r.role as ComponentTypeRow['role'],
    width_mm: num(r.width_mm), height_mm: num(r.height_mm), depth_mm: num(r.depth_mm),
    material_id: (r.material_id as string | null) ?? null, color_hex: (r.color_hex as string | null) ?? null,
    price_minor: r.price_minor == null ? null : Number(r.price_minor), currency: String(r.currency ?? 'RON'), active: r.active !== false,
  };
}

function mapAccessoryRow(r: Record<string, unknown>): AccessoryRow {
  const spec = (r.specifications ?? {}) as { unit?: string };
  return {
    id: String(r.id), name: String(r.name), category: (r.category as AccessoryRow['category']) ?? 'other',
    article_code: String(r.article_code ?? ''), manufacturer: r.manufacturer as string | undefined,
    price_minor: num(r.price_minor), currency: String(r.currency ?? 'RON'),
    unit: ((r.unit as string) ?? spec.unit) === 'm2' ? 'm2' : 'piece',
    visual: (r.visual ?? {}) as AccessoryRow['visual'], active: r.active !== false,
  };
}

const FILE_EXT: Record<string, string> = { 'text/csv': 'csv', 'application/dxf': 'dxf', 'application/pdf': 'pdf', 'application/json': 'json' };
const fileExtension = (mime: string) => FILE_EXT[mime] ?? 'bin';

const BLOCKER_RO: [RegExp, string][] = [
  [/hardware drilling specifications/i, 'Găurile pentru feronerie și toleranțele îmbinărilor trebuie definite de tehnician.'],
  [/demo construction rules/i, 'Regulile de construcție și adaosurile sunt de demo; le verifică un specialist.'],
];

function mapBlockers(m: DPackage['manifest']): Blocker[] {
  const one = (text: string, severity: Blocker['severity']): Blocker => {
    const r = m.resolutions?.find((x) => x.blocker === text);
    return {
      code: 'MANUFACTURING',
      message: BLOCKER_RO.find(([re]) => re.test(text))?.[1] ?? text,
      severity,
      source: text,
      ...(r && { resolved: { note: r.note, at: r.resolved_at } }),
    };
  };
  return [...(m.blockers ?? []).map((t) => one(t, 'blocking')), ...(m.warnings ?? []).map((t) => one(t, 'warning'))];
}

// ====================================================================================
// transport
// ====================================================================================

export function daniBackend(base: string): { api: Backend; agent: AgentClient } {
  const enc = encodeURIComponent;

  async function send(method: string, path: string, body?: unknown, accept = 'application/json'): Promise<Response> {
    const isForm = body instanceof FormData;
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method,
        headers: { ...(await session.headers()), ...(body !== undefined && !isForm ? { 'Content-Type': 'application/json' } : {}), Accept: accept },
        body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, { code: 'OFFLINE', message: 'Nu ajung la server. Verifică dacă backendul rulează.' });
    }
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      if (res.status === 401 && !auth.staticToken) {
        auth.signOut();
        window.dispatchEvent(new Event('cota:logout'));
      }
      throw new ApiError(res.status, errorBody(res.status, j));
    }
    return res;
  }

  async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await send(method, path, body);
    return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
  }

  // ---------- proiecte ----------

  async function project(pid: string): Promise<ProjectSnapshot> {
    return mapSnapshot(await req<DSnapshot>('GET', `/projects/${enc(pid)}`));
  }

  async function rawProject(pid: string): Promise<DSnapshot> {
    return raw.get(pid) ?? (await req<DSnapshot>('GET', `/projects/${enc(pid)}`).then((d) => (mapSnapshot(d), d)));
  }

  // ---------- thread-uri LangGraph (unul pentru chat, separate pentru estimare și documentație) ----------

  async function thread(pid: string, kind: 'chat' | 'est' | 'doc', fresh = false): Promise<string> {
    const key = `${auth.email ?? 'token'}|${pid}|${kind}`;
    if (!fresh && store.threads[key]) return store.threads[key];
    const { thread_id } = await req<{ thread_id: string }>('POST', `/projects/${enc(pid)}/threads`);
    store.threads[key] = thread_id;
    persist();
    return thread_id;
  }

  /** Rulează un stream AG-UI al backendului și dă evenimentele brute. */
  async function* stream(path: string, body: unknown, signal?: AbortSignal): AsyncGenerator<Record<string, unknown>> {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { ...(await session.headers()), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      throw new ApiError(0, { code: 'OFFLINE', message: 'Nu ajung la server. Verifică dacă backendul rulează.' });
    }
    if (!res.ok || !res.body) {
      const j = await res.json().catch(() => null);
      throw new ApiError(res.status, errorBody(res.status, j));
    }
    yield* readSse<Record<string, unknown>>(res.body);
  }

  /** Estimare sau documentație: rulează stream-ul până la capăt, întoarce ultimul snapshot sau aruncă eroarea. */
  async function drain(path: string, body: unknown): Promise<DSnapshot | null> {
    let last: DSnapshot | null = null;
    for await (const ev of stream(path, body)) {
      if (ev.type === 'STATE_SNAPSHOT') last = ev.snapshot as DSnapshot;
      if (ev.type === 'RUN_ERROR') throw new ApiError(422, runError(ev));
    }
    return last;
  }

  function runError(ev: Record<string, unknown>): ApiErrorBody {
    const code = String(ev.code ?? '');
    if (code === 'quota_exhausted') return { code: 'QUOTA_EXHAUSTED', message: 'S-a terminat cota de AI pentru proiectul ăsta. Poți cere acces suplimentar atelierului.' };
    if (code === 'workflow_failed' || !ev.message) return { code: 'WORKFLOW_FAILED', message: 'Agentul nu a putut termina. Proiectul a rămas neschimbat; încearcă din nou.' };
    return { code: code.toUpperCase(), message: toRo(String(ev.message)) };
  }

  // ---------- comenzi ----------

  let docsForbidden = false;
  async function packages(oid: string): Promise<DPackage[] | null> {
    if (docsForbidden) return null;
    try {
      return await req<DPackage[]>('GET', `/orders/${enc(oid)}/documents`);
    } catch (e) {
      // clientul nu vede documentele tehnice; nu mai întrebăm la fiecare reîncărcare
      if (e instanceof ApiError && e.status === 403) return ((docsForbidden = true), null);
      throw e;
    }
  }

  async function quotesOf(pid: string): Promise<DQuote[]> {
    const list = await req<DQuote[]>('GET', `/projects/${enc(pid)}/quotes`);
    list.forEach((q) => (store.quotes[q.id] = pid));
    persist();
    return list;
  }

  let matNames = new Map<string, string>();
  let matList: Material[] = [];

  async function mapOrder(o: DOrder): Promise<Order> {
    const meta = store.orders[o.id];
    const pid = o.project_id ?? meta?.project_id ?? '';
    const pk = await packages(o.id);
    const pkg = pk?.length ? [...pk].sort((a, b) => b.created_at.localeCompare(a.created_at))[0] : null;
    const quote = pid ? (await quotesOf(pid).catch(() => [] as DQuote[])).find((q) => q.id === o.quote_id) : undefined;
    const pkgStatus = pkg?.status ?? o.package_status ?? null;
    const produced = o.status === 'production_authorized' || !!o.production_job_id;
    const docsRunning = !!meta?.docs_running && !pkg;
    // clientul nu vede pachetul: ne bazăm pe rezultatul rulării de aici
    const docsDone = !!pkg || (pk === null && meta?.docs_result === 'done');
    const docsFailed = !pkg && !docsRunning && meta?.docs_result === 'failed';

    // pe backendul real avansul se înregistrează din atelier înainte de producție, nu înaintea documentației
    let status: OrderStatus;
    if (produced) status = 'in_production';
    else if (pkgStatus === 'approved') status = 'approved';
    else if (pkgStatus || docsDone) status = 'technical_review';
    else status = 'documentation';

    const documents: OrderDocument[] = (pkg?.files ?? []).map((f) => {
      const [type, , mime] = DOC_LABEL[f.type] ?? (['report', f.type, 'application/octet-stream'] as const);
      const name = `comanda-${o.id.slice(0, 8)}-${f.type.replace(/_/g, '-')}.${fileExtension(mime)}`;
      return { id: f.id, type, name, status: f.validation_status === 'preliminary' ? 'preliminary' : 'generated', url: `asset:${f.asset_id}`, mime, version_id: o.version_id };
    });

    return {
      id: o.id,
      project_id: pid,
      quote_id: o.quote_id,
      version_id: o.version_id,
      created_at: o.accepted_at,
      client: o.client ?? meta?.client ?? { name: 'Client', city: '—', phone: '—' },
      title: meta?.title ?? o.project_name ?? (quote ? furnitureSummary(quote.specifications_snapshot.furniture, matNames)[0]?.split(':')[0] : undefined) ?? 'Comandă',
      status,
      total_minor: o.total_minor,
      payment: {
        status: produced || (o.paid_minor != null ? o.paid_minor >= o.deposit_required_minor : !!meta?.paid || o.deposit_required_minor === 0) ? 'confirmed' : 'pending',
        demo: capabilities.demoPayment,
        deposit_minor: o.deposit_required_minor,
      },
      documentation: {
        status: pkg ? (pkg.status === 'approved' ? 'approved' : 'preliminary') : docsRunning ? 'running' : docsDone ? 'preliminary' : docsFailed ? 'failed' : 'not_started',
        documents,
        blockers: pkg ? mapBlockers(pkg.manifest) : [],
        explanation: pkg?.manifest.explanation ?? null,
        operations: [],
      },
      materials: [],
      procurement: null,
      production_authorized: produced,
      furniture: quote?.specifications_snapshot.furniture ? mapFurniture(quote.specifications_snapshot.furniture) : undefined,
      confirmation: o.confirmation_asset_id
        ? { id: o.confirmation_asset_id, type: 'report', name: `confirmare-comanda-${o.id.slice(0, 8)}.pdf`, status: 'generated', url: `asset:${o.confirmation_asset_id}`, mime: 'application/pdf', version_id: o.version_id }
        : null,
    };
  }

  async function getOrder(oid: string): Promise<Order> {
    return mapOrder(await req<DOrder>('GET', `/orders/${enc(oid)}`));
  }

  async function latestPackage(oid: string): Promise<DPackage> {
    const pk = (await packages(oid)) ?? [];
    const pkg = [...pk].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    if (!pkg) throw new ApiError(422, { code: 'NO_PACKAGE', message: 'Documentația nu e generată încă.' });
    return pkg;
  }

  function mapQuote(q: DQuote, pid: string): Quote {
    const furniture = furnitureSummary(q.specifications_snapshot.furniture, matNames);
    return {
      id: q.id,
      project_id: pid,
      version_id: q.version_id,
      status: QUOTE_STATUS[q.status] ?? 'final',
      lines: [{ label: 'Mobilier la comandă', detail: 'Materiale, debitare, cant și manoperă, conform specificațiilor confirmate', amount_minor: q.subtotal_minor }],
      services: { included: ['Proiectare și documentație tehnică', 'Debitare și cant'], excluded: ['Transportul și montajul se stabilesc separat'] },
      subtotal_minor: q.subtotal_minor,
      tax_minor: q.tax_minor,
      tax_label: 'TVA',
      total_minor: q.total_minor,
      currency: q.currency,
      valid_until: q.valid_until,
      delivery_days: null,
      furniture_summary: furniture,
      pdf_url: q.pdf_asset_id ? `asset:${q.pdf_asset_id}` : null,
    };
  }

  // ---------- cereri de acces AI ----------

  let projectsCache: { at: number; ids: string[] } | null = null;
  async function projectIds(): Promise<string[]> {
    if (projectsCache && Date.now() - projectsCache.at < 15000) return projectsCache.ids;
    const list = await req<{ id: string }[]>('GET', '/projects');
    projectsCache = { at: Date.now(), ids: list.map((p) => p.id) };
    return projectsCache.ids;
  }

  const requestProject = new Map<string, string>();

  async function accessRequests(pid: string): Promise<AccessRequest[]> {
    const list = await req<DAccessRequest[]>('GET', `/projects/${enc(pid)}/ai-access-requests`);
    if (!list.length) return [];
    const usage = mapUsage(await req<DUsage | null>('GET', `/projects/${enc(pid)}/ai-usage`).catch(() => null));
    return list.map((r) => {
      requestProject.set(r.id, pid);
      return {
        id: r.id,
        project_id: pid,
        reason: r.reason || 'Fără motiv',
        status: r.status === 'approved' ? 'approved' : r.status === 'rejected' ? 'rejected' : 'pending',
        created_at: r.created_at,
        used_tokens: usage.used_tokens,
        limit_tokens: usage.limit_tokens,
      };
    });
  }

  // ====================================================================================
  // REST
  // ====================================================================================

  const api: Backend = {
    async listProjects() {
      const list = await req<{ id: string; name: string; status: string; updated_at: string }[]>('GET', '/projects');
      return list.map((p) => ({ project_id: p.id, title: p.name, status: (PROJECT_STATUS as string[]).includes(p.status) ? (p.status as ProjectStatus) : 'design_review', updated_at: p.updated_at }));
    },

    async createProject(b) {
      const name = `Proiect ${new Date().toLocaleDateString('ro-RO')}`;
      return mapSnapshot(await req<DSnapshot>('POST', '/projects', { name, requirements: { description: b.description ?? '' } }));
    },

    getProject: project,

    async uploadAssets(pid, files) {
      const meta = pmeta(pid);
      for (const f of files) {
        const fd = new FormData();
        fd.append('file', f, f.name);
        const r = await req<{ asset_id: string }>('POST', `/projects/${enc(pid)}/assets`, fd);
        meta.assets = [...(meta.assets ?? []), { id: r.asset_id, kind: f.type === 'application/pdf' ? 'plan' : 'photo', name: f.name, url: null, status: 'uploaded' }];
      }
      persist();
      return project(pid);
    },

    async removeAsset(pid, assetId) {
      // fără DELETE în backend: îl scoatem doar din lista locală
      const meta = pmeta(pid);
      meta.assets = (meta.assets ?? []).filter((a) => a.id !== assetId);
      persist();
      return project(pid);
    },

    async confirmRoom(pid, b) {
      const version = b.expected_version_id ?? (await rawProject(pid)).version_id;
      const openings = b.geometry.openings.map(({ id, type, wall_index, offset_mm, width_mm, height_mm, sill_mm }) => ({
        id, type, wall_index, offset_mm: Math.round(offset_mm), width_mm: Math.round(width_mm), height_mm: Math.round(height_mm),
        ...(sill_mm != null ? { sill_mm: Math.round(sill_mm) } : {}),
      }));
      return mapSnapshot(
        await req<DSnapshot>('POST', `/projects/${enc(pid)}/room/confirm`, {
          expected_version_id: version,
          idempotency_key: newKey(),
          room: { outline_mm: b.geometry.outline_mm.map(([x, z]) => [Math.round(x), Math.round(z)]), openings, height_mm: b.geometry.height_mm, measurements_status: 'confirmed' },
        }),
      );
    },

    async patchComponent(pid, id, body: ComponentPatch) {
      const d = await rawProject(pid);
      const f = d.furniture.find((x) => x.id === id || x.components.some((c) => c.id === id));
      if (!f || !f.components.length) throw new ApiError(409, { code: 'VERSION_CONFLICT', message: 'Piesa selectată nu mai există. Selecteaz-o din nou.' });
      const isFurniture = f.id === id;
      const target = isFurniture ? (f.components.find((c) => (c.kind ?? 'board') === 'board') ?? f.components[0]).id : id;
      const ch = body.changes;
      const edit: Record<string, unknown> = { expected_version_id: body.expected_version_id ?? d.version_id, idempotency_key: body.idempotency_key };

      if (ch.width_mm != null || ch.height_mm != null || ch.depth_mm != null) {
        edit.furniture_parameters = { ...f.parameters, ...(ch.width_mm != null && { width_mm: ch.width_mm }), ...(ch.height_mm != null && { height_mm: ch.height_mm }), ...(ch.depth_mm != null && { depth_mm: ch.depth_mm }) };
      } else if (ch.options) {
        // finisajele țin de corp: se regenerează cu ele (uși de sticlă, mânere, colț rotunjit)
        edit.furniture_parameters = { ...f.parameters, ...ch.options };
      } else if (ch.material_id) {
        if (isFurniture) edit.furniture_parameters = { ...f.parameters, material_id: ch.material_id };
        else edit.material_id = ch.material_id;
      } else if (ch.position_mm || ch.rotation_rad) {
        if ((ch.position_mm && !capabilities.move) || (ch.rotation_rad && !capabilities.rotate))
          throw new ApiError(501, { code: 'NOT_SUPPORTED', message: 'Backendul nu poate muta sau roti corpul încă.' });
        if (ch.position_mm) edit.position_mm = ch.position_mm;
        if (ch.rotation_rad) edit.rotation_rad = ch.rotation_rad;
      } else throw new ApiError(422, { code: 'NOT_SUPPORTED', message: 'Modificarea asta nu e suportată încă de backend.' });

      return mapSnapshot(await req<DSnapshot>('PATCH', `/projects/${enc(pid)}/components/${enc(target)}`, edit));
    },

    async listVersions(pid) {
      return mapVersions(await req<DVersion[]>('GET', `/projects/${enc(pid)}/versions`));
    },

    async restoreVersion(pid, b) {
      const version = b.expected_version_id ?? (await rawProject(pid)).version_id;
      return mapSnapshot(await req<DSnapshot>('POST', `/projects/${enc(pid)}/versions/restore`, { expected_version_id: version, target_version_id: b.target_version_id, idempotency_key: newKey() }));
    },

    async estimate(pid, b) {
      const version = b.expected_version_id ?? (await rawProject(pid)).version_id;
      const run = async (fresh: boolean) => drain(`/projects/${enc(pid)}/estimate`, { expected_version_id: version, idempotency_key: newKey(), thread_id: await thread(pid, 'est', fresh) });
      let snap: DSnapshot | null;
      try {
        snap = await run(false);
      } catch (e) {
        // thread de la alt cont sau rămas blocat: încercăm o dată cu unul nou
        if (!(e instanceof ApiError && (e.status === 404 || (e.status === 409 && /pending|active/i.test(e.body.message + ''))))) throw e;
        snap = await run(true);
      }
      return snap ? mapSnapshot(snap) : project(pid);
    },

    async createQuote(pid, b) {
      let d = await req<DSnapshot>('GET', `/projects/${enc(pid)}`);
      mapSnapshot(d);
      if (b.expected_version_id && d.version_id !== b.expected_version_id) throw new ApiError(409, { code: 'VERSION_CONFLICT', message: VERSION_CONFLICT });
      if (d.estimate.status !== 'complete' || d.estimate.version_id !== d.version_id) {
        await api.estimate(pid, { expected_version_id: d.version_id });
        d = raw.get(pid)!;
      }
      if (!d.estimate.id) throw new ApiError(422, { code: 'NO_ESTIMATE', message: 'Calculează întâi prețul.' });
      const q = await req<DQuote>('POST', `/projects/${enc(pid)}/quotes`, { expected_version_id: d.version_id, idempotency_key: newKey(), estimate_id: d.estimate.id });
      store.quotes[q.id] = pid;
      pmeta(pid).quote_id = q.id;
      persist();
      return mapQuote(q, pid);
    },

    async getQuote(qid) {
      const pid = store.quotes[qid];
      if (!pid) throw new ApiError(404, { code: 'NOT_FOUND', message: 'Oferta nu mai e disponibilă.' });
      const q = (await quotesOf(pid)).find((x) => x.id === qid);
      if (!q) throw new ApiError(404, { code: 'NOT_FOUND', message: 'Oferta nu mai e disponibilă.' });
      return mapQuote(q, pid);
    },

    async acceptQuote(qid, b) {
      // câmpurile goale nu se trimit: backendul le validează doar când există
      const client = Object.fromEntries(Object.entries(b.client).filter(([, v]) => typeof v === 'string' && v.trim() !== '').map(([k, v]) => [k, (v as string).trim()]));
      const o = await req<DOrder>('POST', `/quotes/${enc(qid)}/accept`, { idempotency_key: b.idempotency_key.length >= 8 ? b.idempotency_key : `accept_${qid}`, accepted: true, client });
      const pid = store.quotes[qid] ?? '';
      const d = raw.get(pid);
      store.orders[o.id] = { project_id: pid, quote_id: qid, client: b.client, title: d?.furniture.map((f) => f.name).join(', ') || d?.name || 'Comandă' };
      if (pid) {
        pmeta(pid).order_id = o.id;
        delete pmeta(pid).quote_id;
      }
      persist();
      return mapOrder(o);
    },

    async confirmPayment() {
      throw new ApiError(501, { code: 'NOT_SUPPORTED', message: 'Plata o înregistrează atelierul, după ce banii ajung în cont.' });
    },

    async getAiUsage(pid) {
      return mapUsage(await req<DUsage | null>('GET', `/projects/${enc(pid)}/ai-usage`));
    },

    async requestAiAccess(pid, b) {
      const r = await req<DAccessRequest>('POST', `/projects/${enc(pid)}/ai-access-requests`, { requested_tokens: 200000, reason: b.reason || 'Vreau să termin proiectul' });
      const usage = await api.getAiUsage(pid);
      return { ...usage, access_request: { id: r.id, status: 'pending', reason: r.reason } };
    },

    getOrder,

    async getOrderDocuments(oid) {
      return (await getOrder(oid)).documentation.documents;
    },

    async getMaterials() {
      const list = (await req<DMaterial[]>('GET', '/materials')).map(mapMaterial);
      matNames = new Map(list.map((m) => [m.id, m.name]));
      matList = list;
      return list;
    },

    async catalogParts() {
      const r = await req<{ component_types: Record<string, unknown>[]; accessories: Record<string, unknown>[] }>('GET', '/catalog/parts');
      return { component_types: r.component_types.map(mapPartRow), accessories: r.accessories.map(mapAccessoryRow) };
    },

    async adminCatalog(resource) {
      const rows = await req<Record<string, unknown>[]>('GET', `/admin/catalog/${resource}`);
      return resource === 'component_types' ? rows.map(mapPartRow) : rows.map(mapAccessoryRow);
    },

    async saveCatalogRow(resource, id, body) {
      if (id) await req('PATCH', `/admin/catalog/${resource}/${enc(id)}`, body);
      else await req('POST', `/admin/catalog/${resource}`, body);
    },

    async exportOrdersCsv() {
      const res = await send('GET', '/accounting/orders.csv', undefined, 'text/csv');
      return res.blob();
    },

    async download(doc) {
      const assetId = doc.url.replace(/^asset:/, '');
      const { url } = await req<{ url: string }>('GET', `/assets/${enc(assetId)}/download`);
      const res = await fetch(url);
      if (!res.ok) throw new ApiError(res.status, { code: `HTTP_${res.status}`, message: 'Documentul nu poate fi descărcat.' });
      return res.blob();
    },

    async listOrders() {
      let list: DOrder[] | null = null;
      try {
        list = await req<DOrder[]>('GET', '/orders');
      } catch (e) {
        if (!(e instanceof ApiError && (e.status === 404 || e.status === 405))) throw e;
      }
      if (list) {
        list.forEach((o) => {
          if (o.project_id && !store.orders[o.id]) store.orders[o.id] = { project_id: o.project_id, quote_id: o.quote_id, title: o.project_name };
        });
        return Promise.all(list.map(mapOrder));
      }
      // fără GET /orders (punctul P0-3 din brief): comenzile știute în browserul ăsta
      const ids = Object.keys(store.orders);
      const orders = await Promise.all(ids.map((id) => getOrder(id).catch(() => null)));
      return orders.filter((o): o is Order => !!o).sort((a, b) => b.created_at.localeCompare(a.created_at));
    },

    async getInventory() {
      return [];
    },

    async decideProcurement() {
      throw new ApiError(501, { code: 'NOT_SUPPORTED', message: 'Aprovizionarea nu există încă în backend.' });
    },

    async technicalReview(oid, b) {
      const pkg = await latestPackage(oid);
      await req('POST', `/documentation/${enc(pkg.id)}/review`, { decision: b.decision === 'approve' ? 'approved' : 'rejected', comments: b.note ?? '' });
      return getOrder(oid);
    },

    async resolveBlocker(oid, b) {
      const pkg = await latestPackage(oid);
      await req('POST', `/documentation/${enc(pkg.id)}/blockers/resolve`, { blocker: b.blocker, note: b.note });
      return getOrder(oid);
    },

    async releaseProduction(oid) {
      const pkg = await latestPackage(oid);
      await req('POST', `/documentation/${enc(pkg.id)}/release`, { authorized: true });
      return getOrder(oid);
    },

    async listAccessRequests() {
      const ids = await projectIds();
      const all = await Promise.all(ids.map((pid) => accessRequests(pid).catch(() => [] as AccessRequest[])));
      return all.flat().sort((a, b) => b.created_at.localeCompare(a.created_at));
    },

    async recordPayment(oid, b) {
      const o = await req<DOrder>('GET', `/orders/${enc(oid)}`);
      const pid = o.project_id ?? store.orders[oid]?.project_id;
      if (!pid) throw new ApiError(422, { code: 'NO_PROJECT', message: 'Nu știu proiectul comenzii; reîncarcă lista.' });
      const fd = new FormData();
      fd.append('file', b.evidence, b.evidence.name);
      const asset = await req<{ asset_id: string }>('POST', `/projects/${enc(pid)}/assets`, fd);
      await req('POST', `/orders/${enc(oid)}/accounting/payments`, { verified: true, bank_reference: b.bank_reference, amount_minor: b.amount_minor ?? Math.max(1, o.deposit_required_minor), evidence_asset_id: asset.asset_id });
      (store.orders[oid] ??= { project_id: pid, quote_id: o.quote_id }).paid = true;
      persist();
      return getOrder(oid);
    },

    async decideAccessRequest(rid, b) {
      const r = await req<DAccessRequest>('POST', `/ai-access-requests/${enc(rid)}/review`, { decision: b.decision === 'approve' ? 'approved' : 'rejected', comments: '' });
      const pid = requestProject.get(rid) ?? '';
      return { id: r.id, project_id: pid, reason: r.reason, status: r.status === 'approved' ? 'approved' : r.status === 'rejected' ? 'rejected' : 'pending', created_at: r.created_at, used_tokens: 0, limit_tokens: 0 };
    },
  };

  // ====================================================================================
  // AG-UI: traducerea rulărilor
  // ====================================================================================

  /** Interacțiunile LangGraph deschise: id → versiunea la care s-au creat și thread-ul lor. */
  const interrupts = new Map<string, { version: string; threadId: string; pid: string }>();

  const NODE_AGENT: Record<string, ['design' | 'pricing' | 'execution', string]> = {
    design: ['design', 'Cererea clientului, cu selecția și istoricul conversației'],
    pricing: ['pricing', 'Sumarul pieselor și regulile de preț, pentru estimarea manoperei'],
    documentation: ['execution', 'Comanda acceptată, pentru documentația de fabricație'],
  };
  const NEXT: Record<string, string> = { design: 'approve', approve: 'apply', prepare: 'pricing', pricing: 'price', apply: 'prepare' };
  const FIRST: Record<string, string> = { design: 'design', estimate: 'prepare', documentation: 'documentation' };

  const activity = (value: ActivityEntry): AgUiEvent => ({ type: 'CUSTOM', name: 'activity', value });
  const step = (stepName: string): AgUiEvent => ({ type: 'STEP_STARTED', stepName });
  const say = (text: string): AgUiEvent[] => {
    const messageId = newKey();
    return [
      { type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId, delta: text },
      { type: 'TEXT_MESSAGE_END', messageId },
    ];
  };
  const surface = (sf: A2UISurface): AgUiEvent => ({ type: 'CUSTOM', name: 'a2ui.surface', value: sf });
  const closeSurface = (surfaceId: string): AgUiEvent => ({ type: 'CUSTOM', name: 'a2ui.delete', value: { surfaceId } });

  function quotaSurface(pid: string): A2UISurface {
    const u = raw.get(pid)?.ai_usage;
    return {
      surfaceId: `quota_${newKey()}`,
      component: 'QuotaNotice',
      agent: 'design',
      title: 'Cota de AI s-a terminat',
      props: { used_tokens: u ? u.used_tokens + u.reserved_tokens : 0, limit_tokens: u?.limit_tokens ?? 0, request_status: 'none' },
      actions: [{ name: 'request_access', label: 'Solicită acces suplimentar', primary: true }],
    };
  }

  const ADD_FURNITURE = /^adaugă (o piesă de )?mobil(ier|ă)\.?$/i;
  const ADD_KITCHEN = /^adaugă (o )?bucătărie\.?$/i;
  const KITCHEN = /bucătări|bucatari|kitchen/i;

  /** Formularul de bucătărie (KitchenBrief): peretele, lungimea, aparatele, finisajele din catalog. */
  async function* kitchenSurface(pid: string, note: string): AsyncGenerator<AgUiEvent> {
    if (!matList.length) await api.getMaterials();
    const d = raw.get(pid) ?? (await rawProject(pid));
    const boards = matList.filter((m) => m.kind === 'board' && m.available);
    const worktops = matList.filter((m) => m.kind === 'countertop' && m.available);
    const backs = matList.filter((m) => m.kind === 'back' && m.available);
    if (!boards.length || !worktops.length) return;
    const parts = await api.catalogParts!().catch(() => ({ component_types: [], accessories: [] }));
    const outline = d.room?.outline_mm?.length ? d.room.outline_mm : d.room ? rectOutline(d.room.width_mm, d.room.depth_mm) : null;
    const ws = outline ? roomWalls(outline) : [];
    // implicit pe cel mai lung perete fără ușă
    const doorWalls = new Set((d.room?.openings ?? []).filter((o) => o.type === 'door').map((o) => o.wall_index));
    const best = [...ws].sort((a, b) => Number(doorWalls.has(a.index)) - Number(doorWalls.has(b.index)) || b.length - a.length)[0];
    const prev = openBrief.get(pid);
    if (prev) yield closeSurface(prev);
    const surfaceId = `kitchen_${newKey()}`;
    openBrief.set(pid, surfaceId);
    const active = parts.accessories.filter((a) => a.active);
    yield surface({
      surfaceId,
      component: 'KitchenBrief',
      agent: 'design',
      title: 'Bucătăria ta',
      props: {
        note,
        walls: ws.map((w) => ({ index: w.index, length_mm: Math.round(w.length), label: `Peretele ${w.index + 1} · ${Math.round(w.length / 10)} cm${doorWalls.has(w.index) ? ' · are ușă' : ''}` })),
        wall_index: best?.index ?? 0,
        length_mm: Math.max(900, Math.min(3600, Math.round(best ? best.length - 100 : 2400))),
        height_mm: Math.min(2200, d.room ? d.room.height_mm - 100 : 2200),
        appliances: { fridge: true, oven: true, hob: true, sink: true, dishwasher: true, hood: true },
        material_id: (boards.find((m) => m.code === 'pal_white') ?? boards[0]).id,
        back_material_id: backs[0]?.id ?? null,
        body_options: boards.map((m) => ({ material_id: m.id, name: m.name, note: m.note })),
        worktop_material_id: worktops[0].id,
        worktop_options: worktops.map((m) => ({ material_id: m.id, name: m.name, note: m.note })),
        handle_id: active.find((a) => a.category === 'handle')?.id ?? null,
        handle_options: active.filter((a) => a.category === 'handle').map((a) => ({ id: a.id, name: a.name, price_minor: a.price_minor })),
        door_accessory_id: null,
        door_options: active.filter((a) => a.category === 'glass_door' || a.category === 'mirror').map((a) => ({ id: a.id, name: a.name, style: a.category === 'mirror' ? 'mirror' : 'glass', price_minor: a.price_minor })),
        rounded_end: null,
      },
      actions: [
        { name: 'submit_kitchen', label: 'Propune bucătăria', primary: true },
        { name: 'skip', label: 'Scriu eu' },
      ],
    });
  }

  /** Formularul de mobilier nou (WardrobeBrief): tipul, cotele potrivite camerei, materialele din catalog. */
  const openBrief = new Map<string, string>();
  async function* briefSurface(pid: string, note: string, type: FurnitureKind = 'wardrobe'): AsyncGenerator<AgUiEvent> {
    const tpl = TEMPLATES[type];
    if (!matList.length) await api.getMaterials();
    const d = raw.get(pid) ?? (await rawProject(pid));
    const boards = matList.filter((m) => m.kind === 'board' && m.available);
    const backs = matList.filter((m) => m.kind === 'back' && m.available);
    if (!boards.length) return;
    const room = d.room;
    const prev = openBrief.get(pid);
    if (prev) yield closeSurface(prev);
    const surfaceId = `brief_${newKey()}`;
    openBrief.set(pid, surfaceId);
    yield surface({
      surfaceId,
      component: 'WardrobeBrief',
      agent: 'design',
      title: d.furniture.length ? 'Ce mai adaugi în cameră?' : 'Mobilierul tău',
      props: {
        note,
        type,
        room: room ? { width_mm: room.width_mm, height_mm: room.height_mm, depth_mm: room.depth_mm } : null,
        width_mm: Math.min(tpl.defaults.width_mm, room ? room.width_mm : Infinity),
        height_mm: Math.min(tpl.defaults.height_mm, room ? room.height_mm - 100 : Infinity),
        depth_mm: tpl.defaults.depth_mm,
        doors: tpl.defaults.doors,
        drawers: tpl.defaults.drawers,
        shelves: tpl.defaults.shelves,
        material_id: (boards.find((m) => m.code === 'pal_white') ?? boards[0]).id,
        back_material_id: backs[0]?.id ?? null,
        body_options: boards.map((m) => ({ material_id: m.id, name: m.name, note: m.note })),
        back_options: backs.map((m) => ({ material_id: m.id, name: m.name })),
        door_choices: [1, 2, 3, 4],
        max_shelves: 8,
      },
      actions: [
        { name: 'submit_brief', label: 'Propune piesa', primary: true },
        { name: 'skip', label: 'Scriu eu' },
      ],
    });
  }

  /** Ce s-ar schimba dacă se aplică propunerea (din candidatul salvat de backend). */
  async function describeCandidate(pid: string, candidateId: string): Promise<{ changes: string[]; preview: Furniture[] }> {
    try {
      const c = await req<{ snapshot: { furniture: DFurniture[]; room: DRoom | null } }>('GET', `/projects/${enc(pid)}/candidates/${enc(candidateId)}`);
      const before = raw.get(pid)?.furniture ?? [];
      const cm = (mm: number) => `${Math.round(mm / 10)} cm`;
      const out: string[] = [];
      const touched: DFurniture[] = [];
      for (const f of c.snapshot.furniture) {
        const prev = before.find((x) => x.id === f.id);
        if (!prev || JSON.stringify(prev.parameters) !== JSON.stringify(f.parameters) || JSON.stringify(prev.components) !== JSON.stringify(f.components) || JSON.stringify(prev.position_mm) !== JSON.stringify(f.position_mm)) touched.push(f);
        const old = before.find((x) => x.id === f.id);
        const p = f.parameters;
        if (!old) {
          out.push(`Piesă nouă: ${[`${f.name}, ${cm(p.width_mm)} × ${cm(p.height_mm)} × ${cm(p.depth_mm)}`, ...partCounts(f), ...(matNames.get(p.material_id) ? [matNames.get(p.material_id)] : [])].join(', ')}`);
          continue;
        }
        const o = old.parameters;
        if (o.width_mm !== p.width_mm) out.push(`Lățime: ${cm(o.width_mm)} → ${cm(p.width_mm)}`);
        if (o.height_mm !== p.height_mm) out.push(`Înălțime: ${cm(o.height_mm)} → ${cm(p.height_mm)}`);
        if (o.depth_mm !== p.depth_mm) out.push(`Adâncime: ${cm(o.depth_mm)} → ${cm(p.depth_mm)}`);
        if (o.shelves !== p.shelves) out.push(`Polițe: ${o.shelves} → ${p.shelves}`);
        if (o.doors !== p.doors) out.push(`Uși: ${o.doors} → ${p.doors}`);
        if ((o.drawers ?? 0) !== (p.drawers ?? 0)) out.push(`Sertare: ${o.drawers ?? 0} → ${p.drawers ?? 0}`);
        if (o.material_id !== p.material_id) out.push(`Material: ${matNames.get(o.material_id) ?? 'altul'} → ${matNames.get(p.material_id) ?? 'altul'}`);
        // mutare: poziția e colțul stânga-spate al corpului, față de peretele din stânga și cel din spate
        if (old.position_mm[0] !== f.position_mm[0]) out.push(`Mutat: ${cm(old.position_mm[0])} → ${cm(f.position_mm[0])} de la peretele din stânga`);
        if (old.position_mm[2] !== f.position_mm[2]) out.push(`Mutat: ${cm(old.position_mm[2])} → ${cm(f.position_mm[2])} de la peretele din spate`);
        const recolored = f.components.filter((x) => old.components.find((y) => y.id === x.id && y.material_id !== x.material_id)).length;
        if (recolored && o.material_id === p.material_id) out.push(`Material schimbat la ${recolored} ${recolored === 1 ? 'piesă' : 'piese'}`);
      }
      for (const old of before) if (!c.snapshot.furniture.some((f) => f.id === old.id)) out.push(`Scoate ${old.name}`);
      return { changes: out, preview: mapFurniture(touched) };
    } catch {
      return { changes: [], preview: [] };
    }
  }

  const lastAgentText = new Map<string, string>();

  /** Traduce un stream al backendului în evenimentele frontendului. */
  async function* translate(events: AsyncIterable<Record<string, unknown>>, ctx: { pid: string; action: string; threadId: string; quiet?: boolean; kitchen?: boolean }): AsyncGenerator<AgUiEvent> {
    const comps = new Map<string, Record<string, unknown>>();
    let pendingSurface: { id: string; message: string; labels: Record<string, string> } | null = null;
    let lastText = '';
    let finished: Record<string, unknown> | null = null;
    let current = ctx.action === 'resume' ? 'apply' : 'authorize';
    const startVersion = raw.get(ctx.pid)?.version_id;

    for await (const ev of events) {
      switch (ev.type) {
        case 'RUN_STARTED':
          if (!ctx.quiet) yield { type: 'RUN_STARTED', threadId: String(ev.threadId ?? ''), runId: String(ev.runId ?? '') };
          if (!ctx.quiet) yield step(current);
          break;
        case 'STATE_SNAPSHOT':
          yield { type: 'STATE_SNAPSHOT', snapshot: mapSnapshot(ev.snapshot as DSnapshot) };
          break;
        case 'STATE_DELTA':
          break; // urmează oricum snapshotul complet
        case 'CUSTOM': {
          if (ctx.quiet) break;
          if (ev.name === 'workflow.stage') {
            const stage = String((ev.value as { stage?: string })?.stage ?? '');
            const agent = NODE_AGENT[stage];
            if (agent) yield activity({ protocol: 'A2A', from: agent[0], to: 'langgraph', method: 'tasks/get', summary: 'Rezultat structurat primit și validat', direction: 'response' });
            const next = stage === 'authorize' ? FIRST[ctx.action] : NEXT[stage];
            if (next) {
              current = next;
              yield step(next);
              const nextAgent = NODE_AGENT[next];
              if (nextAgent) yield activity({ protocol: 'A2A', from: 'langgraph', to: nextAgent[0], method: 'message/send', summary: nextAgent[1], direction: 'request' });
            }
          } else if (ev.name === 'a2ui') {
            const v = ev.value as { surfaceUpdate?: { surfaceId: string; components: { id: string; component: Record<string, unknown> }[] }; beginRendering?: { surfaceId: string } };
            if (v.surfaceUpdate) v.surfaceUpdate.components.forEach((c) => comps.set(c.id, c.component));
            if (v.beginRendering) {
              const text = (id: string) => ((comps.get(id)?.Text as { text?: { literalString?: string } } | undefined)?.text?.literalString ?? '');
              pendingSurface = { id: v.beginRendering.surfaceId, message: text('message'), labels: { confirm: text('approve_label') || 'Confirmă modificarea', cancel: text('reject_label') || 'Respinge' } };
            }
          }
          break;
        }
        case 'TEXT_MESSAGE_START':
        case 'TEXT_MESSAGE_CONTENT':
        case 'TEXT_MESSAGE_END':
          if (ev.type === 'TEXT_MESSAGE_CONTENT') lastText += String(ev.delta ?? '');
          // la reluare (după Confirmă) backendul retrimite mesajul propunerii: îl ținem și decidem la final
          if (!ctx.quiet && ctx.action !== 'resume') yield ev as unknown as AgUiEvent;
          break;
        case 'RUN_FINISHED':
          finished = (ev.result as Record<string, unknown>) ?? {};
          break;
        case 'RUN_ERROR': {
          const body = runError(ev);
          if (ctx.quiet) throw new ApiError(422, body);
          yield { type: 'RUN_ERROR', code: body.code, message: body.message };
          if (body.code === 'QUOTA_EXHAUSTED') yield surface(quotaSurface(ctx.pid));
          return;
        }
      }
    }
    if (ctx.quiet) return;

    const d = raw.get(ctx.pid);
    if (ctx.action === 'resume' && lastText) {
      const repeated = lastText.trim() === (lastAgentText.get(ctx.pid) ?? '').trim();
      const applied = !pendingSurface && finished?.status !== 'invalid' && d && d.version_id !== startVersion;
      if (!repeated) yield* say(lastText);
      else if (applied) yield* say(`Gata, am salvat dulapul: v${d.version_number}.`);
    }
    if (lastText) lastAgentText.set(ctx.pid, lastText);

    // propunere de confirmat (LangGraph interrupt) → ConfirmationDialog
    if (pendingSurface) {
      const inter = d?.pending_interaction?.id === pendingSurface.id ? d.pending_interaction : null;
      interrupts.set(pendingSurface.id, { version: inter?.expected_version_id ?? d?.version_id ?? '', threadId: ctx.threadId, pid: ctx.pid });
      const { changes, preview } = inter?.candidate_id ? await describeCandidate(ctx.pid, inter.candidate_id) : { changes: [], preview: [] };
      yield surface({
        surfaceId: pendingSurface.id,
        component: 'ConfirmationDialog',
        agent: 'design',
        title: 'Confirmi schimbarea?',
        props: { message: pendingSurface.message && pendingSurface.message !== lastText ? pendingSurface.message : 'Aplic propunerea pe proiect?', changes, preview, candidate_id: inter?.candidate_id ?? pendingSurface.id },
        actions: [
          { name: 'confirm', label: pendingSurface.labels.confirm, primary: true },
          { name: 'cancel', label: pendingSurface.labels.cancel },
        ],
        interaction_id: pendingSurface.id,
      });
    }

    // propunere respinsă de validare → ValidationIssues
    const validation = finished?.validation as { issues?: DIssue[] } | undefined;
    if (finished?.status === 'invalid' && validation?.issues?.length) {
      yield surface({
        surfaceId: `issues_${newKey()}`,
        component: 'ValidationIssues',
        agent: 'design',
        title: 'Varianta asta nu se poate face',
        props: { issues: validation.issues.map(mapIssue), alternatives: [] },
        actions: [{ name: 'dismiss', label: 'Am înțeles' }],
      });
    }

    // formularul (A2UI) apare doar când agentul chiar n-a putut deduce piesa și a cerut detalii;
    // o cerere bogată („amenajează livingul…”) primește direct propunerea, fără formular
    if (ctx.action === 'design' && !pendingSurface && finished && finished.needs_details === true && ctx.kitchen)
      yield* kitchenSurface(ctx.pid, 'Alege peretele și aparatele; las loc pentru fiecare aparat și îți propun modulele.');
    else if (ctx.action === 'design' && !pendingSurface && finished && finished.needs_details === true)
      yield* briefSurface(
        ctx.pid,
        d?.furniture.length ? 'Alege cotele dulapului nou aici, în loc să-mi scrii toate detaliile.' : 'Completează aici și îți fac propunerea din prima. Poți și să-mi scrii.',
      );

    yield { type: 'RUN_FINISHED', threadId: ctx.threadId, runId: '' };
  }

  async function* runWorkflow(pid: string, action: 'design' | 'estimate' | 'documentation', body: Omit<RunAgentInput, 'forwardedProps' | 'threadId'> & { forwardedProps: Record<string, unknown> }, kind: 'chat' | 'est' | 'doc', signal?: AbortSignal): AsyncGenerator<AgUiEvent> {
    let threadId = await thread(pid, kind);
    // o propunere rămasă deschisă (de ex. după refresh) blochează thread-ul: o închidem întâi.
    // 'cancelled' = închisă fără răspuns. Cu 'resolved' + approved:false backendul (ramura backend_Mircea)
    // ar genera o propunere nouă în loc s-o închidă.
    try {
      const t = await req<{ pending_interactions: { id: string; value: { expected_version_id?: string } }[] }>('GET', `/threads/${enc(threadId)}`);
      for (const p of t.pending_interactions) {
        const version = p.value.expected_version_id ?? (await rawProject(pid)).version_id;
        const resumeBody = { ...body, runId: newKey(), threadId, forwardedProps: { ...body.forwardedProps, expected_version_id: version }, resume: [{ interruptId: p.id, status: 'cancelled', payload: { approved: false } }] };
        for await (const ev of translate(stream('/agent', resumeBody, signal), { pid, action: 'resume', threadId, quiet: true })) if (ev.type === 'STATE_SNAPSHOT') yield ev;
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) threadId = await thread(pid, kind, true);
      else if ((e as Error).name === 'AbortError') throw e;
    }
    // versiunea poate fi depășită după respingerea de mai sus
    const fp = { ...body.forwardedProps, expected_version_id: action === 'documentation' ? body.forwardedProps.expected_version_id : raw.get(pid)?.version_id ?? body.forwardedProps.expected_version_id };
    const go = (tid: string) => stream('/agent', { ...body, threadId: tid, forwardedProps: fp }, signal);
    // cererea e despre o bucătărie → dacă agentul cere detalii, apare formularul de bucătărie
    const lastText = [...body.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    const kitchen = action === 'design' && KITCHEN.test(lastText);
    try {
      yield* translate(go(threadId), { pid, action, threadId, kitchen });
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || (e.status === 409 && /răspunde întâi/i.test(e.body.message)))) {
        threadId = await thread(pid, kind, true);
        yield* translate(go(threadId), { pid, action, threadId, kitchen });
      } else throw e;
    }
  }

  const agent: AgentClient = {
    async *run(input, signal) {
      const fp = input.forwardedProps;
      const pid = fp.project_id;
      const base = { runId: newKey(), state: {}, tools: [], context: [] as RunAgentInput['context'] };
      try {
        // 1) deschiderea workspace-ului: salutul și bugetul sunt locale (backendul nu are pas de sesiune)
        if (fp.trigger === 'session_start') {
          const d = await rawProject(pid);
          yield { type: 'RUN_STARTED', threadId: '', runId: base.runId };
          yield* say(
            d.furniture.length
              ? `Bine ai revenit. Lucrăm pe versiunea ${d.version_number}: ${d.furniture.map((f) => `${f.name}, ${Math.round(f.parameters.width_mm / 10)} cm`).join('; ')}.`
              : d.room?.measurements_status === 'confirmed'
                ? `Bună! Sunt asistentul de design. Camera are ${Math.round(d.room.width_mm / 10)} pe ${Math.round(d.room.depth_mm / 10)} cm. Descrie-mi ce vrei, cât de detaliat vrei (stil, culori, piese), și îți propun direct.`
                : 'Bună! Sunt asistentul de design. Descrie-mi ce vrei și îți propun direct. Fără cotele camerei, prețul și potrivirea rămân orientative.',
          );
          if (!pmeta(pid).budget_asked && d.requirements.budget.amount_minor == null) {
            yield surface({
              surfaceId: `budget_${pid}`,
              component: 'BudgetForm',
              agent: 'design',
              title: 'Ai un buget în minte?',
              props: { amount_minor: null, strict: false, includes_tax: true, includes_shipping: false, includes_installation: false, note: 'Te ajută să-ți propun variante potrivite. Poți lăsa și fără limită.' },
              actions: [
                { name: 'submit_budget', label: 'Salvează bugetul', primary: true },
                { name: 'no_budget', label: 'Fără limită' },
              ],
            });
          }
          yield { type: 'RUN_FINISHED', threadId: '', runId: base.runId };
          return;
        }

        // 2) răspuns la o suprafață
        if (fp.a2ui_action) {
          const a = fp.a2ui_action;
          if (a.name === 'confirm' || a.name === 'cancel') {
            const inter = interrupts.get(a.interaction_id ?? a.surfaceId);
            const threadId = inter?.threadId ?? (await thread(pid, 'chat'));
            yield closeSurface(a.surfaceId);
            const body = {
              ...base,
              threadId,
              messages: [],
              forwardedProps: { project_id: pid, expected_version_id: inter?.version ?? fp.expected_version_id, action: 'design', selected_component_ids: [] },
              resume: [{ interruptId: a.interaction_id ?? a.surfaceId, status: 'resolved', payload: { approved: a.name === 'confirm' } }],
            };
            interrupts.delete(a.interaction_id ?? a.surfaceId);
            yield* translate(stream('/agent', body, signal), { pid, action: 'resume', threadId });
            return;
          }
          if (a.name === 'submit_budget' || a.name === 'no_budget') {
            const d = await rawProject(pid);
            const data = a.data as Record<string, unknown>;
            const budget: DBudget =
              a.name === 'no_budget'
                ? { ...d.requirements.budget, amount_minor: null }
                : { currency: 'RON', amount_minor: data.amount_minor == null ? null : Math.round(Number(data.amount_minor)), strict: !!data.strict, includes_tax: data.includes_tax !== false, includes_shipping: !!data.includes_shipping, includes_installation: !!data.includes_installation };
            pmeta(pid).budget_asked = true;
            persist();
            yield { type: 'RUN_STARTED', threadId: '', runId: base.runId };
            yield closeSurface(a.surfaceId);
            const snap = await req<DSnapshot>('PATCH', `/projects/${enc(pid)}/requirements`, { expected_version_id: d.version_id, idempotency_key: newKey(), requirements: { ...d.requirements, budget } });
            yield { type: 'STATE_SNAPSHOT', snapshot: mapSnapshot(snap) };
            yield* say(budget.amount_minor == null ? 'Bine, fără limită de buget. Îți spun prețul pe măsură ce lucrăm.' : `Am notat bugetul de ${Math.round(budget.amount_minor / 100).toLocaleString('ro-RO')} lei. Îți spun când o variantă îl depășește.`);
            if (!snap.furniture.length) yield* say('Acum spune-mi ce amenajăm, cu cuvintele tale: un living, un dormitor, o bucătărie sau o singură piesă.');
            yield { type: 'RUN_FINISHED', threadId: '', runId: base.runId };
            return;
          }
          if (a.name === 'submit_kitchen') {
            yield closeSurface(a.surfaceId);
            openBrief.delete(pid);
            if (!matList.length) await api.getMaterials();
            const parts = await api.catalogParts!().catch(() => ({ component_types: [], accessories: [] }));
            const text = kitchenMessage(kitchenData(a.data as Record<string, unknown>), Object.fromEntries(matList.map((m) => [m.id, m])), Object.fromEntries(parts.accessories.map((x) => [x.id, x.name])));
            const d = await rawProject(pid);
            yield* runWorkflow(pid, 'design', { ...base, messages: [{ id: newKey(), role: 'user', content: text }], forwardedProps: { project_id: pid, expected_version_id: d.version_id, action: 'design', selected_component_ids: [] } }, 'chat', signal);
            return;
          }
          if (a.name === 'submit_brief') {
            yield closeSurface(a.surfaceId);
            openBrief.delete(pid);
            if (!matList.length) await api.getMaterials();
            const text = briefMessage(briefData(a.data as Record<string, unknown>), Object.fromEntries(matList.map((m) => [m.id, m])));
            const d = await rawProject(pid);
            yield* runWorkflow(pid, 'design', { ...base, messages: [{ id: newKey(), role: 'user', content: text }], forwardedProps: { project_id: pid, expected_version_id: d.version_id, action: 'design', selected_component_ids: [] } }, 'chat', signal);
            return;
          }
          if (a.name === 'request_access') {
            yield { type: 'RUN_STARTED', threadId: '', runId: base.runId };
            yield closeSurface(a.surfaceId);
            await api.requestAiAccess(pid, { reason: String((a.data as { reason?: string }).reason ?? '') });
            yield { type: 'STATE_SNAPSHOT', snapshot: await project(pid) };
            yield* say('Am trimis cererea către atelier. Până se aprobă, poți modifica dulapul din inspector și poți vedea oferta.');
            yield { type: 'RUN_FINISHED', threadId: '', runId: base.runId };
            return;
          }
          // dismiss și orice altceva: doar închidem suprafața
          yield closeSurface(a.surfaceId);
          return;
        }

        // 3) documentația după acceptarea ofertei
        if ((fp.trigger === 'order_paid' || fp.trigger === 'order_accepted') && fp.order_id) {
          const o = await req<DOrder>('GET', `/orders/${enc(fp.order_id)}`);
          const meta = store.orders[fp.order_id];
          if (meta) (meta.docs_running = true), delete meta.docs_result, persist();
          let failed = false;
          try {
            for await (const ev of runWorkflow(pid, 'documentation', { ...base, messages: [], forwardedProps: { project_id: pid, expected_version_id: o.version_id, action: 'documentation', selected_component_ids: [], order_id: fp.order_id } }, 'doc', signal)) {
              if (ev.type === 'RUN_ERROR') failed = true;
              yield ev;
            }
          } catch (e) {
            failed = true;
            throw e;
          } finally {
            if (meta) (meta.docs_running = false), (meta.docs_result = failed ? 'failed' : 'done'), persist();
          }
          return;
        }

        // 4) mesaj obișnuit → workflow-ul de design
        const last = [...input.messages].reverse().find((m) => m.role === 'user');
        if (!last) return;
        // „Adaugă mobilier” deschide direct formularul (fără apel la agent, deci fără cotă AI)
        if (ADD_KITCHEN.test(last.content.trim())) {
          yield* kitchenSurface(pid, 'Alege peretele și aparatele; las loc pentru fiecare aparat.');
          yield { type: 'RUN_FINISHED', threadId: '', runId: base.runId };
          return;
        }
        if (ADD_FURNITURE.test(last.content.trim())) {
          yield* briefSurface(pid, 'Alege piesa, cotele și materialul; agentul o așază într-un loc liber din cameră.');
          yield { type: 'RUN_FINISHED', threadId: '', runId: base.runId };
          return;
        }
        const d = await rawProject(pid);
        const selected = fp.selected_component_ids.flatMap((id) => {
          const f = d.furniture.find((x) => x.id === id);
          return f ? f.components.map((c) => c.id) : d.furniture.some((x) => x.components.some((c) => c.id === id)) ? [id] : [];
        });
        yield* runWorkflow(
          pid,
          'design',
          { ...base, messages: [{ id: last.id, role: 'user', content: last.content }], forwardedProps: { project_id: pid, expected_version_id: fp.expected_version_id ?? d.version_id, action: 'design', selected_component_ids: selected } },
          'chat',
          signal,
        );
      } catch (e) {
        if ((e as Error).name === 'AbortError') throw e;
        if (!(e instanceof ApiError)) console.error('[agent]', e);
        const body = e instanceof ApiError ? e.body : { code: 'STREAM', message: 'Conexiunea cu asistentul s-a întrerupt. Proiectul e salvat; încearcă din nou.' };
        yield { type: 'RUN_ERROR', code: body.code, message: body.message };
        if (body.code === 'QUOTA_EXHAUSTED') yield surface(quotaSurface(pid));
      }
    },
  };

  return { api, agent };
}

/** Rolurile contului logat: GET /me. */
export async function fetchRoles(base: string): Promise<string[]> {
  const res = await fetch(`${base}/me`, { headers: { ...(await session.headers()), Accept: 'application/json' } });
  if (!res.ok) {
    if (res.status === 401) {
      auth.signOut();
      throw new ApiError(401, { code: 'UNAUTHORIZED', message: 'Sesiunea a expirat. Autentifică-te din nou.' });
    }
    throw new ApiError(res.status, errorBody(res.status, await res.json().catch(() => null)));
  }
  return ((await res.json()) as { roles: string[] }).roles;
}
