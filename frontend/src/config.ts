// Configurarea conexiunii cu backendul. Totul vine din .env.local (vezi .env.example).
//
//   fără VITE_API_URL          → backend simulat în browser (mock)
//   VITE_API_URL=http://…      → backendul real: REST + POST /agent (AG-UI)
//   VITE_MOCK=1                → forțează mock-ul chiar dacă URL-ul e setat

const env = import.meta.env;

const apiUrl = ((env.VITE_API_URL as string | undefined) ?? '').trim().replace(/\/$/, '');

export const config = {
  apiUrl,
  /** Calea endpointului AG-UI, relativ la apiUrl. */
  agentPath: ((env.VITE_AGENT_PATH as string | undefined) ?? '/agent').trim(),
  mock: !apiUrl || env.VITE_MOCK === '1' || env.VITE_MOCK === 'true',
  /** Token static pentru demo; în producție îl dă autentificarea. */
  token: (env.VITE_API_TOKEN as string | undefined) ?? '',
  /** Factor pentru întârzierile simulate ale mock-ului (0 = instant, util în teste). */
  mockSpeed: Number(env.VITE_MOCK_SPEED ?? '1'),
};
