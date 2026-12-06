# AI Furniture Manufacturing Platform — Frontend

> **From conversation to manufacturing.**
>
> Specificație funcțională și ghid de implementare pentru echipa frontend și agenții de coding. Se citește împreună cu `BACKEND.md` și documentul original Product Context. Deciziile explicite de mai jos actualizează documentul original acolo unde există diferențe.

## 1. Obiectiv și decizii finale

Platforma permite unui client să descrie mobilierul personalizat, să încarce fotografii sau planuri ale camerei, să confirme dimensiunile, să editeze mobilierul într-un canvas 3D, să primească o ofertă și să urmărească proiectul până la pregătirea documentației de producție.

- Există **trei agenți AI**: Design Agent, Pricing Agent și Documentation & Execution Agent. Design Agent este interlocutorul clientului; agentul de execuție asistă personalul tehnic. Nu există Main Agent separat, Materials Agent sau Shipping Agent.
- LangGraph rulează **exclusiv în backend** și orchestrează agenții, validările, calculele și aprobările. Toate apelurile backend către agenți și comunicările dintre agenți folosesc A2A, inclusiv Design Agent. Frontendul nu apelează direct niciun endpoint A2A sau MCP; utilizează AG-UI/A2UI și API-urile autorizate.
- AG-UI asigură comunicarea cu agentul/backendul, streaming și sincronizarea stării; A2UI descrie interfețele interactive prin componente controlate de aplicație.
- Scena 3D este editabilă și geometrică, nu o imagine generată de AI. Geometria validată din backend este referința comună pentru vizualizare, ofertare și producție.
- Nu implementa întregul produs la fiecare task. Inspectează repository-ul, reutilizează componentele existente, respectă contractele adoptate și semnalează conflictele înainte de modificări arhitecturale.

## 2. Stack și delimitarea responsabilităților

Stack recomandat, dacă echipa nu a stabilit deja altul: React/Next.js, TypeScript, React Three Fiber + Three.js + Drei, Zustand pentru starea locală, Tailwind/shadcn pentru UI, client AG-UI și renderer A2UI compatibil cu versiunile backendului.

| Domeniu | Responsabilitate frontend | Responsabilitate backend |
|---|---|---|
| Chat | Mesaje, streaming, selecție, feedback | Interpretare, agenți, workflow |
| 3D | Randare, cameră, picking, preview local | Geometrie, dimensiuni, reguli, coliziuni |
| Materiale | Previzualizare, selectare variante | Compatibilitate, prețuri, stocuri, nesting |
| Ofertare | Afișare cost client, acceptare | Estimare manoperă și calcul determinist |
| Versiuni | Istoric și comenzi Undo/Redo/Restore | Persistență, concurență, recalculări |
| Acces AI | Indicator de consum, solicitare acces | Autorizare, quota, contorizare |
| Producție | Vizualizare și descărcare documente | Generare, validare, aprobări |

Nu copia în browser logica comercială sau de fabricație. Validările locale sunt utile pentru UX, dar nu autorizează salvarea, ofertarea sau producția.

## 3. Utilizatori și pagini

### 3.1 Client

- Autentificare și lista proiectelor: proiect nou, redeschidere, status, dată actualizare.
- Workspace de design: chat, canvas 3D, inspector de proprietăți, materiale, estimare de preț, istoric de versiuni.
- Ofertare: variante, elemente selectabile, servicii incluse/excluse, taxe, valabilitate, total, acceptare și PDF.
- Comandă: stadiu real, plată/avans dacă disponibil, livrare/montaj și documente permise.

### 3.2 Personalul firmei

- Designer/consultant: consultare, ajustare și verificarea proiectelor autorizate.
- Responsabil comercial: costuri detaliate, evaluări ale manoperei, tarife, marjă/adaos, discount, excepții și aprobări.
- Responsabil tehnic/operator: versiune aprobată, BOM, cut list, nesting, DXF, operațiuni, rapoarte, probleme și aprobare tehnică.
- Administrator: cataloage, furnizori, reguli, tarife, acces și cereri de extindere a cotei AI.

