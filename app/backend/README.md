# AI Furniture Manufacturing Platform — Backend

Backend agent-native pentru proiectare parametrică, estimare comercială și documentație de mobilier. Acest fișier descrie configurarea, contractele frontendului și limitele funcționalităților implementate.

Problema rezolvată, matricea de drepturi și acoperirea cerințelor juriului sunt descrise în [CAPABILITIES.md](CAPABILITIES.md).

## Stack și organizare

- FastAPI, Pydantic și SQLAlchemy/Alembic.
- PostgreSQL/Supabase Auth/Supabase Storage.
- OpenAI pentru Design, Pricing și Documentation & Execution.
- LangGraph cu checkpointing PostgreSQL și aprobare explicită înainte de commiturile AI.
- Endpointuri A2A distincte, tools MCP reale, streaming AG-UI și suprafețe A2UI v0.8.
- Panouri în mm, Y vertical, rotații XYZ în radiani, coordonate relative la părinte.
- Sume monetare în bani pentru RON; calcule intermediare cu Decimal.

## Structura proiectului și fluxul general

```text
backend/
├── app/
│   ├── main.py              # Compune aplicația și resursele de runtime
│   ├── core/                # Configurare, autentificare și autorizare
│   ├── database/            # Sesiuni SQLAlchemy și modele relaționale
│   ├── domain/              # Contracte și motoare deterministe
│   ├── services/            # Operații tranzacționale și integrări Storage
│   ├── agents/              # Execuția celor trei agenți OpenAI și serverele A2A
│   ├── protocols/           # Tools MCP și mesaje declarative A2UI
│   ├── workflows/           # Graful LangGraph și delegarea A2A
│   ├── api/                 # Rute REST și streaming AG-UI
│   └── cli/                 # Comenzi de inițializare și administrare
├── migrations/versions/     # Istoricul migrărilor bazei de date
└── tests/                   # Verificări de domeniu, acces și protocoale
```

Fiecare folder sursă are un `README.md` cu fișierele sale, responsabilitățile și fluxul implementat. Punctul de intrare rămâne `app.main:app`.

**Flux manual:** HTTP → autentificare și autorizare → servicii → contracte/motoare de domeniu → tranzacție DB → snapshot public.

**Flux AI:** AG-UI → LangGraph → agent A2A → tools MCP → servicii/motoare → candidat validat → confirmare A2UI/resume → versiune nouă. Estimarea continuă prin BOM/nesting, Pricing Agent și calcul determinist. După acceptarea ofertei, agentul tehnic coordonează generarea documentelor.

`app/database/models.py` definește domeniul relațional. Snapshoturile din `project_versions` sunt sursa geometriei; proiecțiile opționale `rooms/furniture/components/project_requirements` nu sunt duplicate în tabele separate. `app/domain/engines.py` conține geometria, validarea, BOM, nesting și calculele comerciale. Detaliile navigabile sunt în [app/README.md](app/README.md).

## Instalare

Python 3.13 este versiunea verificată local. Din directorul `backend/`:

```bash
python3.13 -m venv .venv
source .venv/bin/activate
python -m pip install -e '.[dev]' -c requirements.lock
cp .env.example .env
```

Completează `.env`:

| Variabilă | Rol |
|---|---|
| `DATABASE_URL` | Conexiune SQLAlchemy, prefix `postgresql+psycopg://` |
| `CHECKPOINT_DATABASE_URL` | Conexiune psycopg, prefix `postgresql://` |
| `SUPABASE_URL` | URL-ul proiectului Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | Cheie exclusiv server-side pentru Storage |
| `SUPABASE_STORAGE_BUCKET` | Bucket privat creat în Supabase |
| `OPENAI_API_KEY` | Acces provider AI |
| `SERVICE_TOKEN` | Secret aleator de minimum 32 caractere pentru transport intern și execution grants |
| `AGENT_BASE_URL` | Adresa la care serverul se poate apela pe sine, implicit `http://127.0.0.1:8000` |
| `DESIGN_MODEL`, `PRICING_MODEL`, `DOCUMENTATION_MODEL` | Modelele OpenAI pe agent |
| `CORS_ORIGINS` | Listă JSON cu originile frontendului |
| `DEFAULT_QUOTA_TOKENS`, `MAX_OUTPUT_TOKENS`, `MAX_AGENT_STEPS` | Limite de consum și execuție |

Folosește conexiune PostgreSQL directă sau pooler în session mode, cu TLS potrivit infrastructurii. Checkpointerul nu se configurează prin transaction-mode pooling. Contul DB al backendului trebuie să poată executa operațiile autorizate server-side peste tabelele cu RLS.

Inițializare și pornire:

```bash
alembic upgrade head
python -m app.cli.setup_checkpoints
python -m app.cli.seed
python -m app.cli.dev
```

