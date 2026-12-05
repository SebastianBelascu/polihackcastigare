# AI Furniture Manufacturing Platform

Ghid al structurii repository-ului și al fluxului implementat în backend.

## Organizare

- [`backend/`](backend/README.md): aplicația Python, agenții, API-urile și instrucțiunile de pornire.
- [`backend/app/`](backend/app/README.md): implementarea grupată pe responsabilități.
- [`backend/migrations/`](backend/migrations/README.md): evoluția schemei PostgreSQL.
- [`backend/tests/`](backend/tests/README.md): scenarii automate și integrarea protocoalelor.
- `BACKEND.md`, `FRONTEND.md`, `DB_description.md`, `judge_requirements.md`: documente de specificație și cerințe. Comportamentul implementat și limitele sale sunt documentate în README-ul backendului.

## Fluxul produsului implementat

1. Utilizatorul se autentifică prin Supabase; backendul verifică identitatea și accesul la proiect.
2. Clientul creează un proiect și furnizează cerințele sau selectează o componentă existentă.
3. Design Agent este apelat prin A2A și folosește tools MCP pentru a propune geometrie parametrică validată.
4. LangGraph suspendă execuția pentru confirmare. După aprobarea explicită, serviciul de proiect salvează o versiune nouă.
5. Din versiunea exactă se calculează BOM și nesting; Pricing Agent evaluează manopera excepțională, iar motorul determinist calculează prețul.
6. Oferta acceptată fixează versiunea comercială. Agentul tehnic coordonează generarea CSV/DXF/PDF și raportează blocajele.
7. Personalul autorizat consultă documentele și verifică pachetul. Blocajele tehnice împiedică aprobarea pentru producție.

Frontendul este implementat separat și se integrează prin REST, AG-UI și interacțiuni A2UI. Backendul este pregătit pentru configurare Supabase/OpenAI; testele locale nu înlocuiesc verificarea live cu aceste servicii.
