# cotă: frontend

Configurator de mobilă la comandă, agent-native. Merge complet **fără backend**: agenții sunt simulați în browser și emit exact evenimentele pe care le va trimite backendul real.

```bash
npm install
npm run dev        # http://localhost:5173
```

## Ce se poate arăta

1. **Camera**: încarci poze sau alegi o formă (dreptunghi / L). Agentul de cameră estimează cotele și cere confirmarea lor printr-un formular **A2UI**.
2. **Mobilierul**: scrii în chat ce vrei („un dulap mare și un birou”). Agentul de design pune corpurile parametrice în cameră (**AG-UI STATE_DELTA**). Corpurile se trag cu mouse-ul, se lipesc de pereți și sunt validate: nu ies din cameră, nu se suprapun, nu blochează ușa sau fereastra. Prețul și termenul se recalculează live. Termenul îl calculează agentul de stocuri, la cererea agentului de design (**A2A**).
3. **Oferta**: defalcare de preț cu marja firmei, discount limitat la 10%, lista de debitare, PDF prin print.
4. **Plata** (simulată): agentul de documentație generează CSV-ul de debitare, G-code-ul CNC și schița de montaj, apoi verifică stocul.
5. **Atelier** (comutatorul din dreapta sus): dacă lipsesc materiale, agentul de furnizori scrie emailul, iar atelierul îl aprobă (**HITL**). Comanda se acceptă în producție doar cu stocul complet. Tabul „Cine ce poate face” conține tabelul de capabilități cerut în challenge.

Bara de jos, „Activitatea agenților”, arată în timp real fiecare eveniment AG-UI, formular A2UI, apel A2A și apel de tool MCP.

## Structura

```
src/
  types.ts              modelul de date (mm, plan X/Z, Y în sus)
  store.ts              starea aplicației (zustand) + aplicarea evenimentelor AG-UI
  agents/
    protocol.ts         CONTRACTUL cu backendul: evenimente, SharedState, A2UI
    transport.ts        mock acum; HTTP/SSE când setezi VITE_AGENT_URL
    mockAgents.ts       agenții simulați (se aruncă după ce există backend)
    runtime.ts          runAgent() / submitSurface()
  lib/
    catalog.ts          „DB”: module, materiale, stoc, reguli de business
    geometry.ts         pereți, coliziuni, snap, amplasare automată
    pricing.ts          listă de debitare, preț, verificare stoc
  components/           Scene3D (R3F), RoomPlan (SVG), Chat, A2UISurface, ActivityLog
  steps/                ecranele: Room, Design, Offer, Order, Workshop
```

## Legarea backendului

Creează `.env.local`:

```
VITE_AGENT_URL=http://localhost:8000
```

Frontendul face `POST {VITE_AGENT_URL}/agents/{agent}` cu body `RunInput` (vezi `src/agents/protocol.ts`), unde `agent` e unul dintre `vision | design | supply | offer | docs | supplier`. Răspunsul trebuie să fie `text/event-stream`, cu câte un eveniment JSON pe fiecare linie `data:`:

| Eveniment | Ce face în UI |
|---|---|
| `RUN_STARTED` / `RUN_FINISHED` / `RUN_ERROR` | indicatorul „lucrează…” |
| `TEXT_MESSAGE_START/CONTENT/END` | mesaj în chat, afișat pe măsură ce vine |
| `TOOL_CALL_START/ARGS/END` | apare în jurnal ca apel MCP |
| `STATE_DELTA` (JSON Patch pe `SharedState`) | modifică camera, mobilierul, opțiunile, termenul |
| `STATE_SNAPSHOT` | înlocuiește tot `SharedState` |
| `CUSTOM name="a2ui"` | formular în chat; butoanele trimit `action` înapoi aceluiași agent |
| `CUSTOM name="a2ui_close"` | închide formularul |
| `CUSTOM name="a2a"` | doar pentru jurnal: un agent a delegat altui agent |
| `CUSTOM name="app"` | documente generate, status comandă, intrări în stoc |

`SharedState` = `{ room, modules, options, deliveryDays }`. Toate distanțele sunt în **milimetri**. Camera e un poligon axis-aligned în planul X/Z, iar golurile (uși, ferestre) se referă la peretele `vertices[i] → vertices[i+1]` prin `offset` și `width`.

Formularele A2UI de aici sunt un **subset simplificat** (`text`, `number`, `choice`, `textarea` + acțiuni). Dacă vreți renderer-ul oficial A2UI, se schimbă doar `components/A2UISurface.tsx`.