`app.cli.dev` pornește patru procese: API-ul (LangGraph, MCP, AG-UI, REST) pe portul 8000 și câte un server A2A pentru fiecare agent: design pe 8101, pricing pe 8102, documentație pe 8103. Liniile de log sunt prefixate cu numele procesului, iar credențialele din URL-uri sunt mascate. Agenții pot rula și separat:

```bash
uvicorn app.main:app --host 127.0.0.1 --port 8000      # API
python -m app.agents.server design                      # http://127.0.0.1:8101
python -m app.agents.server pricing                     # http://127.0.0.1:8102
python -m app.agents.server documentation_execution     # http://127.0.0.1:8103
```

Adresele se schimbă cu `DESIGN_AGENT_URL`, `PRICING_AGENT_URL`, `DOCUMENTATION_AGENT_URL` și `MCP_URL`. Implicit, `MCP_URL` este `AGENT_BASE_URL + /mcp/`.

`seed` creează idempotent roluri, materiale, furnizor, limite constructive și politici **demo**. Aceste tarife și limite nu reprezintă un catalog industrial verificat. Cota fiscală demo este explicit 0; configurează politica firmei înainte de utilizare comercială.

OpenAPI: `http://127.0.0.1:8000/docs`. Liveness: `GET /health`.

## Autentificare și administrare

Frontendul autentifică utilizatorul prin Supabase Auth și trimite `Authorization: Bearer <access_token>` către backend. Sunt verificate semnătura JWKS ES256/RS256, issuer, audience și expirarea. Proiectele Supabase cu chei JWT legacy HS256 trebuie migrate la signing keys asimetrice.

Primul `GET /me` creează profilul local asociat identității Supabase. Rolurile sunt citite din DB, nu din metadatele editabile ale utilizatorului.

Bootstrap admin, executat local de operatorul infrastructurii:

```bash
python -m app.cli.manage grant-role UUID_UTILIZATOR admin
```

Ulterior se folosesc `/admin/roles`, `/projects/{id}/members` și `/admin/catalog/{resource}`. Resursele administrabile sunt materialele, furnizorii, ofertele, accesoriile, inventarul, resturile, regulile, tarifele, utilajele și transportatorii. Regulile și prețurile se introduc ca versiuni noi.

RLS este activat pentru tabelele proprii, fără politici de scriere directă din browser. Backendul este punctul de autorizare. Cheia `service_role` și conexiunile DB nu sunt furnizate frontendului. Migrarea adaugă FK spre `auth.users` numai în instanțele unde această tabelă există.

## Integrare frontend

### Proiecte și geometrie

1. `POST /projects` cu `name` și opțional `requirements`.
2. `GET /materials` pentru ID-urile reale din catalog.
3. `POST /projects/{id}/threads` pentru un thread autorizat.
4. `GET /projects/{id}` pentru snapshotul public.
5. Selecția din canvas trimite ID-uri de componente din snapshot, nu UUID-uri Three.js.

Editări deterministe disponibile:

- `POST /projects/{id}/furniture`.
- `PATCH /projects/{id}/components/{component_id}`.
- `PATCH /projects/{id}/requirements`.
- `POST /projects/{id}/room/confirm`.
- `GET /projects/{id}/versions` și `GET /projects/{id}/versions/{version_id}`.
- `POST /projects/{id}/versions/restore` cu țintă explicită.

Mutațiile acceptă `expected_version_id` și `idempotency_key`. Un conflict returnează 409. Restore creează o versiune nouă; frontendul poate construi Undo/Redo cu ținte explicite.

Șablonul implementat este un dulap dreptunghiular din panouri de 18 mm și spate de 3 mm, cu polițe și uși. Schimbările dimensionale folosesc `furniture_parameters` complet; o schimbare individuală de material folosește `material_id`. Nu există editare liberă de mesh sau drag geometric arbitrar.

### AG-UI

`POST /agent` consumă `RunAgentInput` din SDK-ul AG-UI. Exemplu:

```json
{
  "threadId": "UUID_THREAD_CREAT_DE_BACKEND",
  "runId": "UUID_NOU",
  "state": {},
  "messages": [{"id": "UUID_MESAJ", "role": "user", "content": "Schimbă această ușă în stejar"}],
  "tools": [],
  "context": [],
  "forwardedProps": {
    "project_id": "UUID_PROIECT",
    "expected_version_id": "UUID_VERSIUNE",
    "selected_component_ids": ["UUID_COMPONENTA"],
    "action": "design"
  }
}
```

