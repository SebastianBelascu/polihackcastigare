# Backendul lui Dani față de frontend

Analiză pe branch-ul `backend_dani` (commit `3097ffe`, „Implementeaza backendul agent-native si documenteaza modulele”). `main` are încă doar scheletul (4 fișiere). Codul e scos local în `polihackbmw2/backend-dani/`.

## Pe scurt

Backendul e serios: FastAPI, LangGraph cu checkpoint în Postgres, agenți reali prin A2A, MCP intern, Supabase Auth, migrări Alembic, teste. Convențiile de geometrie sunt aceleași ca în frontend: mm, origine în colțul spate-stânga-jos, piese din contur și grosime, laterale rotite cu −π/2, uși pe fața corpului. Scena 3D le poate desena aproape direct.

Contractul de pe fir diferă însă în multe locuri. Frontendul nu merge cu el doar setând `VITE_API_URL`; e nevoie de un adaptor și de câteva decizii comune.

## Ce blochează conectarea (de rezolvat primele)

1. **Autentificare.** Fiecare rută cere un JWT Supabase (`Authorization: Bearer …`), iar rolurile vin din baza de date (`client`, `designer`, `commercial`, `technical`, `admin`). Frontendul nu are login. Variante:
   - adăugăm login Supabase în frontend;
   - backendul acceptă un token de demo.
2. **CORS.**
   - `allow_headers` permite doar `Authorization`, `Content-Type` și `Accept`. Headerul nostru `X-Demo-Role` pică la preflight, așa că trebuie scos din frontend.
   - Originea implicită e `http://localhost:3000`, dar Vite rulează pe `5173`. Se setează din `CORS_ORIGINS`.
   - `DELETE` nu e permis.
3. **`POST /agent` respinge câmpuri în plus** (`extra="forbid"`). `forwardedProps` trebuie să fie exact:
   - `{ project_id, expected_version_id, action: design|estimate|documentation, selected_component_ids, order_id? }`;
   - fără `role`, `trigger` sau `a2ui_action`.
   - `threadId` trebuie creat întâi cu `POST /projects/{id}/threads`. `threadId` și `runId` sunt UUID-uri.
4. **Răspunsul la formulare** nu merge prin `forwardedProps`, ci prin `RunAgentInput.resume = [{ interrupt_id, status, payload: { approved } }]`.

## AG-UI și A2UI

| | Frontend (acum) | Backend |
|---|---|---|
| Progres | `STEP_STARTED` cu nume de pași | `CUSTOM workflow.stage { stage }`; nodurile sunt `authorize`, `design`, `approve`, `apply`, `prepare`, `pricing`, `price`, `documentation` |
| Text | streamed pe bucăți | un singur `TEXT_MESSAGE_CONTENT`, la final |
| Stare | `STATE_SNAPSHOT` / `STATE_DELTA` | la fel: snapshot la început, apoi delta și snapshot la final |
| A2UI | format simplificat, `CUSTOM a2ui.surface`, catalog de 11 componente | **A2UI v0.8 oficial** (`surfaceUpdate` + `beginRendering`) ca `CUSTOM a2ui`; o singură suprafață, confirmarea „Confirmă modificarea / Respinge” |
| Urme A2A/MCP | `CUSTOM activity` | nu există |
| Erori | `RUN_ERROR` cu cod | `RUN_ERROR` cu `workflow_failed` sau `quota_exhausted` |

Adaptorul A2UI din frontend (`src/api/a2uiAdapter.ts`) trebuie să traducă formatul v0.8 în `ConfirmationDialog`. Formularele de buget, variante de preț și materiale nu vin de la backend. Le păstrăm locale (REST), sau backendul le adaugă.

## Snapshotul

