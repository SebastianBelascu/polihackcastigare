# Brief pentru agentul de cod din backend

Ești în repo-ul `polihackcastigare`, branch-ul `backend_dani`, folderul `backend/`. Frontendul e pe branch-ul `frontend`, în `frontend/`. Contractul lui e în `frontend/src/contract/` (`snapshot.ts`, `agui.ts`, `a2ui.ts`), iar rutele apelate sunt în `frontend/src/api/http.ts`.

Scopul: frontendul să ruleze pe backendul real pentru demo. **Frontendul se adaptează la aproape tot contractul existent.** Aici sunt doar schimbările de care are nevoie din backend, în ordinea priorității.

Adaptorul din frontend e deja scris (`frontend/src/api/dani.ts`) și folosește contractul vostru așa cum e azi. Loginul se face în frontend, direct pe Supabase Auth; backendul primește doar JWT-ul. Pentru pornire: `VITE_API_URL`, `VITE_SUPABASE_URL` și `VITE_SUPABASE_ANON_KEY` în `frontend/.env.local`.

## Reguli

- Nu slăbi securitatea existentă:
  - JWT Supabase pe toate rutele publice;
  - roluri din baza de date și `project_access`;
  - `extra="forbid"` pe contracte;
  - verificarea `expected_version_id` (409) și cheile de idempotență;
  - RLS-ul din migrări.
- Orice schimbare de schemă se face cu o migrare Alembic nouă. Nu modifica migrările existente.
- Testele existente (`pytest`) trebuie să treacă. Adaugă câte un test pentru fiecare punct de mai jos, în stilul din `tests/`.
- Nu schimba formatul AG-UI sau A2UI existent. Frontendul îl traduce el (vezi „Ce nu trebuie schimbat”).

## P0: fără astea demo-ul nu merge cap-coadă

### 1. Aprobarea tehnică nu poate reuși niciodată

`services/documents.py::order_context` adaugă mereu blocajul *„Hardware drilling specifications and joint tolerances need technical definition”*. Cu reguli demo îl adaugă și pe *„Demo construction rules…”*. `generate_package` le copiază în `manifest["blockers"]`. Mai departe:

- `POST /documentation/{id}/review` cu `approved` întoarce 422 cât timp există blocaje;
- `POST /documentation/{id}/release` cere aprobare fără blocaje.

Prin urmare producția nu poate porni niciodată.

**Cerință:** separă **avertismentele** (limitări cunoscute ale șablonului, pe care tehnicianul le poate accepta) de **blocaje** (lipsă stoc, piesă mai mare decât placa, validare picată). Pune avertismentele în `manifest["warnings"]`; doar `manifest["blockers"]` blochează aprobarea.

**Acceptare:** un test care parcurge comanda → pachet → `review approved` → plată confirmată → `release` și obține `production_job_id`.

### 2. CORS pentru dev

Frontendul rulează pe `http://localhost:5173` (Vite). Adaugă originea la valoarea implicită din `core/config.py::cors_origins`, păstrând `localhost:3000`. Actualizează și `.env.example`.

### 3. `GET /orders`: lista de comenzi pentru atelier

Ecranul atelierului începe cu lista de comenzi.

- **Vizibilitate:**
  - `admin` vede tot;
  - un membru cu rolurile `technical`, `commercial` sau `designer` vede comenzile proiectelor la care e membru;
  - un client își vede propriile comenzi.
- **Răspuns:** listă, cea mai nouă prima. Fiecare element are câmpurile din `GET /orders/{id}`, plus:
  - `project_id`, `project_name`;
  - `paid_minor` (suma plăților `confirmed`);
  - `package_id` și `package_status` ale celui mai nou pachet de documentație, sau `null`;
  - `production_job_id` sau `null`.
- **Detaliu:** completează și `GET /orders/{id}` cu aceleași câmpuri. Frontendul are nevoie de `package_id` ca să cheme review și release. (Azi îl ia din `GET /orders/{id}/documents`, care merge doar pentru rolurile tehnice; `paid_minor` îi trebuie ca să arate dacă avansul e confirmat.)

### 4. `GET /quotes/{id}`

Același format ca un element din `GET /projects/{id}/quotes`, cu aceeași autorizare ca proiectul. Frontendul reîncarcă oferta după refresh.

### 5. Utilizatori demo cu roluri

Rolurile se dau acum cu `python -m app.cli.manage grant-role <user_id> <role>`, după primul `GET /me`. Pentru demo e nevoie de un pas documentat, fără cod nou de autentificare:

- în `README.md`, pașii pentru 2 conturi Supabase demo: un client și un cont de atelier cu `designer` + `commercial` + `technical`;
- opțional, o comandă `manage grant-role-by-email <email> <role>`.

## P1: funcții pe care UI-ul le are deja

### 6. Mutarea și rotirea corpului (poziția finală vine din frontend)

Tragerea și rotirea se fac în frontend. La final, frontendul trimite **o singură cerere** cu poziția și rotația finale. Backendul nu are nevoie de logică de tragere; trebuie doar să accepte valoarea, s-o valideze și s-o salveze ca versiune nouă. Acum nu există nicio rută care să schimbe `position_mm`, iar `validate` respinge orice rotație (`UNSUPPORTED_ROTATION`).

