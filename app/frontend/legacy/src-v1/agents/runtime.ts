import type { AgentName } from '../types';
import { sharedState, useApp } from '../store';
import type { RunInput } from './protocol';
import { transport } from './transport';

const threadId = `thread_${Math.random().toString(36).slice(2, 8)}`;

/** Pornește o rulare de agent și aplică pe store fiecare eveniment AG-UI primit. */
export async function runAgent(
  agent: AgentName,
  opts: { message?: string; action?: RunInput['action']; context?: Record<string, unknown> } = {},
) {
  const s = useApp.getState();
  const input: RunInput = {
    threadId,
    state: sharedState(),
    message: opts.message,
    action: opts.action,
    context: { stock: s.stock, selectedId: s.selectedId, ...opts.context },
  };
  for await (const event of transport.run(agent, input)) {
    useApp.getState().applyEvent(agent, event);
  }
}

/** Butoanele din formularele A2UI trimit acțiunea, cu datele formularului, agentului care l-a creat. */
export function submitSurface(surfaceId: string, actionName: string, context?: Record<string, unknown>) {
  const sf = useApp.getState().surfaces[surfaceId];
  if (!sf) return;
  return runAgent(sf.agent, { action: { name: actionName, surfaceId, data: sf.data }, context });
}
