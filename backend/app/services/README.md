# Services — cazuri de utilizare și tranzacții

Acest folder implementează operațiile reutilizate de rutele HTTP, tools MCP și nodurile deterministe LangGraph.

## Proiecte: `projects.py`

```text
Acces proiect → încărcare versiune exactă → propunere snapshot
  → validare deterministă → candidat persistent
  → verificare versiune curentă și permisiuni → commit atomic
  → versiune nouă + avansare pointer + invalidare rezultate draft dependente
```

Cheile de idempotency nu pot fi reutilizate cu alt input. Modificările pe selecție verifică ID-urile; selecția stale nu este substituită automat. Restore creează o versiune nouă. Ofertele acceptate și prețurile istorice asociate nu sunt rescrise. `public_snapshot` exclude defalcările comerciale interne.

## Comercial: `commercial.py`

1. `prepare_estimate` validează versiunea, prețurile disponibile și regulile, apoi salvează opțiunea de material, BOM și nesting.
2. Workflow-ul solicită separat evaluarea Pricing Agent.
3. `finish_estimate` validează evaluarea, salvează manopera și calculează prețul pe ratele capturate.
4. `create_quote` cere estimare completă, versiune curentă și review comercial unde este necesar.
5. `accept_quote` cere proprietarul, ofertă validă și versiunea potrivită; creează idempotent comanda.

## Documente și Storage: `documents.py`

1. `order_context` încarcă snapshotul acceptat și datele BOM/nesting asociate.
2. Sunt determinate blocajele tehnice reale ale șablonului.
3. Motoarele de export generează Excel (.xlsx), DXF și PDF; pachetul include și nesting JSON.
4. Asset-urile sunt încărcate în Storage privat, iar DB păstrează cheile și checksumurile.
5. Descărcarea folosește URL-uri semnate după verificarea drepturilor în API.

Pachetele sunt preliminare când lipsesc specificații; generarea fișierelor nu reprezintă aprobare pentru producție.

## Quota: `quota.py`

```text
Înainte de OpenAI: rezervare atomică → apel provider
  → usage real: reconciliere și eliberarea restului
  → usage necunoscut: taxare conservatoare a rezervării
```

Reconcilierea repetată nu taxează din nou aceeași execuție. Rezervările concurente sunt condiționate de disponibilul cotei.