Evenimente: lifecycle, `STEP_STARTED`/`STEP_FINISHED` pe fiecare nod al grafului (și `workflow.stage`, păstrat pentru compatibilitate), `TOOL_CALL_*` pentru apelurile de tool ale agentului (venite prin A2A streaming), `CUSTOM a2a.task` cu stările reale ale taskurilor A2A, `CUSTOM a2ui` cu suprafețele A2UI, snapshot inițial, delta RFC 6902 și snapshot final autoritativ, plus mesajul final al agentului. O propunere de confirmat încheie rularea cu `RUN_FINISHED.outcome = {type: "interrupt", interrupts: [...]}`; răspunsul vine în `RunAgentInput.resume`. Etapele sunt statusuri reale, nu procente de progres inventate. Textul final este emis după răspunsul agentului; streamingul token-cu-token OpenAI nu este implementat.

Frontendul nu poate injecta tools, prompturi de sistem sau stare internă prin `tools/context/state`. Backendul folosește contractele sale, istoricul autorizat și snapshotul persistent.

### Aprobare și A2UI

Orice candidat AI valid suspendă graful înainte de commit. Snapshotul final include `pending_interaction`, iar evenimentele custom `a2ui` conțin mesaje A2UI **v0.8 standard catalog**: `surfaceUpdate` și `beginRendering`, cu `Column`, `Text` și `Button`.

Frontendul randează suprafața și mapează `resolve_design_confirmation` la un nou request AG-UI pe același thread:

```json
{
  "threadId": "ACELASI_THREAD",
  "runId": "UUID_NOU_PENTRU_TRANSPORT",
  "messages": [],
  "tools": [],
  "context": [],
  "forwardedProps": {
    "project_id": "UUID_PROIECT",
    "expected_version_id": "VERSIUNEA_DIN_INTERACTIUNE"
  },
  "resume": [{
    "interruptId": "ID_INTERACTIUNE",
    "status": "resolved",
    "payload": {"approved": true}
  }]
}
```

Nu se trimite un mesaj natural „aprob” ca substitut al evenimentului explicit. `GET /threads/{id}` permite reîncărcarea istoricului și a interacțiunilor suspendate. `GET /projects/{id}/candidates/{candidate_id}` oferă geometria propusă pentru preview.

### Estimare, ofertă și documente

- AG-UI cu `action: "estimate"` rulează BOM → nesting → Pricing Agent → calcul determinist.
- `POST /projects/{id}/estimate` este o rută echivalentă care returnează tot stream AG-UI; body: `thread_id`, `expected_version_id`, `idempotency_key`.
- `GET /projects/{id}/estimates` expune numai prețurile autorizate. `GET /projects/{id}/commercial` este workspace comercial restricționat, cu evaluări și defalcări interne.
- `POST /assessments/{id}/review` permite aprobarea comercială autorizată.
- `POST /projects/{id}/quotes` primește `estimate_id`, `expected_version_id` și `idempotency_key`; generează idempotent oferta și PDF-ul în Storage.
- `GET /projects/{id}/quotes` listează ofertele publice ale proiectului.
- `POST /quotes/{id}/accept` cere `accepted: true` și `idempotency_key`.
- AG-UI cu `action: "documentation"` și `order_id` apelează agentul tehnic pe versiunea acceptată.
- Alternativ, `POST /orders/{id}/documentation` folosește același body și transport ca ruta de estimare.
- `GET /orders/{id}/documents` este restricționat la personal tehnic/designer/admin.
- `GET /assets/{id}/download` întoarce URL semnat pe 300 secunde, după verificarea drepturilor.
- `POST /documentation/{id}/review` și `/release` verifică pachetul exact, blocajele și aprobările.

Exporturile reale sunt BOM și cut list în Excel (.xlsx), DXF cu contururi și ID-uri, nesting JSON și raport PDF preliminar. Nu sunt generate programe CNC, găuri sau toleranțe inventate.

Prețurile folosesc plăci întregi și nesting euristic. Catalogul demo folosește alocații per panou pentru accesorii/canturi/ambalare, declarate în snapshotul public prin `pricing_basis`. Nu reprezintă o cuantificare completă a feroneriei industriale. Snapshotul expune și diferența față de buget; recomandările comerciale provin din agent.

`POST /projects/{id}/budget-alternatives` compară global până la trei materiale alese explicit, pentru componente selectate. Body: `expected_version_id`, `idempotency_key`, `allowed_material_ids`, `selected_component_ids`. Sunt comparate numai materiale cu aceeași clasă de prelucrare declarată și grosime; cerințele obligatorii textuale necesită clarificare înainte de substituții. Variantele mai ieftine sunt candidați validați cu preț preliminar, nu oferte. Acceptarea prin `/projects/{id}/candidates/{candidate_id}/commit` creează versiune nouă și necesită recalcularea completă a estimării înainte de ofertă. Nu există buclă AI autonomă până la încadrarea în buget.

### Quota și operare

