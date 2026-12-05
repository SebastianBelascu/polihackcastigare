# cotă: frontend

Configurator de mobilă la comandă, agent-native. Clientul își descrie mobilierul în chat, îl vede în camera lui și primește o ofertă. Atelierul aprobă documentația, aprovizionarea și producția.

Frontendul respectă împărțirea din `context/FRONTEND.md` și `context/BACKEND.md`: vorbește doar **AG-UI** (`POST /agent`), **A2UI** și **REST**. Nu apelează niciodată A2A sau MCP direct. LangGraph, cei trei agenți (design, ofertare, documentație și execuție) și calculele deterministe stau în backend.

## Pornire

```bash
npm install
npm run dev        # http://localhost:5173
```

Fără nicio configurare, aplicația rulează cu **backendul simulat** din browser (`src/mock/`). Simularea respectă același contract ca backendul real: aceleași rute, aceleași câmpuri, aceleași evenimente AG-UI. În bara de sus apare eticheta „Demo · backend simulat”.

## Conectarea backendului real

```bash
cp .env.example .env.local
# în .env.local:
VITE_API_URL=http://localhost:8000
```

Atât e nevoie. `src/api/index.ts` alege implementarea:

| Variabilă | Efect |
|---|---|
| `VITE_API_URL` lipsă | backend simulat (mock) |
| `VITE_API_URL=http://…` | REST pe `{URL}/…`, AG-UI pe `{URL}/agent` (SSE) |
| `VITE_AGENT_PATH` | altă cale pentru AG-UI (implicit `/agent`) |
| `VITE_API_TOKEN` | trimis ca `Authorization: Bearer …` |
| `VITE_MOCK=1` | forțează mock-ul chiar dacă URL-ul e setat |
| `VITE_MOCK_SPEED=0` | mock fără întârzieri (teste) |

Fiecare cerere poartă și `X-Demo-Role: client|staff`, din comutatorul Client / Atelier. Autorizarea reală rămâne a backendului; frontendul doar ascunde ce nu e permis.

Dacă backendul folosește alte nume de câmpuri sau alte rute, se schimbă un singur loc: `src/api/http.ts` (rute) sau `src/api/a2uiAdapter.ts` (formatul A2UI). Restul aplicației vede doar interfața `Backend` din `src/api/backend.ts`.

## Contractul, pe scurt

Tipurile de pe fir sunt în `src/contract/`, cu nume snake_case, exact cum le produce Pydantic.

- **`snapshot.ts`**: `ProjectSnapshot` (proiect, cameră, mobilier, validare, estimare, cotă AI, interacțiune în așteptare), versiuni, materiale, ofertă, comandă, erori. Lungimi în mm, unghiuri în radiani, bani în bani (unități minore, RON).
- **`agui.ts`**: `RunAgentInput` și evenimentele AG-UI. Contextul aplicației merge în `forwardedProps`: `project_id`, `expected_version_id`, `selected_component_ids`, `role`, plus `a2ui_action` (răspunsul la un formular) sau `trigger` (`session_start`, `order_paid`).
- **`a2ui.ts`**: catalogul de componente pe care agentul le poate cere (BudgetForm, RoomDimensionsForm, MaterialSelector, PriceOptions, ValidationIssues, ConfirmationDialog, QuotaNotice, VersionHistory, QuoteSummary, FurnitureViewer, ComponentInspector) și acțiunile lor.

Evenimente CUSTOM ascultate: `a2ui.surface`, `a2ui.delete`, `activity` (urme A2A/MCP/LangGraph pentru jurnal), `order.updated`.

Reguli pe care le respectă frontendul:

- Snapshotul din backend e sursa adevărului. Selecția, previzualizarea la tragere și vederea camerei sunt doar stare locală.
- Orice scriere trimite `expected_version_id`. La `409` frontendul reîncarcă snapshotul și anunță utilizatorul.
- Prețul nu se calculează în frontend; se afișează starea estimării (`preliminary`, `calculating`, `valid`, `stale`, `incomplete`).
- Undo/Redo înseamnă `POST /versions/restore` cu ținta explicită; restore creează o versiune nouă.
- Piesele au ID-uri stabile; chip-ul de selecție din chat („Ușa 2 · Dulap 1”) trimite ID-urile în `selected_component_ids`.

Ce nu e încă în documentele echipei e marcat `PROPUNERE` în cod și listat în `context/INTREBARI-BACKEND.md`.

## Structura

```
src/
  config.ts             citește .env (mock sau backend real)
  contract/             tipurile de pe fir: snapshot, AG-UI, A2UI
  api/
    backend.ts          interfața Backend + AgentClient
    http.ts             implementarea reală: fetch + SSE pentru AG-UI
    a2uiAdapter.ts      validează suprafețele A2UI primite
    session.ts          rolul curent și headerele
    index.ts            alege mock sau http
  state/
    store.ts            starea UI (zustand)
    actions.ts          tot ce face UI-ul: REST, rulare agent, aplicarea evenimentelor
    patch.ts            JSON Patch pentru STATE_DELTA
  three/                scena 3D (R3F): desenează orice piesă din contur + grosime
  ui/
    parts/              chat, inspector, bara de preț, versiuni, jurnal, randarea A2UI
    steps/              Camera, Mobilierul, Oferta, Comanda
    workshop/           ecranul atelierului
  mock/                 backendul simulat; se poate șterge când există backendul real
    workflow.ts         „LangGraph” simulat: emite evenimente AG-UI
    agents/             agentul de design, de ofertare, de documentație și execuție
    engine/             validare, BOM, nesting, preț, documente (DXF, CSV)
```

## Ce se poate arăta în demo

1. **Camera**: poze (reconstrucție simulată, cu status) sau cote scrise de mână, dreptunghi ori L, cu uși și ferestre.
2. **Mobilierul**: „vreau un dulap cu bară de haine și sertare”. Click pe o ușă, apoi „fă ușa mai lată cu 10 cm”: agentul cere confirmare și creează versiunea nouă. „Mai ieftin” dă variante de preț. „20 de dulapuri într-un metru” e refuzat cu explicație și alternativă. Inspectorul permite editare manuală fără AI (dimensiuni, material, rotire, mutare prin tragere).
3. **Oferta** legată de versiune, cu TVA, servicii incluse și valabilitate.
4. **Comanda**: plată demo, apoi agentul de execuție generează documentele preliminare.
5. **Atelier** (comutatorul din dreapta sus): aprobare tehnică, aprovizionare propusă de agent și aprobată de om, pornirea producției doar cu stoc, costuri interne, cereri de acces AI. Tabul „Cum lucrează sistemul” are tabelul de capabilități.

Butonul cu puls din bara de sus deschide jurnalul „Ce fac agenții”: fiecare eveniment AG-UI, suprafață A2UI, apel REST și urmele A2A/MCP trimise de backend.

Cod vechi (prima versiune, înainte de aliniere): `legacy/`.
