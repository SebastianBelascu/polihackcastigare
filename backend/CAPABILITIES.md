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
| Mutare corp în cameră | Drag în scena 3D (versiune nouă, validată) | `propose_move` prin MCP, aplicat după confirmare | Nu | Nu | Designer/admin |
| Commit versiune | Acțiune explicită | Nu direct; workflow după aprobare | Nu | Nu | Designer/admin |
| Evaluare complexitate/manoperă | Solicită | Nu calculează | Da, structurat | Analiză tehnică distinctă | Comercial/admin verifică |
| Calcul preț | Solicită workflow | Nu | Nu direct; motor determinist | Nu | Solicită workflow |
| Defalcare internă preț | Nu | Nu în răspunsul public | Context autorizat | Nu în răspunsul public | Comercial/admin |
| Acceptare ofertă | Explicit, cu date de facturare (PF sau firmă cu CUI validat) | Nu | Nu | Nu | Nu în numele clientului prin endpointul actual |
| Ofertă și confirmare de comandă (PDF) | Descarcă documentele proprii | Nu | Nu | Nu | Descarcă din atelier |
| Export comenzi pentru contabilitate (Excel) | Nu | Nu | Nu | Nu | Comercial/tehnic pe proiectele lor, admin pe toate |
| Generare documente | Solicită pentru comanda proprie | Nu | Nu | Prin MCP | Solicită workflow |
| Descărcare documente tehnice | Nu implicit | Nu | Nu | Referințe interne | Tehnic/designer/admin |
| Rezolvare blocaj de fabricație | Nu | Nu | Nu | Nu | Tehnic/admin, cu notă despre ce a verificat |
| Aprobare tehnică | Nu | Nu | Nu | Nu | Tehnic/admin, după ce toate blocajele sunt rezolvate |
| Autorizare producție | Nu | Nu | Nu | Nu | Tehnic/admin, pachet aprobat și plată necesară verificată |
| Înregistrare plată verificată | Nu | Nu | Nu | Nu | Comercial/admin, cu dovadă |
| Catalog, tarife și roluri | Citește catalogul public | Citește prin tools | Citește contextul | Citește contextul | Admin configurează |
| Extindere quota | Solicită | Nu aprobă | Nu aprobă | Nu aprobă | Designer/admin, fără autoaprobare |

Rolul global `admin` permite acces administrativ. Celelalte roluri de personal necesită membership explicit pe proiect. Ascunderea butoanelor în frontend nu înlocuiește verificările backend.

## Protocoale implementate

- **A2A:** fiecare dintre cei trei agenți este un server A2A separat, cu Agent Card propriu. LangGraph este clientul A2A: deleagă prin JSON-RPC SDK, neblocant, cu task lifecycle și stocare persistentă. Agenții sunt construiți cu LangChain (`create_agent`) și lucrează numai la cerere.
- **MCP:** transport HTTP real pentru instrumentele agenților; grants per agent/run/proiect/versiune și autorizarea fiecărui tool.
- **AG-UI:** endpoint de workflow cu lifecycle, mesaje și stare publică snapshot/delta.
- **A2UI v0.8:** suprafață declarativă standard-catalog pentru confirmare, transportată în evenimente AG-UI; rendererul este responsabilitatea frontendului separat.

Pentru cerința de două protocoale, demonstrația se bazează pe A2A și AG-UI. MCP tools nu sunt prezentate ca MCP Apps. Testele locale verifică transporturile reale și folosesc substituenți controlați pentru providerul OpenAI și Storage; utilizarea live necesită configurarea credențialelor.

## Acțiune reală demonstrabilă

Descriere → apel Design A2A → tool MCP pentru candidat geometric → validare → interrupt → confirmare explicită → versiune salvată. Apoi: BOM/nesting → evaluare Pricing A2A → preț determinist → ofertă acceptată → agent tehnic A2A → Excel/DXF/PDF reale.

Documentele actualului șablon sunt preliminare când lipsesc specificații de feronerie și toleranțe. Statusul preliminar și blocajele sunt date reale ale workflow-ului; nu este simulată o lansare pe utilaje. Agentul nu poate șterge un blocaj; doar tehnicianul îl marchează rezolvat (`POST /documentation/{id}/blockers/resolve`), iar nota, autorul și ora rămân în manifestul pachetului.

## Mobilier pentru dormitor

Șabloane parametrice (`app/domain/templates.py`): dulap, pat (cotele cadrului = saltea + 36 mm), noptieră, comodă cu sertare, birou, bibliotecă, comodă TV. Fiecare are limite proprii de cote și de uși/sertare/polițe, validate în `engines.validate`. Agentul de design propune câte o piesă cu `propose_furniture(furniture_type=…)`; fără poziție, piesa se așază automat într-un loc liber din cameră.

## Camere poligonale și rotire după perete

Camera e un poligon simplu (`Room.outline_mm`, 3–40 colțuri, pereți la orice unghi) cu uși și ferestre pe pereți (`openings`). În frontend colțurile se trag, se adaugă sau se scot, iar formele prestabilite sunt dreptunghi, L, U, perete oblic și colț teșit. Mobila se rotește doar pe verticală. Validarea (`app/domain/geometry.py`) folosește amprente orientate:
- `ROOM_BOUNDS`: și în camere concave;
- `COLLISION`: SAT;
- `DOOR_CLEARANCE`;
- `BLOCKS_DOOR`;
- `COVERS_WINDOW`.

Cu `wall_index` + `offset_mm`, backendul pune piesa cu spatele pe perete, orientată spre cameră.

## Bucătării

