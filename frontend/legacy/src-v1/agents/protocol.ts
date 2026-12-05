// Contractul dintre frontend și agenți.
//
// AG-UI: agentul trimite un flux de evenimente (SSE). Numele evenimentelor de mai jos
// sunt cele din specificația AG-UI (subsetul pe care îl folosim).
// A2UI: agentul descrie un formular declarativ, iar frontendul îl randează cu componentele lui.
//   Aici e un subset simplificat; se trimite ca eveniment CUSTOM "a2ui".
// A2A: apelurile între agenți (ex. design -> supply) ajung în UI ca eveniment CUSTOM "a2a",
//   doar ca să fie vizibile în jurnalul de activitate.

import type { AgentName, DesignOptions, FurnitureModule, Room } from '../types';

/** Starea partajată pe care agentul o poate citi și modifica prin STATE_DELTA. */
export interface SharedState {
  room: Room | null;
  modules: FurnitureModule[];
  options: DesignOptions;
  deliveryDays: number | null;
}

export type JsonPatchOp =
  | { op: 'add' | 'replace'; path: string; value: unknown }
  | { op: 'remove'; path: string };

export type AgentEvent =
  | { type: 'RUN_STARTED'; threadId: string; runId: string }
  | { type: 'RUN_FINISHED'; threadId: string; runId: string }
  | { type: 'RUN_ERROR'; message: string }
  | { type: 'TEXT_MESSAGE_START'; messageId: string; role: 'assistant' }
  | { type: 'TEXT_MESSAGE_CONTENT'; messageId: string; delta: string }
  | { type: 'TEXT_MESSAGE_END'; messageId: string }
  | { type: 'TOOL_CALL_START'; toolCallId: string; toolCallName: string }
  | { type: 'TOOL_CALL_ARGS'; toolCallId: string; delta: string }
  | { type: 'TOOL_CALL_END'; toolCallId: string }
  | { type: 'STATE_SNAPSHOT'; snapshot: SharedState }
  | { type: 'STATE_DELTA'; delta: JsonPatchOp[] }
  | { type: 'CUSTOM'; name: 'a2ui'; value: A2UISurface }
  | { type: 'CUSTOM'; name: 'a2ui_close'; value: { surfaceId: string } }
  | { type: 'CUSTOM'; name: 'a2a'; value: A2AEnvelope }
  | { type: 'CUSTOM'; name: 'app'; value: AppEffect };

export interface A2AEnvelope {
  from: AgentName;
  to: AgentName;
  direction: 'request' | 'response';
  method: string; // ex. "message/send"
  skill: string;
  summary: string;
}

/** Efecte în afara stării de design (comenzi, documente, stoc). */
export type AppEffect =
  | { kind: 'documents'; orderId: string; documents: { id: string; name: string; kind: 'csv' | 'gcode' | 'txt'; content: string }[] }
  | { kind: 'order_status'; orderId: string; status: import('../types').OrderStatus }
  | { kind: 'stock'; delta: Record<string, number> };

// ---------- A2UI (subset) ----------

export type A2UIComponent =
  | { id: string; kind: 'text'; text: string; tone?: 'note' | 'warn' }
  | { id: string; kind: 'number'; label: string; path: string; unit?: string; min?: number; max?: number; step?: number; estimated?: boolean }
  | { id: string; kind: 'choice'; label: string; path: string; options: { value: string; label: string; swatch?: string; hint?: string }[] }
  | { id: string; kind: 'textarea'; label: string; path: string; rows?: number };

export interface A2UIAction {
  label: string;
  name: string; // numele acțiunii trimise înapoi agentului
  primary?: boolean;
}

export interface A2UISurface {
  surfaceId: string;
  agent: AgentName;
  title: string;
  components: A2UIComponent[];
  data: Record<string, string | number>;
  actions: A2UIAction[];
}

// ---------- Inputul unei rulări ----------

export interface RunInput {
  threadId: string;
  state: SharedState;
  message?: string; // textul utilizatorului
  action?: { name: string; surfaceId: string; data: Record<string, string | number> };
  context?: Record<string, unknown>; // ex. poze, plan, comanda curentă, stocul
}
