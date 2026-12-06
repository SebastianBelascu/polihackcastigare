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
  | 'KitchenBrief'
  | 'PlacePicker';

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

/** O bucătărie nouă: dreaptă, în L (doi pereți vecini) sau în U (trei), opțional cu insulă. Cotele în mm. */
export interface KitchenBriefProps {
  note?: string;
  /** forward: primul modul (stânga) e la primul colț al peretelui; doors: ușile de pe perete */
  walls: { index: number; length_mm: number; label: string; forward: boolean; doors: { offset_mm: number; width_mm: number }[] }[];
  layout: 'line' | 'L' | 'U';
  /** dreaptă: peretele; L: primul perete; U: peretele din mijloc */
  wall_index: number;
  second_wall_index: number | null;
  /** lungimea dorită pe fiecare perete (după index); lipsă = cât încape */
  lengths: Record<string, number | null>;
  island: boolean;
  island_length_mm: number;
  height_mm: number;
  appliances: Record<KitchenAppliance, boolean>;
  tall_oven: boolean;
  upper: 'cabinet' | 'niche' | 'shelves';
  material_id: string | null;
  back_material_id: string | null;
  body_options: { material_id: string; name: string; note?: string }[];
  /** null = fronturile din materialul corpului */
  front_material_id: string | null;
  upper_front_material_id: string | null;
  accent_material_id: string | null;
  worktop_material_id: string | null;
  worktop_options: { material_id: string; name: string; note?: string }[];
  handle_id: string | null;
  handle_options: { id: string; name: string; price_minor: number }[];
  /** null = uși din materialul corpului */
  door_accessory_id: string | null;
  door_options: { id: string; name: string; style: 'glass' | 'mirror'; price_minor: number }[];
  rounded_end: { side: 'left' | 'right'; radius_mm: number } | null;
  /** numele modulelor din catalog (component_types, rolul kitchen_module) */
  module_names: Record<string, string>;
}
// acțiuni: submit_kitchen { walls, layout, wall_index, second_wall_index, lengths, island, island_length_mm, height_mm, appliances, tall_oven, upper, material_id, front_material_id, upper_front_material_id, accent_material_id, worktop_material_id, handle_id, door_accessory_id, door_style, rounded_end } · skip {}

/** Locul unei piese, ales de client pe planul camerei: peretele și distanța de la primul lui colț. */
export interface PlacePickerProps {
  note?: string;
  /** cererea clientului; goală = o scrie în formular */
  request: string;
  geometry: RoomGeometry;
  furniture: Furniture[];
  wall_index: number | null;
  offset_mm: number | null;
  width_mm: number | null;
}
// acțiuni: submit_place { request, spots: [{ wall_index, offset_mm, width_mm }] } (unul sau mai mulți pereți) · skip {}

export interface ComponentRefProps {
  component_ids: string[];
  note?: string;
}
// FurnitureViewer / ComponentInspector: frontendul selectează piesele în scena permanentă.
