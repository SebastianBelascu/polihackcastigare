# Workflows — orchestrare LangGraph

`graph.py` conține graful determinist, state-ul execuției și clientul de delegare A2A.

## Intrare și persistență

API-ul furnizează utilizatorul, proiectul, versiunea, threadul, run-ul și acțiunea autorizată. Graful folosește checkpointerul PostgreSQL din `app/main.py`. Checkpointurile nu înlocuiesc versiunile de design.

## Ramura Design

```text
authorize → Design Agent prin A2A
  ├─ clarificare/explicație → răspuns și END
  ├─ candidat invalid → probleme fără commit
  ├─ cerere de estimare → prepare
  └─ candidat valid → interrupt de confirmare
                         ├─ respins → END
                         └─ aprobat → commit versiune nouă
                                        └─ estimare dacă a fost solicitată
```

Istoricul conversației este încărcat din DB. Candidatul returnat trebuie să aparțină proiectului, versiunii și execuției Design. Nodul de confirmare nu produce efecte persistente înainte de `interrupt()`.

## Ramura comercială

`prepare_estimate` salvează BOM/nesting → Pricing Agent A2A → validarea evaluării → `finish_estimate` calculează prețul. Un rezultat întârziat nu devine estimarea unei versiuni noi.

## Ramura documentației

Documentation & Execution Agent primește comanda și versiunea acceptată, consultă tools și generează pachetul. Workflow-ul verifică existența reală a pachetului; o afirmație textuală a agentului nu este suficientă.

## Delegare A2A: `call_agent`

1. Creează execuția persistentă și sesiunea agentului sau reutilizează rezultatul unei execuții deja finalizate.
2. Citește Agent Card de la URL-ul configurat și verifică endpointul allowlisted.
3. Trimite mesajul prin transportul JSON-RPC A2A și tratează lifecycle-ul taskului, inclusiv polling limitat.
4. Persistă task/context/message IDs și rezultatul structurat.
5. O execuție deja pornită, cu rezultat incert, nu este relansată automat cu aceeași cheie.

Nu există un LLM de orchestrare separat sau bucle autonome nelimitate.
