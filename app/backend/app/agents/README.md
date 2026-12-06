# Agents: cei trei specialiști AI

Fiecare agent este un **server A2A separat**, construit cu **LangChain**. LangGraph, din API, este clientul A2A. Un agent nu face nimic între cereri: lucrează doar când primește un mesaj A2A.

| Agent | Proces | Tools MCP |
|---|---|---|
| `design` | `python -m app.agents.server design` (:8101) | stare proiect cu `room_walls`, catalog (materiale, `component_types`, accesorii cu prețuri), reguli și șabloane (inclusiv `kitchen`), `propose_furniture` (cu `wall_index`/`offset_mm`, `modules`, mâner, uși de sticlă/oglindă, `rounded_end`, `custom` din `parts`, `extra_parts` și `lift_mm` pe orice șablon), `propose_component_changes`, `propose_move` (cu `rotation_deg`, `wall_index`), `propose_requirements`, validare |
| `pricing` | `python -m app.agents.server pricing` (:8102) | stare proiect, catalog, reguli, context de preț |
| `documentation_execution` | `python -m app.agents.server documentation_execution` (:8103) | proiect aprobat, `generate_document_package` |

`python -m app.cli.dev` pornește API-ul și toți agenții împreună.

## Fișiere

- `server.py`: aplicația A2A a unui agent: Agent Card, JSON-RPC, autentificare cu `SERVICE_TOKEN`, `/health`.
- `executors.py`: prompturile, schemele de rezultat, `run_agent` (agentul LangChain) și `FurnitureExecutor` (lifecycle-ul taskului A2A).
- `tools.py`: tools MCP transformate în tools LangChain. Tokenul de execuție este adăugat server-side și nu ajunge la model.
- `middleware.py`: `QuotaAndTrace`. Rezervă quota înainte de fiecare apel la model și o decontează cu usage-ul real. Oprește agentul dacă rularea nu mai e activă (de exemplu clientul a închis pagina). Scrie în log fiecare pas.

## Flux de execuție

1. LangGraph trimite mesajul prin `message/stream`, cu grantul de execuție și inputul, și primește actualizările taskului cât timp agentul lucrează.
2. `FurnitureExecutor` marchează taskul ca pornit și apelează `run_agent`.
3. `run_agent` verifică grantul și rularea, deschide clientul MCP spre API și oferă modelului numai tools permise rolului.
4. `create_agent` rulează bucla model → tools → model, în limita `MAX_AGENT_STEPS`. Fiecare apel la model trece prin `QuotaAndTrace`.
5. Răspunsul final este JSON-ul schemei rolului (`ProviderStrategy`). Este validat și publicat ca artefact A2A. Taskul este persistat.

## Ce se vede din afară, prin A2A

- **Streaming.** Agent Card-ul declară `streaming: true`. Fiecare apel de tool și rezultatul lui pleacă drept actualizare de stare a taskului (`working`, cu un `DataPart`): numele tool-ului, argumentele scurtate și doar statusul rezultatului.
- **`input-required`.** Când agentul de design nu poate continua fără client, taskul se încheie în `input-required`, cu întrebarea și formularul ales (`ui`). Răspunsul clientului continuă în același `contextId`.
- **Agent către agent.** Agentul de design are tool-ul `consult_pricing_agent`: un apel A2A direct către agentul de pricing, fără LangGraph la mijloc. Îl folosește o singură dată pe tură, la fiecare piesă sau bucătărie nouă propusă, și spune clientului ce scumpește propunerea. Pricing răspunde în modul „consultare” (`PricingAdvice`: factori de cost, variante mai ieftine), nu cu o estimare.

Exemplu de log pentru un pas:

```text
[design] pas 2 · model → propose_furniture {"parameters": {"width_mm": 1000, …}}
[design] pas 2 · tokeni 1840 in / 210 out
[design] ← propose_furniture {"candidate_id": "…", "status": "valid"}
```

Prompturile, outputul brut al tools și erorile private nu sunt transmise în fluxul public. Clientul care deleagă către agenți se află în [workflows/](../workflows/README.md); tools sunt în [protocols/](../protocols/README.md).