Șablonul `kitchen` e un front pe un perete, construit din `parameters.modules`, de la stânga la dreapta:
- corpuri jos: `base_doors`, `base_drawers`, `sink_base`, `dishwasher`, `oven_base`, `hob_base`; pot avea deasupra un corp suspendat sau hota;
- coloane: `fridge_tall`, `tall_pantry`.

Construcția include picioare din catalog, plintă și un blat continuu de 38 mm, tăiat în bucăți de cel mult 4 m.

Aparatele clientului apar ca volume albastru pastel. Nu intră în debitare și nu se taxează. Reguli:
- nișă de frigider ≥ 640 mm;
- plită și cuptor pe module ≥ 600 mm;
- mașina de spălat vase de 450 sau 600 mm, lângă chiuvetă (avertisment);
- suma lățimilor = lățimea frontului.

O bucătărie în L se face din două fronturi pe pereți alăturați. În chat, formularul `KitchenBrief` cere peretele, lungimea, aparatele și finisajele, iar frontendul calculează modulele.

## Catalog de componente și accesorii

Tabelul `component_types` conține picioare, plintă, blat și aparatele-placeholder. Tabelul `accessories` conține mânere, uși de sticlă, rafturi de sticlă și oglinzi, cu preț pe bucată sau pe mp.

Adminul le editează din Atelier → Catalog (`POST`/`PATCH /admin/catalog/{resource}`). Oricine e autentificat le citește prin `GET /catalog/parts`, iar agentul prin `get_catalog`.

Piesele au `kind`:
- `board`: debitată, intră în BOM și nesting;
- `appliance`: aparat, nu se taxează;
- `glass`, `mirror`, `hardware`: cumpărate, cu `catalog_ref`.

Prețul adaugă `accessories`, adică prețul din catalog înghețat în `rates_snapshot.parts`, și `rounded_corners` (`rounded_corner_minor` pe colț).

Opțiunile pe corp sunt:
- `handle_id`;
- `door_style` (`glass`/`mirror`) cu `door_accessory_id`;
- `rounded_end {side, radius_mm 50–300}` pentru colțul din față al blatului sau topului la capătul deschis.

Lista de debitare are coloana „Rază colț (mm)”. DXF-ul desenează colțul ca arc (bulge). Lista de materiale (Excel) și raportul de producție listează accesoriile.

## Mobilier la comandă din piese

Pentru ce nu are șablon (masă, bancă, raft deschis sau în scară, birou pe picioare, cadru de pat), agentul trimite `furniture_type: "custom"` cu `parameters.parts`: până la 120 de cutii în coordonatele corpului (x = lățime, y = în sus, z = din spate spre față; `position_mm` = colțul stânga-jos-spate).

Fiecare piesă e una din două:
- o placă cu `material_id`, a cărei latură cea mai subțire e grosimea materialului;
- o piesă cumpărată cu `catalog_ref`, de exemplu un picior din `component_types`.

Backendul le transformă în componente obișnuite, cu aceleași rotiri ca plăcile șabloanelor. 3D-ul, prețul, debitarea, nesting-ul, DXF-ul și verificarea în cameră merg neschimbate. Dimensiunile corpului se calculează din piese.

Orice șablon poate primi `extra_parts` (aceleași cutii) și `lift_mm` (0–400), care îl ridică, de exemplu pe picioare.

Verificările pieselor libere:
- `PART_TOO_LARGE`: placa nu încape pe o coală a materialului ei (cu fibra respectată);
- `OUT_OF_STOCK`: materialul nu are stoc;
- `STOCK_SHORT`: tot proiectul are nevoie de mai multe coli decât sunt în stoc, după nesting;
- `PARTS_OVERLAP`: două piese intră una în alta;
- `FLOATING_PART`: o piesă nu e legată de podea prin piese care se ating (graful de contacte ține locul îmbinărilor).

Ușile și sertarele custom sunt plăci fixe, fără balamale sau glisiere.

## Documente comerciale

- **Ofertă de preț (PDF)**: identitatea firmei (Legea 31/1990 art. 74), produsele, totalul, avansul și informațiile precontractuale (OUG 34/2014): fără drept de retragere pentru mobilă la comandă (art. 16 lit. c), garanția legală de 2 ani (OUG 140/2021), ANPC SAL și informarea GDPR.
- **Confirmare de comandă (PDF)**, generată la acceptare: datele clientului (pentru firme cu CUI și Nr. Reg. Com.), datele de plată ale avansului și ora acceptării online.
- **Lista de debitare și lista de materiale (Excel, .xlsx)**: titlu, comanda și clientul în antet, capul de tabel înghețat și cu filtre, rânduri alternate, numere și date reale (se sortează și se adună), rând de total cu SUBTOTAL (urmează filtrele), note și „generat la” în subsol, tipărire A4 landscape pe o pagină lățime cu numere de pagină. Lista de debitare are și foaia „Pe materiale” (repere, bucăți, mp, plăci din plan, grad de utilizare). BOM-ul include CUI-ul beneficiarului și al furnizorului.
- **Export comenzi (`GET /accounting/orders.xlsx`)**: PF/PJ, CUI, adresă, valoare fără TVA, TVA, total, avans solicitat și încasat (marcat cât timp nu e încasat integral), cu totaluri.

Datele firmei se configurează prin variabilele `COMPANY_*` (vezi `.env.example`). Cât timp `COMPANY_CUI` e gol, documentele sunt marcate „date de identificare demonstrative”. Niciun document nu este factură fiscală; factura (RO e-Factura) se emite din programul de facturare.