MVP-ul poate folosi un singur workspace cu permisiuni diferite. Ascunderea elementelor în UI nu înlocuiește autorizarea server-side. Nu transmite costuri interne sau date confidențiale către client pentru a le ascunde ulterior în browser.

## 4. Workspace-ul de design

Layout recomandat pentru desktop: chat în stânga, canvas 3D în centru, inspector în dreapta; bară superioară cu proiect, versiune, Undo/Redo, preț și acțiuni. Layout adaptabil pe ecrane mici. Nu este impus un design vizual exact.

### 4.1 Inițializarea proiectului

- Permite descriere liberă, tip mobilier, stil, dimensiuni, finisaje, compartimentare și fotografii/planuri.
- Bugetul trebuie solicitat explicit la început, dar poate rămâne necompletat (conform Product Context). Permite limită strictă sau orientativă și precizează dacă include taxe, transport, montaj.
- Înregistrează unitățile, preferințele flexibile, cerințele obligatorii și măsurătorile neconfirmate.
- Nu bloca proiectarea fără fotografii: suportă cameră introdusă manual și mobilier standalone când nu este disponibilă geometria spațiului.
- Nu inventa valori implicite care par confirmate. Marchează clar ipotezele.

### 4.2 Fotografii și reconstrucție 3D

- Upload multiplu, feedback per fișier, reîncercare, vizualizare și eliminare înainte de confirmare.
- Upload prin HTTP/storage autorizat; nu trimite bytes/base64 mari în chat, AG-UI sau A2UI.
- Afișează starea reconstrucției: queued/running/ready/failed, cu progres real doar dacă backendul îl furnizează.
- Încarcă GLB/glTF sau geometria structurală din URL-uri autorizate; afișează pereți, podea, tavan, uși, ferestre și obstacole unde sunt disponibile.
- Permite corectarea geometriei și confirmarea dimensiunilor. Măsurătorile deduse din imagini rămân neconfirmate până la validare.
- Dacă reconstrucția eșuează, oferă introducerea manuală a dimensiunilor; nu prezenta un model demonstrativ drept reconstrucție reală.

### 4.3 Canvas și model parametric

- Orbit/pan/zoom, fit to scene, selectare, highlight, deselectare, vedere frontală/laterală/sus și afișarea dimensiunilor.
- Randare pe baza componentelor fizice: corpuri, panouri, uși, polițe, sertare, separatoare, accesorii; material și finisaj pe fiecare componentă.
- Mesh-urile sunt reprezentări vizuale, nu sursa adevărului geometric. Nu reconstrui separat BOM-ul sau panourile dintr-un șablon de frontend care poate diverge de backend.
- Pentru panouri plane folosește contur 2D și extrudare; pentru geometrie complexă folosește asset validat. Pozițiile/rotațiile trebuie convertite consecvent.
- Convenție propusă comună: mm, coordonate carteziene X/Y/Z cu Y vertical, rotații în radiani și ordine XYZ, transformări relative la părinte. Three.js primește metri (`mm / 1000`). Dacă repository-ul are altă convenție, documentează și aplică aceeași conversie la fiecare boundary.
- Permite modificarea manuală a dimensiunilor, poziției, orientării, compartimentării și materialului numai prin operații suportate.
- Drag/slider poate avea preview local; persistă la finalul gestului/debounce și reconciliază cu rezultatul validat. Anulează preview-ul dacă serverul respinge modificarea.
- Coliziunile, interferențele cu camera, clearance-ul ușilor/sertarelor și constrângerile constructive se verifică în backend. Nu marca un design invalid drept aprobat.

## 5. Selectarea componentelor 3D și modificarea prin chat

Aceasta este o funcționalitate obligatorie a MVP-ului.