**Cerință:**

- **Câmpuri noi în `ComponentEdit`:** `position_mm: Vector | None` și `rotation_rad: Vector | None`.
  - Se aplică întregului corp din care face parte piesa (orice ID de piesă al corpului).
  - Componentele nu se modifică; ele sunt relative la corp.
- **Rotația:** permite doar rotația pe Y în multipli de π/2 (0, π/2, π, 3π/2), cu toleranță 1e-6. Rotația pe X sau Z ori alte unghiuri dau 422 `UNSUPPORTED_ROTATION`.
- **Validarea pentru corpuri rotite:**
  - Amprenta în plan e dreptunghiul `width × depth` rotit în jurul originii corpului (colțul spate-stânga-jos). La 90° și 270°, lățimea și adâncimea se inversează pe axe.
  - Verificările de încăpere în cameră și coliziune folosesc această amprentă.
- **La eșec:** 422 cu `issues`, ca la celelalte editări.

**Acceptare:** teste pentru:

- mutare validă: versiune nouă, aceleași ID-uri de piese;
- mutare în afara camerei: 422;
- rotire la π/2 care încape: versiune nouă;
- rotire la π/2 care iese din cameră: 422;
- rotire la 0,3 rad: 422.

Dacă nu e timp, minimul acceptabil e doar `position_mm`, cu rotația 0. Fără acest punct, frontendul dezactivează pe backendul real tragerea și butonul „Rotește 90°”.

### 7. Datele vizuale ale materialelor

`GET /materials` trimite `properties.color`. Frontendul mai are nevoie de câteva câmpuri, doar în date (seed / catalog admin), fără schimbare de schemă:

- `properties.display_name`: numele pentru client, în română (de ex. „PAL Stejar natur”);
- `properties.texture`: `"wood"` sau `"flat"`;
- `properties.kind`: `"board"` (corp și uși) sau `"back"` (spate).

### 8. Răspuns la estimare când nu se poate calcula

Dacă `prepare_estimate` aruncă 422 (fără mobilier, validare picată, prețuri lipsă), stream-ul trimite doar `RUN_ERROR workflow_failed`. Trimite în `RUN_ERROR` un `code` mai precis (`no_furniture`, `invalid_design`, `pricing_unavailable`) și un `message` în română pentru client. Fără detalii interne.

## P2: dacă rămâne timp (cresc scorul la jurizare)

### 9. Urma A2A/MCP vizibilă în UI

Juriul cere ca rolul protocoalelor să fie explicat (`judge_requirements.md`, „Interoperability”). Frontendul are un jurnal „Ce fac agenții”.

**Cerință:** în `/agent`, emite evenimente `CUSTOM` cu numele `activity`:

```json
{ "protocol": "A2A", "from": "langgraph", "to": "pricing", "method": "message/send", "summary": "Estimare manoperă pentru versiunea 4" }
```

- Momente: la fiecare `call_agent` (trimitere și rezultat) și la fiecare tool MCP apelat.
- Fără prompturi, fără tokenuri și fără costuri interne.
- Numele agenților sunt cele din `/internal/agents/{name}`.

### 10. Uși și ferestre în cameră

`Room` e o cutie. Opțional, adaugă câmpul `openings: [{ id, type: "door" | "window", wall: "back" | "left" | "right" | "front", offset_mm, width_mm, height_mm, sill_mm? }]`. În `validate`, adaugă două erori:

- `BLOCKS_DOOR`: corpul stă în zona de deschidere a ușii (adâncime = lățimea ușii);
- `COVERS_WINDOW`: corpul e mai înalt decât pervazul în dreptul ferestrei.

### 11. Plată demo

`POST /orders/{id}/payment/demo-confirm`, activ **doar** când `settings().demo_payments` e `True` (implicit `False`). Creează un `Payment` `confirmed` cu `verification_evidence = {"source": "demo"}` pentru `deposit_required_minor` (sau 1 ban dacă e 0). Doar proprietarul proiectului îl poate apela.

## Ce nu trebuie schimbat (frontendul se adaptează)

- A2UI v0.8 (`surfaceUpdate` / `beginRendering` ca `CUSTOM a2ui`) și reluarea prin `RunAgentInput.resume`.
- `CUSTOM workflow.stage` în loc de `STEP_STARTED`; textul trimis o dată, la final.
- Crearea thread-ului cu `POST /projects/{id}/threads`; `forwardedProps` exact cum e acum.
- Numele de câmpuri din snapshot (`name`, `parameters`, `component_id` în issues etc.).
- Estimarea ca stream AG-UI; `idempotency_key` pe restore; upload cu un singur `file`.
- Acceptarea ofertei fără datele clientului.

## Cum predai

Un commit per punct, cu mesajul `P0-1: …`, `P1-6: …` etc. La final, `pytest` verde și un paragraf în `backend/README.md`, „Integrare frontend”, cu pașii de pornire pentru demo: migrări, seed, conturi, variabile de mediu.
