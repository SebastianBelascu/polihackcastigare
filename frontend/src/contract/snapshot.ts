// CONTRACTUL DE DATE frontend ↔ backend (BACKEND.md §12, FRONTEND.md §7).
//
// Numele câmpurilor sunt exact cele de pe fir (snake_case), ca backendul Python/Pydantic
// să le poată produce direct. Tot ce e marcat PROPUNERE nu apare în documentele echipei
// și trebuie confirmat cu backendul (lista e în context/INTREBARI-BACKEND.md).
//
// Unități: lungimi în mm, unghiuri în radiani (ordine XYZ), bani în unități minore (bani, RON).
// Axe: X dreapta, Y în sus, Z spre interiorul camerei / spre fața mobilierului.

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type MoneyMinor = number;
export type Currency = 'RON';

// ---------- proiect ----------

export type ProjectStatus =
  | 'collecting_requirements'
  | 'room_setup'
  | 'design_review'
  | 'quote_ready'
  | 'ordered';

export interface ProjectSnapshot {
  project_id: string;
  version_id: string | null;
  /** Numărul versiunii (v1, v2…), dacă backendul îl dă; altfel UI-ul arată ID-ul. */
  version_number?: number;
  status: ProjectStatus;
  requirements: Requirements;
  room: Room;
  furniture: Furniture[];
  validation: Validation;
  estimate: Estimate;
  ai_usage: AiUsage;
  pending_interaction: PendingInteraction | null;
  /** PROPUNERE: oferta curentă (dacă există) și comanda creată din ea. */
  quote_id?: string | null;
  order_id?: string | null;
}

export interface Requirements {
  description: string;
  budget: Budget | null;
  /** null = încă nu a fost întrebat; clientul poate alege „fără limită”. */
  budget_asked?: boolean;
}

export interface Budget {
  amount_minor: MoneyMinor | null; // null = fără limită
  currency: Currency;
  strict: boolean;
  includes_tax: boolean;
  includes_shipping: boolean;
  includes_installation: boolean;
}

// ---------- cameră ----------

export type MeasurementsStatus = 'missing' | 'unconfirmed' | 'confirmed';
export type JobStatus = 'none' | 'queued' | 'running' | 'ready' | 'failed';

export interface Room {
  model_url: string | null; // GLB/glTF autorizat, în metri
  measurements_status: MeasurementsStatus;
  /** PROPUNERE: starea reconstrucției din poze. */
  reconstruction?: { status: JobStatus; progress: number | null; message: string | null };
  /** PROPUNERE: geometria structurală a camerei, necesară pentru plan, validare și introducere manuală. */
  geometry?: RoomGeometry | null;
  assets?: Asset[];
}

export interface RoomGeometry {
  /** Conturul podelei în planul X/Z, poligon cu laturi axis-aligned. */
  outline_mm: Vec2[];
  height_mm: number;
  openings: RoomOpening[];
}

export interface RoomOpening {
  id: string;
  type: 'door' | 'window';
  wall_index: number; // peretele outline[i] → outline[i+1]
  offset_mm: number; // de la începutul peretelui la marginea golului
  width_mm: number;
  height_mm: number;
  sill_mm?: number; // ferestre
}

export interface Asset {
  id: string;
  kind: 'photo' | 'plan' | 'scan';
  name: string;
  url: string | null;
  status: 'uploading' | 'uploaded' | 'failed';
}

// ---------- mobilier ----------

export type ComponentType =
  | 'side'
  | 'top'
  | 'bottom'
  | 'back'
  | 'shelf'
  | 'divider'
  | 'door'
  | 'drawer_front'
  | 'plinth'
  | 'rail'
  | 'handle'
  | 'mirror'
  | 'appliance'
  | 'leg'
  | 'countertop';

/** board = debitat din placă; appliance = aparatul clientului (doar loc rezervat, nu se taxează);
 *  glass / mirror / hardware = cumpărate gata făcute, cu preț din catalog. */
export type PartKind = 'board' | 'appliance' | 'glass' | 'mirror' | 'hardware';

/** Finisaje alese pe corp: mâner, stil ușă, capăt rotunjit (id-uri din catalogul de accesorii). */
export interface FurnitureOptions {
  handle_id: string | null;
  door_style: 'panel' | 'glass' | 'mirror';
  door_accessory_id: string | null;
  rounded_end: { side: 'left' | 'right'; radius_mm: number } | null;
}

/**
 * O piesă fizică. Conturul e local în planul XY, grosimea pe +Z;
 * position/rotation o plasează în sistemul corpului părinte.
 */