Fiecare corp și componentă editabilă are un ID stabil din backend, nu indexul unui array și nu UUID-ul temporar generat de Three.js. Același ID este asociat tuturor mesh-urilor vizuale ale componentei. Folosește `userData.componentId`, picking/raycast și evenimente R3F; oprește propagarea când este necesar.

Flux:

1. Clientul apasă pe o ușă, poliță, sertar sau corp. Mesh-ul se evidențiază și inspectorul afișează proprietățile componentei.
2. În chat apare un chip precum `Ușa 2 · Dulap 1`, cu opțiune de eliminare. Selecția multiplă este permisă dacă implementarea o suportă.
3. Clientul scrie „Schimbă această ușă în stejar închis”. La trimitere, capturează selecția exactă și versiunea proiectului.
4. Design Agent rezolvă referința folosind ID-ul; motorul parametric validează modificarea și actualizează componentele dependente.
5. Backendul returnează versiunea nouă și marchează estimarea veche ca neactuală; dacă este posibil, lansează recalcularea controlată.
6. Canvasul și inspectorul reflectă rezultatul confirmat. Dacă ID-ul nu mai există, elimină selecția și informează utilizatorul. Nu substitui o altă componentă în mod automat.

Exemplu de context **la nivel de aplicație**, de transportat prin integrarea AG-UI (nu schema oficială de wire a protocolului):

```json
{
  "project_id": "project_001",
  "expected_version_id": "v5",
  "message": "Fa usa selectata cu 100 mm mai lata",
  "selected_component_ids": ["door_02"]
}
```

Nu este suficient să trimiți o captură de ecran sau coordonatele clickului. Dacă userul spune „această ușă” fără selecție și referința este ambiguă, agentul trebuie să solicite clarificare. Dacă lățirea ușii afectează alte elemente în mod semnificativ, arată propunerea și cere confirmare înainte de commit.

## 6. AG-UI, A2UI și comunicarea cu backendul

### 6.1 AG-UI

Clientul se conectează la endpointul agentului/workflow-ului prin adaptorul AG-UI ales de echipă, cu autentificare și identificatori de proiect/thread/run. Primește evenimente de streaming, mesaje, stare, progres și erori.

- `STATE_SNAPSHOT`: stare completă relevantă frontendului.
- `STATE_DELTA`: patch incremental, aplicat numai pe baza de stare corectă.
- Evenimentele de lifecycle și mesaje ale protocolului: afișează streaming, finalizare, eroare sau suspendare; denumirile exacte și payloadurile se iau din SDK-ul fixat în repository.
- La reconnect, patch invalid, versiune necunoscută sau evenimente în ordine greșită, încarcă snapshot-ul autoritativ; nu reconstrui starea ghicind modificările pierdute.
- Nu afișa tool output brut, prompturi interne, raționamente private sau date comerciale neautorizate.
- Eventualele progresuri custom trebuie convenite cu backendul. Nu confunda starea streamului cu statusul comenzii sau al producției.

### 6.2 A2UI

A2UI descrie ce interfață controlată trebuie afișată, nu execută cod arbitrar și nu construiește singur mesh-urile.

Catalog propus de componente: `RoomDimensionsForm`, `BudgetForm`, `FurnitureViewer`, `ComponentInspector`, `MaterialSelector`, `PriceOptions`, `ValidationIssues`, `ConfirmationDialog`, `QuotaNotice`, `VersionHistory`, `QuoteSummary`.

- Rendererul mapează descrieri validate la componente înregistrate; componente necunoscute sau acțiuni nepermise au fallback sigur.
- Formularele pot colecta dimensiuni, buget, material, compartimentare, confirmări și alternative. Răspunsurile revin backendului asociate interacțiunii și versiunii așteptate.
- Acțiunile nu apelează arbitrar URL-uri sau funcții generate de AI. Backendul autorizează și validează fiecare acțiune.
- Nu impune ca layoutul întregii aplicații să fie generat de agent. Canvasul, chatul și navigarea pot fi componente React permanente; A2UI adaugă interacțiuni contextuale.
- Schema A2UI exactă se implementează conform versiunii comune a rendererului/backendului, nu după exemple inventate.

