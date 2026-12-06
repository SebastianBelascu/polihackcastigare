// CONTRACTUL DE STREAMING (AG-UI) pentru POST /agent.
//
// Numele evenimentelor și câmpurile sunt cele din protocolul AG-UI (camelCase, ca în SDK).
// Body-ul cererii e RunAgentInput din AG-UI. Contextul aplicației (proiect, versiune,
// selecție, răspuns A2UI) călătorește în forwardedProps, ca să nu inventăm câmpuri de protocol.

import type { ProjectSnapshot } from './snapshot';
import type { A2UISurface, A2UIUserAction } from './a2ui';

export interface AgUiMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface RunAgentInput {
  threadId: string;
  runId: string;
  state: Record<string, unknown>;
  messages: AgUiMessage[];
  tools: unknown[];
  context: { description: string; value: string }[];
  forwardedProps: AppForwardedProps;
}

/** Contextul aplicației (FRONTEND.md §5). */
export interface AppForwardedProps {
  project_id: string;
  expected_version_id: string | null;
  selected_component_ids: string[];
  role: 'client' | 'staff';
  /** Răspunsul la o suprafață A2UI (buton apăsat + datele formularului). */
  a2ui_action?: A2UIUserAction;
  /** Porniri fără mesaj: deschiderea workspace-ului, plata confirmată, oferta acceptată (pornește documentația). */
  trigger?: 'session_start' | 'order_paid' | 'order_accepted';
  order_id?: string;
}

export type JsonPatchOp =
  | { op: 'add' | 'replace'; path: string; value: unknown }
  | { op: 'remove'; path: string };

export type AgUiEvent =
  | { type: 'RUN_STARTED'; threadId: string; runId: string }
  | { type: 'RUN_FINISHED'; threadId: string; runId: string }
  | { type: 'RUN_ERROR'; message: string; code?: string }
  | { type: 'STEP_STARTED'; stepName: string }
  | { type: 'STEP_FINISHED'; stepName: string }
  | { type: 'TEXT_MESSAGE_START'; messageId: string; role: 'assistant' }
  | { type: 'TEXT_MESSAGE_CONTENT'; messageId: string; delta: string }
  | { type: 'TEXT_MESSAGE_END'; messageId: string }
  | { type: 'TOOL_CALL_START'; toolCallId: string; toolCallName: string; parentMessageId?: string }
  | { type: 'TOOL_CALL_ARGS'; toolCallId: string; delta: string }
  | { type: 'TOOL_CALL_END'; toolCallId: string }
  | { type: 'TOOL_CALL_RESULT'; toolCallId: string; messageId: string; content: string }
  | { type: 'STATE_SNAPSHOT'; snapshot: ProjectSnapshot }
  | { type: 'STATE_DELTA'; delta: JsonPatchOp[] }
  | { type: 'CUSTOM'; name: 'a2ui.surface'; value: A2UISurface }
  | { type: 'CUSTOM'; name: 'a2ui.delete'; value: { surfaceId: string } }
  | { type: 'CUSTOM'; name: 'activity'; value: ActivityEntry }
  | { type: 'CUSTOM'; name: string; value: unknown };

/**
 * PROPUNERE: urma curată a orchestrării, pentru jurnalul de activitate.
 * Fără prompturi, fără tool output brut, fără costuri interne (BACKEND.md §11.2).
 */
export interface ActivityEntry {
  protocol: 'A2A' | 'MCP' | 'LangGraph';
  from: AgentId;
  to: AgentId | string;
  /** A2A: message/send, tasks/get… · MCP: tools/call · LangGraph: numele nodului */
  method: string;
  summary: string;
  direction?: 'request' | 'response';
}

export type AgentId = 'langgraph' | 'design' | 'pricing' | 'execution' | 'reconstruction' | 'engine';

export const AGENT_LABEL: Record<AgentId, string> = {
  langgraph: 'Orchestrator',
  design: 'Asistentul de design',
  pricing: 'Agentul de ofertare',
  execution: 'Agentul tehnic',
  reconstruction: 'Reconstrucția camerei',
  engine: 'Motorul de calcul',
};