export interface Component {
  id: string;
  type: ComponentType;
  label?: string; // ex. „Ușa 2”
  outline_mm: Vec2[];
  thickness_mm: number;
  position_mm: Vec3;
  rotation_rad: Vec3;
  /** gol ('') pentru piesele care nu sunt din placă */
  material_id: string;
  kind?: PartKind;
  catalog_ref?: string | null;
  /** o rază pe colț, în ordinea conturului; 0 = colț drept */
  corner_radii_mm?: number[];
}

export interface Furniture {
  id: string;
  type: 'wardrobe' | string;
  label?: string; // ex. „Dulap 1”
  /** Originea corpului: colțul stânga-jos-spate. Corpul se întinde pe +X (lățime), +Y, +Z (adâncime). */
  position_mm: Vec3;
  rotation_rad: Vec3;
  /** PROPUNERE: dimensiunile de gabarit, ca inspectorul să nu le deducă din piese. */
  dimensions_mm?: { width: number; height: number; depth: number };
  options?: FurnitureOptions;
  components: Component[];
}

// ---------- validare, estimare, cotă ----------

export interface ValidationIssue {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  component_ids: string[];
  suggestions?: string[];
}

export interface Validation {
  status: 'valid' | 'invalid' | 'pending' | 'incomplete';
  issues: ValidationIssue[];
}

/** not_calculated: nu s-a cerut încă nicio estimare (pe backendul real estimarea consumă AI, nu pornește singură). */
export type EstimateStatus = 'preliminary' | 'calculating' | 'valid' | 'stale' | 'incomplete' | 'not_calculated';

export interface Estimate {
  /** ID-ul estimării la backend (oferta se emite pe baza lui). */
  id?: string;
  status: EstimateStatus;
  version_id: string | null;
  total_minor: MoneyMinor | null;
  currency: Currency;
  /** PROPUNERE: ce include totalul și comparația cu bugetul. */
  includes?: { tax: boolean; shipping: boolean; installation: boolean };
  budget_status?: 'within' | 'over' | 'no_budget';
  over_budget_minor?: MoneyMinor | null;
  delivery_days?: number | null;
  missing?: string[];
}

export interface AiUsage {
  used_tokens: number;
  limit_tokens: number;
  status: 'available' | 'warning' | 'quota_exhausted';
  warn_at_tokens?: number;
  access_request?: { id: string; status: 'pending' | 'approved' | 'rejected'; reason?: string } | null;
}

export interface PendingInteraction {
  id: string;
  kind: 'clarification' | 'confirmation' | 'budget' | 'room' | 'quota';
  surface_id: string | null;
}

// ---------- versiuni ----------

export interface Version {
  id: string;
  number: number;
  parent_id: string | null;
  author: 'client' | 'design_agent' | 'staff' | 'system';
  description: string;
  created_at: string; // ISO
  current: boolean;
  /** PROPUNERE: versiunea din care s-a făcut restore (pentru Undo/Redo corect). */
  restored_from?: string | null;
}

// ---------- catalog (PROPUNERE: GET /materials) ----------

export interface Material {
  id: string;
  name: string;
  kind: 'board' | 'back' | 'metal' | 'countertop';
  thickness_mm: number;
  color_hex: string;
  texture: 'wood' | 'flat' | 'metal';
  texture_url?: string | null;
  /** Codul din catalog (ex. pal_white): după el se caută poza texturii în src/assets/textures. */
  code?: string;
  available: boolean;
  /** Text scurt pentru client, fără prețuri interne. */
  note?: string;
  demo?: boolean;
}

// ---------- ofertă și comandă ----------

export interface QuoteLine {
  label: string;
  detail?: string;
  amount_minor: MoneyMinor;
}

export interface Quote {
  id: string;
  project_id: string;
  version_id: string;
  status: 'final' | 'accepted' | 'expired' | 'superseded';
  lines: QuoteLine[];
  services: { included: string[]; excluded: string[] };
  subtotal_minor: MoneyMinor;
  tax_minor: MoneyMinor;
  tax_label: string;
  total_minor: MoneyMinor;
  currency: Currency;
  valid_until: string;
  delivery_days: number | null;
  furniture_summary: string[];
  pdf_url: string | null;
}

export type OrderStatus =
  | 'awaiting_payment'
  | 'paid'
  | 'documentation'
  | 'technical_review'
  | 'approved'
  | 'in_production'
  | 'delivered';

export interface OrderDocument {
  id: string;
  type: 'bom' | 'cut_list' | 'nesting' | 'dxf' | 'report' | 'assembly';
  name: string;
  status: 'generated' | 'preliminary';
  url: string;
  mime: string;
  version_id: string;
}

export interface Blocker {
  code: string;
  message: string;
  severity: 'blocking' | 'warning';
  /** Textul exact din backend; e cheia cu care tehnicianul marchează blocajul rezolvat. */
  source?: string;
  /** Tehnicianul a verificat blocajul de mână; nota rămâne la pachet ca dovadă. */
  resolved?: { note: string; at: string };
}