| Câmp | Frontend | Backend |
|---|---|---|
| proiect | `project_id`, `version_id` | + `name`, `version_number` |
| cerințe | `description`, `budget` | + `mandatory_requirements`, `flexible_preferences`; `budget` mereu prezent |
| cameră | `geometry { outline_mm, height_mm, openings }`, `reconstruction`, `assets` | **cutie**: `{ width_mm, height_mm, depth_mm, measurements_status, model_url }`. Fără uși, ferestre, cameră în L sau reconstrucție |
| corp | `label`, `dimensions_mm` | `name`, `parameters { width_mm, height_mm, depth_mm, shelves, doors, material_id, back_material_id }` |
| piesă | `label`; tipuri `top`, `bottom`, `drawer_front`, `handle`, `rail`, `plinth`… | `name`; tipuri `side`, `horizontal`, `back`, `shelf`, `door`; plus `edge_banding`, `drillings`. ID-uri UUID stabile (uuid5) |
| validare | `component_ids[]` | `component_id` (unul singur) |
| estimare | `preliminary`, `calculating`, `valid`, `stale`, `incomplete` | `{ status: "pending" }` sau `{ id, status, total_minor, budget_difference_minor, demo, pricing_basis }` |
| cotă AI | `available`, `warning`, `quota_exhausted` | `available`, `quota_exhausted` + `reserved_tokens` |

Rotația corpului trebuie să fie 0 (`UNSUPPORTED_ROTATION`). Generatorul de dulap e mai simplu decât mock-ul: polițe egale și uși, fără sertare, bară de haine sau mânere.

## Rutele

**Merg aproape la fel:** `GET/POST /projects`, `GET /projects/{id}`, `GET /projects/{id}/versions`, `GET /projects/{id}/ai-usage`, `GET /orders/{id}`.

**Merg, cu alt corp de cerere:**

- **`PATCH /projects/{id}/components/{component_id}`**
  - ID-ul trebuie să fie al unei **piese**, nu al corpului.
  - Corpul e `{ expected_version_id, idempotency_key, material_id? | furniture_parameters? }`.
  - Redimensionarea trimite toți `parameters` ai corpului.
  - **Mutarea nu există**, deci tragerea corpului în scenă nu are rută.
- **`POST /projects/{id}/room/confirm`**: `{ expected_version_id, idempotency_key, room: { width_mm, height_mm, depth_mm, measurements_status } }`.
- **`POST /projects/{id}/versions/restore`**: cere și `idempotency_key`. Lista de versiuni are câmpurile tabelei: `version_number`, `parent_version_id`, `restored_from_version_id`, `source`, `change_description`.
- **`POST /projects/{id}/estimate`**: `{ expected_version_id, idempotency_key, thread_id }`. **Întoarce un stream AG-UI**, nu un snapshot.
- **`POST /projects/{id}/assets`**: un singur câmp `file` (nu `files`). Întoarce `{ asset_id }`, nu snapshot.
- **`POST /projects/{id}/quotes`**: cere `estimate_id`, o estimare `complete` și camera confirmată. Întoarce rândul din tabelă: total, TVA, `specifications_snapshot`, `valid_until`, PDF ca asset. Fără linii defalcate și fără servicii incluse.
- **`POST /quotes/{id}/accept`**: `{ idempotency_key, accepted: true }`, fără datele clientului. Întoarce comanda cu status `documentation_pending`.
- **`POST /projects/{id}/ai-access-requests`**: cere `requested_tokens`.

**Există doar în backend:**

- Rute noi pentru flux:
  - `POST /projects/{id}/furniture`: adăugare manuală de corp;
  - `PATCH /projects/{id}/requirements`;
  - `POST /orders/{id}/documentation`: pornește agentul tehnic, tot ca stream;
  - `POST /documentation/{package_id}/review`: aprobare tehnică;
  - `POST /documentation/{package_id}/release`: producția.
- Plăți și facturi: `POST /orders/{id}/accounting/payments` (plata o înregistrează atelierul, cu dovadă bancară; nu există plată demo) și facturi.
- Alternative și transport: alternative de buget și `candidates/{id}/commit`, oferte de transport.
- Administrare: catalog, roluri, membri, vederea comercială.
- Documente: `GET /assets/{id}/download` întoarce un URL semnat.

**Le folosește frontendul, dar nu există în backend:**