### 6.3 REST/HTTP propus

Rutele următoare sunt un contract de aplicație propus; dacă există deja rute echivalente, păstrează-le. Toate sunt autorizate. `project_id` și `expected_version_id` sunt trimise în mutațiile relevante.

| Operație | Rută propusă |
|---|---|
| Workflow/chat și streaming | `POST /agent` (AG-UI) |
| Proiecte | `GET/POST /projects` |
| Snapshot proiect | `GET /projects/{id}` |
| Încărcare fotografii/asset | `POST /projects/{id}/assets` |
| Editare manuală | `PATCH /projects/{id}/components/{component_id}` |
| Confirmare dimensiuni | `POST /projects/{id}/room/confirm` |
| Istoric | `GET /projects/{id}/versions` |
| Undo/Redo/Restore | `POST /projects/{id}/versions/restore` (ținta explicită) |
| Recalculare preț | `POST /projects/{id}/estimate` |
| Acceptare ofertă | `POST /quotes/{id}/accept` |
| Cota AI | `GET /projects/{id}/ai-usage` |
| Cerere acces suplimentar | `POST /projects/{id}/ai-access-requests` |
| Documente/comandă | `GET /orders/{id}`, `GET /orders/{id}/documents` |

Aprobările/clarificările dintr-un workflow suspendat pot fi transportate prin mecanismul de resume agreat în integrarea AG-UI. Nu duplica operațiile între REST și AG-UI; ambele folosesc aceeași logică de domeniu.

## 7. Contract comun de stare (exemplu de aplicație)

```json
{
  "project_id": "project_001",
  "version_id": "v5",
  "status": "design_review",
  "requirements": {
    "description": "Dressing modern, patru usi",
    "budget": {"amount_minor": 500000, "currency": "RON", "strict": true,
      "includes_tax": true, "includes_shipping": false, "includes_installation": false}
  },
  "room": {"model_url": null, "measurements_status": "unconfirmed"},
  "furniture": [{"id": "wardrobe_01", "type": "wardrobe", "position_mm": [0,0,0],
    "rotation_rad": [0,0,0], "components": [{"id": "door_02", "type": "door",
      "outline_mm": [[0,0],[600,0],[600,2400],[0,2400]], "thickness_mm": 18,
      "position_mm": [0,0,0], "rotation_rad": [0,0,0], "material_id": "pal_oak"}]}],
  "validation": {"status": "pending", "issues": []},
  "estimate": {"status": "stale", "version_id": "v4", "total_minor": null, "currency": "RON"},
  "ai_usage": {"used_tokens": 12000, "limit_tokens": 100000, "status": "available"},
  "pending_interaction": null
}
```

Exemplul conține numai o ușă pentru a ilustra contractul, nu un dulap complet. Conturul panoului este local în planul XY, grosimea pe Z; transformarea îl plasează în mobilier. Valorile sunt illustrative, nu reguli constructive. Moneda în unități minore (bani pentru RON), fără float pentru calcule monetare; formatul exact se aliniază cu backendul.

Separă starea locală UI (cameră, hover, selecție, draft chat, preview drag) de snapshot-ul autoritativ. `version_id` aparține proiectului; `thread_id`, `run_id`, A2A context/task IDs și checkpointurile au roluri distincte și nu sunt identificatori de versiune. Frontendul nu are nevoie de istoricul intern A2A.

## 8. Fezabilitate, ofertare și modificări