export interface MaterialNeed {
  material_id: string;
  sheets_needed: number;
  sheets_in_stock: number;
  missing: number;
}

export interface Procurement {
  id: string;
  status: 'proposed' | 'approved' | 'ordered' | 'received' | 'rejected';
  supplier: string;
  lines: { material_id: string; sheets: number }[];
  eta: string | null;
  email_draft: string;
}

/** Datele de facturare și livrare ale clientului. Pentru firme: denumire + CUI (obligatorii pe factură). */
export interface ClientDetails {
  type?: 'person' | 'company';
  name: string;
  city: string;
  phone: string;
  email?: string;
  street?: string;
  county?: string;
  postal_code?: string;
  company_name?: string;
  cui?: string;
  reg_com?: string;
}

export interface Order {
  id: string;
  project_id: string;
  quote_id: string;
  version_id: string;
  created_at: string;
  client: ClientDetails;
  title: string;
  status: OrderStatus;
  total_minor: MoneyMinor;
  payment: { status: 'pending' | 'confirmed'; demo: boolean; /** avansul cerut, dacă backendul îl dă */ deposit_minor?: MoneyMinor };
  documentation: {
    status: 'not_started' | 'running' | 'preliminary' | 'approved' | 'failed';
    documents: OrderDocument[];
    blockers: Blocker[];
    explanation: string | null;
    operations: string[];
  };
  materials: MaterialNeed[];
  procurement: Procurement | null;
  production_authorized: boolean;
  /** Confirmarea comenzii (PDF), dacă backendul a generat-o. */
  confirmation?: OrderDocument | null;
  /** PROPUNERE: geometria versiunii acceptate, pentru previzualizare în atelier. */
  furniture?: Furniture[];
  /** Doar pentru personalul firmei. Backendul nu trimite câmpul clientului. */
  internal?: InternalCosts;
}

export interface InternalCosts {
  cost_lines: QuoteLine[];
  cost_total_minor: MoneyMinor;
  price_without_tax_minor: MoneyMinor;
  margin_pct: number; // procente, ex. 30
  sheets: { material_id: string; sheets: number; utilization: number }[];
  assessment: PricingAssessment | null;
}

/** Rezultatul Pricing Agent (BACKEND.md §5.3). */
export interface PricingAssessment {
  complexity: 'standard' | 'medium' | 'complex' | 'special';
  labor_estimates: { operation: string; person_hours: number; basis: string }[];
  special_operations: string[];
  risk_level: 'low' | 'medium' | 'high';
  confidence: 'low' | 'medium' | 'high';
  assumptions: string[];
  missing_data: string[];
  requires_review: boolean;
  cost_drivers: string[];
  recommendations: string[];
}

export interface AccessRequest {
  id: string;
  project_id: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
  used_tokens: number;
  limit_tokens: number;
}

export interface InventoryItem {
  material_id: string;
  sheets: number;
  reserved: number;
}

export interface ProjectListItem {
  project_id: string;
  title: string;
  status: ProjectStatus;
  updated_at: string;
}

export interface ApiErrorBody {
  code: string; // ex. VERSION_CONFLICT, VALIDATION_FAILED, QUOTA_EXHAUSTED, NOT_FOUND
  message: string;
  issues?: ValidationIssue[];
  current_version_id?: string;
}

// ---------- catalog: tipuri de componente și accesorii (editate de admin în Atelier) ----------

export type PartRole = 'leg' | 'door' | 'shelf' | 'side' | 'top' | 'back' | 'drawer_front' | 'plinth' | 'countertop' | 'appliance' | 'other';
export type AccessoryCategory = 'handle' | 'glass_door' | 'glass_panel' | 'mirror' | 'other';

export interface ComponentTypeRow {
  id: string;
  key: string;
  name: string;
  role: PartRole;
  width_mm: number;
  height_mm: number;
  depth_mm: number;
  material_id: string | null;
  color_hex: string | null;
  /** bani pe bucată; null = se face din placă, nu se cumpără */
  price_minor: number | null;
  currency: string;
  active: boolean;
}

export interface AccessoryRow {
  id: string;
  name: string;
  category: AccessoryCategory;
  article_code: string;
  manufacturer?: string;
  /** bani pe bucată sau pe m² (vezi unit) */
  price_minor: number;
  currency: string;
  unit: 'piece' | 'm2';
  visual: { color?: string; opacity?: number; thickness_mm?: number; width_mm?: number; height_mm?: number; depth_mm?: number; metal?: boolean };
  active: boolean;
}

export interface CatalogParts {
  component_types: ComponentTypeRow[];
  accessories: AccessoryRow[];
}