- `GET /orders`, adică lista de comenzi din atelier;
- `GET /inventory`;
- aprovizionarea propusă de agent cu emailul către furnizor, plus aprobarea ei;
- `GET /quotes/{id}`;
- `DELETE` pe asset;
- lista globală de cereri AI (există doar per proiect);
- câmpurile vizuale ale materialelor: `GET /materials` dă `{ id, name, thickness_mm, sheet_*, grain_required, properties }`, fără culoare sau textură.

## Schema din Supabase

`context/schema.md` și `DB_description.md` din branch sunt practic identice (61 de tabele). Modelele SQLAlchemy implementează 54 dintre ele. Lipsesc:

- `checkpoint_*`, pe care le creează LangGraph la `setup_checkpoints`;
- `furniture`, `components`, `rooms`, `project_requirements`: acestea stau în JSON, în `project_versions.snapshot`, nu în tabele separate.

**Atenție:** dacă baza din Supabase a fost creată manual după `schema.md`, nu se va potrivi cu migrările Alembic ale backendului. Baza trebuie creată cu `alembic upgrade head` (plus `setup_checkpoints` și `seed`) pe Supabase. Migrarea `integrity_and_supabase_rls` pune și politicile RLS.

## Cine ce face

**Frontend (noi): gata.**

- **Adaptorul** `frontend/src/api/dani.ts` implementează aceeași interfață `Backend` ca mock-ul și traduce:
  - snapshotul (cutia camerei → contur, `name`/`parameters` → etichete și dimensiuni, `component_id` → `component_ids`, mesajele de validare în română);
  - A2UI v0.8 → `ConfirmationDialog`, cu lista schimbărilor citită din candidat (`GET /projects/{id}/candidates/{cid}`);
  - `workflow.stage` → pașii din chat și urma A2A din jurnal;
  - thread-urile (`POST /projects/{id}/threads`, unul pentru chat, separate pentru estimare și documentație) și `forwardedProps`;
  - confirmarea și respingerea prin `RunAgentInput.resume`; o propunere rămasă deschisă e respinsă automat înaintea unui mesaj nou;
  - estimarea și documentația ca stream, oferta cu `estimate_id`, acceptarea cu `{ accepted: true }`;
  - aprobarea tehnică și producția prin `package_id`; avansul înregistrat de atelier prin `/accounting/payments`, cu dovadă încărcată ca asset.
- **Login:** ecran de login Supabase în frontend (email + parolă), rolurile din `GET /me`. Fără modificări în backend.
- **Mock-ul rămâne**: fără `VITE_API_URL` totul merge ca înainte.
- **Ascunse pe backendul real** până apar rutele (`frontend/src/api/capabilities.ts`, se pornesc cu `VITE_CAP_*`): mutarea și rotirea corpului, camera în L, ușile și ferestrele, reconstrucția din poze, stocul și aprovizionarea, plata demo, costurile interne.
- Ce ține adaptorul local, în `localStorage`, pentru că backendul nu are rută: lista de comenzi a browserului (până la `GET /orders`), legătura ofertă → proiect (până la `GET /quotes/{id}`), datele clientului de la acceptare, pozele încărcate.

Testat cap-coadă contra unui server care imită exact formatul de pe fir al backendului (din `routes.py`, `projects.py`, `a2ui.py`): cameră, buget, propunere confirmată și respinsă, propunere invalidă, editare de material, undo/redo, estimare, ofertă, acceptare, documentație, aprobare tehnică, avans, producție, descărcare document, login și logout. Pe backendul adevărat încă nu a rulat (cere Postgres, Supabase și chei LLM).

**Backend (Dani / agentul lor):** punctele din `context/BRIEF-AGENT-BACKEND.md`. Obligatorii pentru demo:

- bug-ul cu blocajele fixe (altfel aprobarea tehnică dă mereu 422);
- CORS pentru portul 5173;
- `GET /orders` (fără el, atelierul vede doar comenzile făcute din același browser);
- `GET /quotes/{id}`;
- conturile demo.

**Mutarea și rotirea corpului** se fac în frontend (tragere în scenă, butonul „Rotește 90°”). Backendul primește doar poziția și rotația finale într-un singur `PATCH` și le validează și salvează (punctul 6 din brief). Rotația se cere doar în multipli de 90°. Până atunci, pe backendul real tragerea și rotirea sunt ascunse.
