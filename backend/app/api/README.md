# API — interfața HTTP și AG-UI

Acest folder grupează routerele pentru client, personal și administrare. `app/main.py` le înregistrează în aceeași aplicație FastAPI.

## Module și responsabilități

| Fișier | Funcționalități |
|---|---|
| `routes.py` | Înregistrarea routerelor și endpointurile de identitate și stare |
| `design.py` | Proiecte, editări, candidați și versiuni |
| `workflows.py` | Conversații, confirmări A2UI și streaming AG-UI |
| `commerce.py` | Estimări, oferte, comenzi și exportul contabil |
| `production.py` | Pachete, blocaje, aprobare tehnică și autorizarea producției |
| `access.py` | Consum AI și cereri de extindere a cotei |
| `assets.py` | Încărcarea și descărcarea fișierelor private |
| `administration.py` | Catalog validat, roluri, membership și workspace comercial restricționat |
| `alternatives.py` | Compararea unui set finit de materiale alese explicit și acceptarea candidatului |
| `operations.py` | Operațiuni și costuri reale, plăți verificate și facturi externe |
| `logistics.py` | Ambalare preliminară și cotații pe reguli configurate, fără rezervare transportator |

## Flux REST

`Request validat → current_actor → verificare proiect/rol → serviciu sau motor de domeniu → tranzacție → răspuns public`.

Mutațiile de design folosesc versiunea așteptată și chei de idempotency. Operațiile manuale aplică aceleași reguli ca mutațiile AI. Conflictele și selecțiile stale sunt respinse explicit.

## Flux AG-UI în `workflows.py`

1. `POST /agent` validează contextul și apartenența threadului la utilizator/proiect.
2. Obține un lease pentru a evita două execuții simultane pe thread, apoi citește checkpointul curent.
3. Validează execuția nouă sau reluarea interacțiunii și persistă starea necesară.
4. Emite lifecycle și snapshot inițial, apoi rulează graful și publică etapele parcurse.
5. Pentru interrupt trimite suprafața A2UI; la final emite delta, snapshot autoritativ și răspunsul public.
6. Persistă statusul și mesajul; lease-ul este eliberat inclusiv la eroare sau deconectare.

Rutele dedicate de estimare/documentație folosesc aceeași cale AG-UI. Tools și starea internă nu sunt preluate ca autoritate din payloadul frontendului.

## Fluxuri specifice

- **Alternative:** selecție și materiale explicite → candidat validat → nesting global → comparație preliminară → commit numai la alegerea utilizatorului → reevaluare obligatorie înainte de ofertă.
- **Ofertă:** estimare completă și review unde este necesar → PDF în Storage → acceptare explicită de proprietar → comandă.
- **Producție:** pachet exact fără blocaje + review tehnic + plata necesară verificată → autorizare job. Nu este pornit un utilaj.
- **Asset-uri:** upload limitat și validat → cheie privată Storage → descărcare autorizată prin URL semnat.

Datele comerciale interne și documentele tehnice sunt protejate server-side. Contractele complete sunt disponibile în OpenAPI `/docs` și în [README-ul backendului](../../README.md).
