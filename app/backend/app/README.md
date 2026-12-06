# Aplicația backend

Acest folder compune API-ul, serviciile, persistența și execuția agenților. Fișierele sunt grupate după responsabilitate, iar `main.py` rămâne punctul de compoziție.

## Harta modulelor

| Folder | Responsabilitate | Documentație |
|---|---|---|
| `core/` | Configurare, identitate și drepturi | [Flux](core/README.md) |
| `database/` | Conexiuni, sesiuni și modele SQLAlchemy | [Flux](database/README.md) |
| `domain/` | Scheme validate și algoritmi determiniști | [Flux](domain/README.md) |
| `services/` | Cazuri de utilizare și tranzacții | [Flux](services/README.md) |
| `agents/` | OpenAI, rolurile agenților și servere A2A | [Flux](agents/README.md) |
| `protocols/` | MCP și A2UI | [Flux](protocols/README.md) |
| `workflows/` | Orchestrare LangGraph și client A2A | [Flux](workflows/README.md) |
| `api/` | HTTP, AG-UI și operații pentru client/personal | [Flux](api/README.md) |
| `cli/` | Inițializare și bootstrap administrativ | [Flux](cli/README.md) |

## Pornirea aplicației

1. `main.py` creează FastAPI și instalează CORS, verificarea transportului intern și tratarea conflictelor DB.
2. Sunt înregistrate routerele API, endpointurile A2A pentru cei trei agenți și serverul MCP privat.
3. La startup se deschide checkpointerul PostgreSQL, se compilează graful și se pornește session managerul MCP.
4. Requesturile intră prin routerele autorizate. La shutdown sunt închise resursele de runtime.

Migrările, seed-ul și inițializarea checkpointurilor sunt comenzi explicite, nu efecte automate ale pornirii fiecărui worker.

## Fluxul dintre straturi

```text
Frontend → api → core: identitate și acces
                 ├→ services → domain → database / Storage
                 └→ workflows → A2A → agents → MCP → services / domain
                                   ↓
                        candidat → confirmare → commit
                                   ↓
                      snapshot/delta public prin AG-UI
```

Modulele folosesc importuri explicite către fișierele responsabile; `__init__.py` identifică pachetele fără a porni aplicația sau a reexporta implicit serviciile.
