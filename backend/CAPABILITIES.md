# Problemă, capabilități și protocoale

Document de prezentare a comportamentului implementat și a drepturilor utilizatorilor/agenților, pentru integrare și jurizare.

## Problema rezolvată

În fluxul convențional, cerințele clientului sunt transferate manual între discuție, proiectare, calculul pieselor, consumul plăcilor, ofertare și documentație. O schimbare a unei uși poate necesita modificarea desenelor, listelor și prețurilor în aplicații diferite.

Platforma folosește un design parametric versionat comun. Agentul Design interpretează cererea și operează prin tools, iar workflow-ul validează și solicită aprobarea. BOM-ul, nestingul, estimarea comercială și documentele sunt derivate din versiuni explicite. Clientul și personalul folosesc aceleași date, cu proiecții și drepturi diferite.

## Matrice de drepturi

| Capabilitate | Client proprietar | Design Agent | Pricing Agent | Documentation Agent | Personal autorizat |
|---|---|---|---|---|---|
| Citire design | Da | Versiunea din grant | Versiunea din grant | Snapshot acceptat | Membership sau admin |
| Cerințe și buget | Editează | Propune prin MCP | Citește contextul | Citește snapshotul | Designer/admin |
| Propunere geometrică | Editare manuală | Prin MCP | Nu | Nu | Designer/admin |
| Commit versiune | Acțiune explicită | Nu direct; workflow după aprobare | Nu | Nu | Designer/admin |
| Evaluare complexitate/manoperă | Solicită | Nu calculează | Da, structurat | Analiză tehnică distinctă | Comercial/admin verifică |
| Calcul preț | Solicită workflow | Nu | Nu direct; motor determinist | Nu | Solicită workflow |
| Defalcare internă preț | Nu | Nu în răspunsul public | Context autorizat | Nu în răspunsul public | Comercial/admin |
| Acceptare ofertă | Explicit | Nu | Nu | Nu | Nu în numele clientului prin endpointul actual |
| Generare documente | Solicită pentru comanda proprie | Nu | Nu | Prin MCP | Solicită workflow |
| Descărcare documente tehnice | Nu implicit | Nu | Nu | Referințe interne | Tehnic/designer/admin |
| Aprobare tehnică | Nu | Nu | Nu | Nu | Tehnic/admin, numai fără blocaje |
| Autorizare producție | Nu | Nu | Nu | Nu | Tehnic/admin, pachet aprobat și plată necesară verificată |
| Înregistrare plată verificată | Nu | Nu | Nu | Nu | Comercial/admin, cu dovadă |
| Catalog, tarife și roluri | Citește catalogul public | Citește prin tools | Citește contextul | Citește contextul | Admin configurează |
| Extindere quota | Solicită | Nu aprobă | Nu aprobă | Nu aprobă | Designer/admin, fără autoaprobare |

Rolul global `admin` permite acces administrativ. Celelalte roluri de personal necesită membership explicit pe proiect. Ascunderea butoanelor în frontend nu înlocuiește verificările backend.

## Protocoale implementate

- **A2A:** endpoint și Agent Card pentru fiecare dintre cei trei agenți; delegare LangGraph prin JSON-RPC SDK, task lifecycle și stocare persistentă.
- **MCP:** transport HTTP real pentru instrumentele agenților; grants per agent/run/proiect/versiune și autorizarea fiecărui tool.
- **AG-UI:** endpoint de workflow cu lifecycle, mesaje și stare publică snapshot/delta.
- **A2UI v0.8:** suprafață declarativă standard-catalog pentru confirmare, transportată în evenimente AG-UI; rendererul este responsabilitatea frontendului separat.

Pentru cerința de două protocoale, demonstrația se bazează pe A2A și AG-UI. MCP tools nu sunt prezentate ca MCP Apps. Testele locale verifică transporturile reale și folosesc substituenți controlați pentru providerul OpenAI și Storage; utilizarea live necesită configurarea credențialelor.

## Acțiune reală demonstrabilă

Descriere → apel Design A2A → tool MCP pentru candidat geometric → validare → interrupt → confirmare explicită → versiune salvată. Apoi: BOM/nesting → evaluare Pricing A2A → preț determinist → ofertă acceptată → agent tehnic A2A → CSV/DXF/PDF reale.

Documentele actualului șablon sunt preliminare când lipsesc specificații de feronerie și toleranțe. Statusul preliminar și blocajele sunt date reale ale workflow-ului; nu este simulată o lansare pe utilaje.