- Dacă utilizatorul cere 20 de dulapuri într-un metru, afișează erorile reale ale validatorului, explicația agentului și alternative; nu reduce automat cerințele obligatorii. Nu prezenta un preview invalid ca produs fabricabil.
- Afișează erorile pe componente (highlight și identificator), avertismentele și măsurătorile care trebuie confirmate.
- Materialele și feroneria provin din catalogul backendului. Arată finisajele, compatibilitatea, disponibilitatea și prețurile autorizate. Datele demo sunt etichetate.
- O estimare poate fi preliminară, calculating, valid, stale sau incomplete. Arată pe ce versiune se bazează și serviciile/taxele incluse. Nu afișa preț vechi drept actual.
- După schimbarea geometriei sau materialelor, actualizează scena imediat după confirmarea backendului; arată estimarea în curs separat. Evită recalcularea AI la fiecare pixel de drag.
- Dacă bugetul este depășit, arată diferența, alternativele fezabile și compromisurile. Clientul confirmă modificarea, bugetul nou sau salvează proiectul. Nu porni bucle nelimitate.
- Pentru oferta pe corpuri individuale, dacă suportată, checkboxurile schimbă selecția de corpuri; backendul recalculează BOM/nesting/preț global (nu presupune că suma prețurilor pe corp reproduce costul total când împart plăci).
- Acceptarea ofertei este explicită, pentru o versiune și o selecție finală; blochează acceptarea dacă estimarea/oferta este stale, incompletă ori nevalidată.
- Nu afișa profit, marjă internă, tarife confidențiale sau costuri de furnizor clientului.

## 9. Istoric, reluare și concurență

- Lista versiunilor arată momentul, autorul și descrierea modificării; preview-ul versiunii vechi nu modifică proiectul curent.
- Undo/Redo/Restore apelează backendul. Restaurarea creează o versiune nouă; nu șterge istoricul și nu mută înapoi comenzile acceptate.
- La reîncărcarea paginii, citește snapshotul, conversația autorizată și interacțiunea suspendată, apoi reia streamul dacă este suportat.
- La conflict de versiune (de exemplu HTTP 409), păstrează draftul local, încarcă noua versiune și cere reaplicare/confirmare; nu suprascrie în tăcere.
- Dacă un rezultat de pricing/AI ajunge după o editare nouă, îl asociezi versiunii sale și nu îl aplici automat peste proiectul curent.

## 10. Cota AI și accesul suplimentar

Afișează tokenurile utilizate/disponibile din backend și avertisment înainte de limită, dacă backendul furnizează pragul. Limita totală include toți cei trei agenți și apelurile intermediare. Nu calcula quota din lungimea mesajelor în browser.

La `quota_exhausted`/limită atinsă:

- Blochează trimiterea de noi cereri AI și arată mesaj clar de limită atinsă.
- Salvează proiectul/draftul și păstrează accesul la istoricul, documentele și operațiile manuale permise. Nu promite recalculare AI fără cotă disponibilă.
- Oferă butonul „Solicită acces suplimentar”, cu motiv opțional și statusul cererii; administratorul/consultantul autorizat aprobă în backend. Nu reseta local limita.
- După aprobare, reîncarcă quota și oferă reluarea acțiunii suspendate în siguranță, fără dublarea modificărilor.

## 11. Ofertă, documentație și producție

Clientul vede oferta PDF, serviciile, valabilitatea și starea comenzii. Acceptarea ofertei îngheață versiunea; modificările ulterioare cer revizie. Plăți/facturi/transport pot fi simulate explicit în MVP. Personalul tehnic vede BOM, cut list, plan de nesting, DXF, planuri de cantuire/găurire și raport când sunt disponibile; poate descărca, verifica și aproba potrivit rolului. Un DXF generic nu înseamnă program CNC executabil. Nu afișa „gata de producție” fără aprobările și validările efective.

### 11.1 Interfață pentru Documentation & Execution Agent

