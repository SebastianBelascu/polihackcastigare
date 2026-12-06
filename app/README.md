# App

Tot proiectul într-un singur loc:

- `backend/` – FastAPI + agenții (design, pricing, documentație) prin A2A, MCP și AG-UI.
- `frontend/` – React + three.js (configuratorul).

## Pornire

Backend (Python 3.12, [uv](https://docs.astral.sh/uv/)):

```
cd app/backend
cp .env.example .env      # completează cheile (OpenAI, Supabase, SERVICE_TOKEN)
uv sync
uv run python -m app.cli.dev
```

API-ul pornește pe `http://127.0.0.1:8000`, agenții pe 8101–8103.

Frontend (Node 20+):

```
cd app/frontend
npm install
npm run dev -- --port 5173
```

Pentru backendul real, în `app/frontend/.env.local`:

```
VITE_API_URL=http://127.0.0.1:8000
VITE_API_KIND=dani
VITE_SUPABASE_URL=...
VITE_SUPABASE_ANON_KEY=...
```

Fără `VITE_API_URL`, frontendul merge pe backendul simulat din browser.

## Plan din poză

În pasul „Camera”, butonul „Încarcă poza planului” trimite poza la `POST /room/from-plan`.
Agentul de viziune întoarce conturul camerei, ușile și ferestrele, iar clientul verifică și confirmă.
Planuri de test: `context/planuri-test/`.
