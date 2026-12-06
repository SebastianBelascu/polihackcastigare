# Protocols — MCP și A2UI

Acest folder conține serverul tools MCP și constructorul mesajelor declarative A2UI. Integrarea AG-UI se află în `api/routes.py`, iar A2A este implementat între `agents/executors.py` și `workflows/graph.py`.

## MCP: `mcp.py`

1. Workflow-ul emite un grant semnat și scurt, legat de utilizator, agent, proiect, versiune și agent run.
2. Agentul apelează serverul MCP prin transport HTTP privat.
3. `tool_context` verifică grantul, dreptul rolului asupra tool-ului, accesul utilizatorului și faptul că execuția este încă activă.
4. Este înregistrat un eveniment de audit, apoi tool-ul apelează serviciul de domeniu potrivit.
5. Rezultatul structurat revine agentului; commitul geometric rămâne în workflow, după confirmare.

Tools acoperă citirea proiectului, catalogul/regulile, cerințe, propuneri geometrice, validare, căutare în proiecte autorizate, context comercial și generare documente. `TOOL_RIGHTS` separă instrumentele celor trei roluri. Cheile operațiilor folosesc run-ul și inputul pentru replay controlat.

## A2UI: `a2ui.py`

1. Graful produce un interrupt pentru candidatul valid.
2. `confirmation_surface` construiește mesaje v0.8 `surfaceUpdate` și `beginRendering` din catalogul standard (`Column`, `Text`, `Button`).
3. API-ul transmite mesajele prin evenimente AG-UI `a2ui`.
4. Frontendul randează componentele și mapează `resolve_design_confirmation` la un `ResumeEntry` cu ID-ul interacțiunii și decizie booleană.
5. Backendul revalidează interacțiunea și versiunea; un mesaj natural „aprob” nu înlocuiește confirmarea explicită.

Formularele le alege agentul de design. Când pune o întrebare, rezultatul lui are câmpul `ui`: o componentă din catalogul atelierului (`KitchenBrief`, `WardrobeBrief`, `PlacePicker`) și proprietățile ei. `agent_surface` verifică alegerea față de `CATALOG` și produce `surfaceUpdate` + `beginRendering` cu `catalogId`. O componentă din afara catalogului nu ajunge la client. Clientul umple formularul cu datele lui (planul camerei, materialele).

Nu se trimit cod executabil, URL-uri arbitrare sau acțiuni inventate de LLM către renderer.
