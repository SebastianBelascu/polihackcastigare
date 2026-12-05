// CONTRACTUL A2UI (FRONTEND.md §6.2, BACKEND.md §11.3).
//
// Agentul nu trimite cod și nu desenează layoutul: alege o componentă din catalogul
// frontendului, îi dă proprietățile și acțiunile permise. Frontendul le randează cu
// componentele lui și trimite înapoi doar { surfaceId, name, data }.
//
// Formatul exact de pe fir depinde de versiunea A2UI aleasă de echipă (de stabilit).
// Dacă backendul trimite mesaje A2UI oficiale, se traduc în tipurile de mai jos
// într-un singur loc: src/api/a2uiAdapter.ts.

import type { Furniture, MoneyMinor, Quote, RoomGeometry, ValidationIssue, Version } from './snapshot';
import type { AgentId } from './agui';

export type A2UICatalogName =
  | 'RoomDimensionsForm'
  | 'BudgetForm'
  | 'FurnitureViewer'
  | 'ComponentInspector'
  | 'MaterialSelector'
  | 'PriceOptions'
  | 'ValidationIssues'
  | 'ConfirmationDialog'
  | 'QuotaNotice'
  | 'VersionHistory'
  | 'QuoteSummary'
  | 'WardrobeBrief'
  | 'KitchenBrief';

export interface A2UIAction {
  name: string;
  label: string;
  primary?: boolean;
}

export interface A2UISurface<P = Record<string, unknown>> {
  surfaceId: string;
  component: A2UICatalogName;
  title?: string;
  agent?: AgentId;
  props: P;
  actions: A2UIAction[];
  /** Interacțiunea suspendată la care răspunde suprafața (LangGraph interrupt). */
  interaction_id?: string;
}

export interface A2UIUserAction {
  surfaceId: string;
  name: string;
  data: Record<string, unknown>;
  interaction_id?: string;
  expected_version_id: string | null;
}

// ---------- proprietățile fiecărei componente din catalog ----------

export interface BudgetFormProps {
  amount_minor?: MoneyMinor | null;
  strict?: boolean;
  includes_tax?: boolean;
  includes_shipping?: boolean;
  includes_installation?: boolean;
  note?: string;
}
// acțiuni: submit_budget { amount_minor, strict, includes_* } · no_budget {}

export interface RoomDimensionsFormProps {
  geometry: RoomGeometry;
  estimated: boolean;
  note?: string;
}
// acțiuni: confirm_room { geometry }

export interface MaterialSelectorProps {
  options: { material_id: string; name: string; note?: string }[];
  selected?: string;
  component_ids?: string[]; // gol = tot mobilierul
}
// acțiuni: choose_material { material_id }

export interface PriceOptionsProps {
  options: {
    id: string;
    title: string;
    description: string;
    total_minor: MoneyMinor;
    delta_minor: MoneyMinor;
    within_budget: boolean | null;
    material_ids: string[];
  }[];
  budget_minor?: MoneyMinor | null;
  current_total_minor?: MoneyMinor | null;
}
// acțiuni: choose_option { option_id } · keep_current {}

export interface ValidationIssuesProps {
  issues: ValidationIssue[];
  alternatives: { id: string; label: string }[];
}
// acțiuni: choose_alternative { alternative_id } · dismiss {}

export interface ConfirmationDialogProps {
  message: string;
  changes: string[];
  candidate_id: string;
  /** corpurile noi sau schimbate, așa cum ar arăta după confirmare (miniatura 3D din card) */
  preview?: Furniture[];
}
// acțiuni: confirm { candidate_id } · cancel { candidate_id }

export interface QuotaNoticeProps {
  used_tokens: number;
  limit_tokens: number;
  request_status?: 'none' | 'pending' | 'approved' | 'rejected';
}
// acțiuni: request_access { reason }

export interface VersionHistoryProps {
  versions: Version[];
}
// acțiuni: restore { version_id }

export interface QuoteSummaryProps {
  quote: Quote;
}
// acțiuni: open_quote {}

/** Datele unui dulap nou, cerute ca formular în loc de întrebări în chat. Cotele în mm. */
export interface WardrobeBriefProps {
  note?: string;
  /** Tipul de mobilier (wardrobe, bed, nightstand, dresser, desk, bookcase, tv_unit); implicit dulap. */
  type?: string;
  /** Tipurile dintre care alege clientul; lipsă = toate șabloanele. */
  kinds?: string[];
  /** Cotele camerei, ca sliderele să nu treacă de pereți. */
  room?: { width_mm: number; height_mm: number; depth_mm: number } | null;
  drawers?: number;
  width_mm: number;
  height_mm: number;
  depth_mm: number;
  doors: number;
  shelves: number;
  material_id: string | null;
  back_material_id?: string | null;
  body_options: { material_id: string; name: string; note?: string }[];
  /** Gol: spatele nu se alege (îl pune atelierul). */
  back_options?: { material_id: string; name: string; note?: string }[];
  door_choices?: number[];
  max_shelves?: number;
}
// acțiuni: submit_brief { type, width_mm, height_mm, depth_mm, doors, drawers, shelves, material_id, back_material_id } · skip {}

export type KitchenAppliance = 'fridge' | 'oven' | 'hob' | 'sink' | 'dishwasher' | 'hood';

/** O bucătărie nouă: peretele, lungimea frontului, aparatele, finisajele. Cotele în mm. */
export interface KitchenBriefProps {
  note?: string;
  walls: { index: number; length_mm: number; label: string }[];
  wall_index: number;
  length_mm: number;
  height_mm: number;
  appliances: Record<KitchenAppliance, boolean>;
  material_id: string | null;
  back_material_id: string | null;
  body_options: { material_id: string; name: string; note?: string }[];
  worktop_material_id: string | null;
  worktop_options: { material_id: string; name: string; note?: string }[];
  handle_id: string | null;
  handle_options: { id: string; name: string; price_minor: number }[];
  /** null = uși din materialul corpului */
  door_accessory_id: string | null;
  door_options: { id: string; name: string; style: 'glass' | 'mirror'; price_minor: number }[];
  rounded_end: { side: 'left' | 'right'; radius_mm: number } | null;
}
// acțiuni: submit_kitchen { wall_index, length_mm, height_mm, appliances, material_id, worktop_material_id, handle_id, door_accessory_id, door_style, rounded_end } · skip {}

export interface ComponentRefProps {
  component_ids: string[];
  note?: string;
}
// FurnitureViewer / ComponentInspector: frontendul selectează piesele în scena permanentă.