- `GET /projects/{id}/ai-usage`.
- `GET/POST /projects/{id}/ai-access-requests`.
- `POST /ai-access-requests/{id}/review` cu rol autorizat; solicitantul nu își poate aproba singur cererea.
- `GET /runs/{id}` pentru statusul execuției.

Toate apelurile OpenAI rezervă atomic tokenuri și reconciliază usage-ul. La timeout cu consum necunoscut, rezervarea este taxată conservator. Retry-urile automate ale providerului sunt dezactivate. Nu este revendicată o limită exactă monetară de cost.

Un run eșuat se poate relansa printr-o cerere nouă cu `runId` nou. Un run suspendat se rezolvă prin resume. Reutilizarea unui `runId` returnează conflict pentru a preveni execuții duble.

## A2A și MCP

Fiecare agent este un server A2A separat. LangGraph, din API, este clientul A2A. Toate endpointurile sunt protejate cu `SERVICE_TOKEN`:

```text
http://127.0.0.1:8101/                              design (JSON-RPC A2A)
http://127.0.0.1:8102/                              pricing
http://127.0.0.1:8103/                              documentation_execution
{agent}/.well-known/agent-card.json                 Agent Card
{agent}/health                                      fără token
http://127.0.0.1:8000/mcp/                          tools MCP, în API
```

Un agent nu face nimic între cereri. La fiecare mesaj A2A creează un agent LangChain (`create_agent`), cu modelul OpenAI, tools MCP permise rolului și middleware pentru quota și log. Nodul LangGraph trimite mesajul neblocant și urmărește taskul până la un termen limită. Dacă procesul agentului nu răspunde, rularea se încheie cu `RUN_ERROR` cu codul `agent_unavailable`.

LangGraph citește Agent Card și folosește transportul JSON-RPC A2A din SDK. Stările taskurilor sunt tratate explicit și taskurile sunt persistate în DB. Agenții accesează tools prin client MCP HTTP, cu grants scurte pentru agent/run/proiect/versiune. LLM-ul nu primește secretul transportului și nu poate utiliza tool-urile altui rol.

Nu există Main Agent separat și nu există delegări recursive necontrolate. Istoricul conversației este transmis explicit din DB; contextId A2A nu este considerat memorie LLM automată.

## Funcționalități operaționale și integrări externe

- Înregistrare operațiuni și costuri reale: `/production/{id}/operations` și `/costs`.
- Înregistrare contabilă de plăți verificate uman pe baza unui asset de dovadă: `/orders/{id}/accounting/payments`. Nu inițiază și nu simulează transferuri bancare.
- Asociere facturi emise extern: `/orders/{id}/accounting/invoices`.
- Cotații de transport configurate și preliminare: `/projects/{id}/shipping-quotes`, pe densități și distanță declarată. Nu rezervă transportatori și nu includ greutatea necunoscută a feroneriei.

Reconstrucția CV din fotografii, formele neregulate, sertarele parametrice, planurile complete de găurire/cantuire, furnizorii live, webhookurile de plată, emiterea fiscală, trackingul live și CAM/postprocesoarele nu sunt implementate. Uploadul fotografiilor nu este prezentat drept reconstrucție.

Șablonul actual nu include specificații aprobate pentru îmbinări, găuriri și toleranțe; agentul tehnic le raportează ca blocaje. Pachetul rămâne preliminar și nu poate fi aprobat/lansat cât timp blocajele există. Nu există un endpoint care să ocolească această regulă.

## Verificare

```bash
pytest -q
ruff check app tests migrations main.py
alembic check
```

Verificări opționale pe un PostgreSQL **de test**, cu drept de creare schemă:

```bash
TEST_POSTGRES_URL=postgresql+psycopg:///furniture_platform_dev \
TEST_CHECKPOINT_URL=postgresql:///furniture_platform_dev \
pytest -q
```

Testul concurent creează și șterge o schemă proprie. Testul de protocoale folosește HTTP real pentru A2A, MCP și AG-UI și, dacă este configurat, checkpointer PostgreSQL real. Numai OpenAI și Storage sunt înlocuite controlat; se verifică toate cele trei agenții, HITL, prețul, oferta, documentele, quota și restricțiile de acces. Verificarea live Supabase Auth/Storage și OpenAI necesită credențialele echipei și nu este echivalentă cu aceste teste.

## Docker

```bash
docker build -t furniture-backend .
docker run --env-file .env -p 8000:8000 furniture-backend
```

Migrările, inițializarea checkpointurilor și seed-ul se execută explicit înainte de pornire. În container, `AGENT_BASE_URL` poate rămâne `http://127.0.0.1:8000`; conexiunile Supabase trebuie să fie accesibile din container. Imaginea rulează implicit numai API-ul. Agenții rulează din aceeași imagine, cu `python -m app.agents.server <agent>` și porturile 8101–8103. Pentru alte adrese se configurează `*_AGENT_URL` și `MCP_URL`.