- După acceptarea ofertei, afișează starea pregătirii documentației pentru versiunea și comanda acceptate. LangGraph apelează agentul tehnic prin A2A; frontendul primește progresul și rezultatele autorizate prin AG-UI/API, fără să gestioneze taskurile A2A direct.
- Workspace tehnic cu lista documentelor (desen general, BOM, cut list, nesting, DXF, cantuire, găurire/frezare, flux tehnologic, montaj, raport, control calitate, ambalare/etichete), status, versiune și linkuri de descărcare autorizate. Afișează doar documentele realmente disponibile.
- Afișează explicația agentului privind succesiunea operațiunilor, riscurile, ipotezele, datele lipsă și diferențele față de ofertare. A2UI poate afișa clarificări și acțiuni controlate pentru personalul tehnic.
- Separă statusul generării documentației de aprobarea tehnică și de lansarea producției. Documentele preliminare sau incomplete nu sunt marcate gata de CNC. Aprobarea este o acțiune explicită a utilizatorului autorizat, verificată în backend.
- Dacă este necesară o schimbare a designului acceptat, deschide un flux de revizie; nu edita comanda sau oferta inițială. Clientul nu vede costuri interne sau documente restricționate.
- Quota AI include și agentul de documentare; afișează statusul real dacă pregătirea asistată este suspendată. Documentele deja generate rămân accesibile conform permisiunilor.

## 12. Criterii de acceptare și testare frontend

- [ ] Creare/redeschidere proiect, buget opțional și clarificări interactive fără solicitarea repetată a datelor cunoscute.
- [ ] Upload fotografii, status real, model 3D/alternativă manuală și confirmarea măsurătorilor.
- [ ] Randare model parametric corectă ca scară, transformări și materiale.
- [ ] Selectare individuală ușă/poliță/corp, highlight, ID în contextul chatului, modificarea componentei corecte.
- [ ] Editare manuală și AI au aceeași stare; modificarea respinsă nu corupe scena.
- [ ] Cerere imposibilă: erori vizibile și alternative fără modificare neaprobată.
- [ ] AG-UI snapshot/delta, reconnect și A2UI cu componente/acțiuni validate.
- [ ] Modificare design → versiune nouă → estimare stale → preț actualizat pentru versiunea corectă.
- [ ] Conflict de versiune și răspuns întârziat nu suprascriu modelul curent.
- [ ] Undo/Redo/Restore și reluare după refresh.
- [ ] Quota epuizată blochează AI, permite solicitarea de acces și păstrează proiectul.
- [ ] Acceptare explicită ofertă și descărcare documente; costurile interne nu apar clientului.
- [ ] Personalul tehnic vede pachetul agentului de execuție, explicațiile, blocajele, statusul preliminar și aprobarea distinctă, toate legate de versiunea acceptată.
- [ ] Loading, empty, error, offline/reconnect, stări incomplete și accesibilitate pentru controale.

## 13. Priorități pentru hackathon (48h)

**P0:** un workspace, o familie de dulapuri din panouri, dimensiuni cameră manuale/confirmate, canvas, selecție pe ID, chat AG-UI, cel puțin un formular A2UI, actualizare versiune și preț, alternativă buget, quota/cerere acces, acceptare ofertă, progres Documentation & Execution Agent și descărcare BOM/cut list/DXF cu raport preliminar și blocaje. Demonstrația trebuie să fie coerentă end-to-end.

**P1:** integrarea reconstrucției reale din fotografii (parte din viziunea produsului; risc tehnic pentru 48h), vizualizarea nestingului, multi-select, Undo/Redo complet, roluri și administrare extinsă. Dacă reconstrucția nu este gata, fallback-ul manual rămâne funcțional și este declarat ca atare.

**P2:** editor complex pentru forme neregulate, furnizori live, plăți/facturare reale, urmărire producție și logistică live, CAM specific utilajului.

Nu prezenta funcționalități simulate drept operațiuni reale. Un model 3D editabil cu propagare reală în preț și DXF valorează mai mult în demo decât multe pagini care nu funcționează.
