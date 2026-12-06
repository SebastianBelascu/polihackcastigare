// Configurarea conexiunii cu backendul. Totul vine din .env.local (vezi .env.example).
//
//   fără VITE_API_URL              → backend simulat în browser (mock)
//   VITE_API_URL=http://…          → backendul real al echipei (FastAPI, branch backend_dani)
//   VITE_API_KIND=contract         → backend care vorbește direct contractul din src/contract
//   VITE_MOCK=1                    → forțează mock-ul chiar dacă URL-ul e setat

const env = import.meta.env;

const apiUrl = ((env.VITE_API_URL as string | undefined) ?? '').trim().replace(/\/$/, '');
const mock = !apiUrl || env.VITE_MOCK === '1' || env.VITE_MOCK === 'true';
const kind = ((env.VITE_API_KIND as string | undefined) ?? 'dani').trim();

const flag = (name: string) => {
  const v = (env[name] as string | undefined)?.trim();
  return v === '1' || v === 'true';
};

export const config = {
  apiUrl,
  /** Calea endpointului AG-UI, relativ la apiUrl. */
  agentPath: ((env.VITE_AGENT_PATH as string | undefined) ?? '/agent').trim(),
  mock,
  /** Ce backend real: adaptorul pentru backendul lui Dani (implicit) sau contractul direct. */
  apiKind: (mock ? 'mock' : kind === 'contract' ? 'contract' : 'dani') as 'mock' | 'dani' | 'contract',
  /** Token static pentru demo; dacă lipsește, aplicația cere login Supabase. */
  token: ((env.VITE_API_TOKEN as string | undefined) ?? '').trim(),
  supabaseUrl: ((env.VITE_SUPABASE_URL as string | undefined) ?? '').trim().replace(/\/$/, ''),
  supabaseAnonKey: ((env.VITE_SUPABASE_ANON_KEY as string | undefined) ?? '').trim(),
  /** Factor pentru întârzierile simulate ale mock-ului (0 = instant, util în teste). */
  mockSpeed: Number(env.VITE_MOCK_SPEED ?? '1'),
  /** Funcții activate manual pe backendul real, când apar rutele (VITE_CAP_MOVE=1 etc.). */
  capFlags: {
    move: flag('VITE_CAP_MOVE'),
    rotate: flag('VITE_CAP_ROTATE'),
    openings: flag('VITE_CAP_OPENINGS'),
    demoPayment: flag('VITE_CAP_DEMO_PAYMENT'),
    ordersList: flag('VITE_CAP_ORDERS_LIST'),
  },
};
