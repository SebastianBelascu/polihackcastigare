import type { AgentName } from '../types';
import type { AgentEvent, RunInput } from './protocol';
import { mockRun } from './mockAgents';

export interface AgentTransport {
  run(agent: AgentName, input: RunInput): AsyncIterable<AgentEvent>;
}

/** Agenți simulați în browser: același flux de evenimente pe care îl va trimite backendul. */
export const mockTransport: AgentTransport = {
  run: (agent, input) => mockRun(agent, input),
};

/**
 * Transport real AG-UI: POST la `${baseUrl}/agents/{agent}` cu RunInput în body,
 * răspunsul e text/event-stream cu câte un AgentEvent JSON pe fiecare linie `data:`.
 */
export function httpTransport(baseUrl: string): AgentTransport {
  return {
    async *run(agent, input) {
      const res = await fetch(`${baseUrl}/agents/${agent}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify(input),
      });
      if (!res.ok || !res.body) {
        yield { type: 'RUN_ERROR', message: `Agentul ${agent} a răspuns cu ${res.status}.` };
        return;
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          const data = frame
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim())
            .join('');
          if (data) yield JSON.parse(data) as AgentEvent;
        }
      }
    },
  };
}

const url = import.meta.env.VITE_AGENT_URL as string | undefined;

/** Setează VITE_AGENT_URL în .env.local când backendul e gata; până atunci rulează mock-ul. */
export const transport: AgentTransport = url ? httpTransport(url) : mockTransport;
export const usingMock = !url;
