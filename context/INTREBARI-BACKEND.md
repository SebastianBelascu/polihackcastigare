# Întrebări deschise pentru backend

Frontendul e aliniat la `BACKEND.md` și `FRONTEND.md`. Ce urmează nu apare în documente, așa că l-am propus eu și l-am implementat în mock. Fiecare punct are în cod eticheta `PROPUNERE`. Dacă backendul alege altceva, schimbarea se face într-un singur loc (indicat la fiecare punct).

## 1. Catalogul de materiale

Frontendul are nevoie de lista de materiale ca să deseneze texturile și să ofere variante în inspector.

- Propunere: `GET /materials` → `Material[]` cu `id`, `name`, `kind` (`board|back|metal`), `thickness_mm`, `color_hex`, `texture` (`wood|flat|metal`), `texture_url?`, `available`, `note?`.
- Fără prețuri interne în răspuns.
- Unde se schimbă: `src/contract/snapshot.ts` (`Material`), `src/api/http.ts`.

## 2. Geometria camerei

`Room` din documente are `model_url` și `measurements_status`. Pentru planul 2D, validare și introducerea manuală a cotelor e nevoie de o structură.

- Propunere: `room.geometry = { outline_mm: [x, z][], height_mm, openings: [{ id, type: door|window, wall_index, offset_mm, width_mm, height_mm, sill_mm? }] }`.
- Propunere: `room.reconstruction = { status: none|queued|running|ready|failed, progress, message }`.
- Propunere: `room.assets[]` pentru pozele încărcate.
- Frontendul trimite `geometry` la `POST /projects/{id}/room/confirm`.
- Unde se schimbă: `Room` și `RoomGeometry` în `snapshot.ts`.

## 3. Formatul A2UI

Ce versiune de A2UI folosim și cum arată pe fir? Am pornit de la o formă simplificată, trimisă ca `CUSTOM` cu numele `a2ui.surface`:

```json
{
  "surfaceId": "sf_123",
  "component": "BudgetForm",
  "title": "Ai un buget în minte?",
  "agent": "design",
  "props": {},
  "actions": [{ "name": "submit_budget", "label": "Salvează bugetul", "primary": true }],
  "interaction_id": "int_1"
}
```

- Închiderea unei suprafețe: `CUSTOM a2ui.delete { surfaceId }`.
- Răspunsul utilizatorului merge în următorul `POST /agent`, în `forwardedProps.a2ui_action = { surfaceId, name, data, interaction_id, expected_version_id }`.
- Dacă folosim A2UI oficial (`surfaceUpdate`, `dataModelUpdate`, `beginRendering`), traducerea se face doar în `src/api/a2uiAdapter.ts`.

## 4. Pașii și progresul

- Folosim `STEP_STARTED` / `STEP_FINISHED` cu numele nodurilor LangGraph, ca să afișăm „Calculez piesele”, „Așez piesele pe plăci” etc.
- Numele pe care le recunoaște UI-ul sunt în `src/ui/parts/AgentPanel.tsx`.
- Numele necunoscute apar ca „Lucrez…”.
- Întrebare: sunt acestea numele reale ale nodurilor?

## 5. Ecranul de partajare cu partenerul

Designul aprobat (`design/calm.html`) are un ecran în care partenerul vede variantele și lasă o notă. Nu apare în documente.

- Nu l-am implementat.
- Întrebare: îl facem? Dacă da, avem nevoie de un link de partajare (`POST /projects/{id}/share`) și de un snapshot read-only.

## 6. Urma de activitate (A2A / MCP)

Jurnalul „Ce fac agenții” arată apelurile dintre agenți.

- Frontendul nu vede A2A/MCP direct, așa că propunem un eveniment sanitizat: `CUSTOM activity { protocol: A2A|MCP|LangGraph, from, to, method, summary }`.
- Fără prompturi, fără date interne de cost.
- Întrebare: îl trimite backendul? Dacă nu, jurnalul arată doar AG-UI și REST.

## 7. Rute propuse (nu apar în BACKEND.md §12)

| Rută | Pentru ce |
|---|---|
| `DELETE /projects/{id}/assets/{asset_id}` | ștergerea unei poze |
| `POST /projects/{id}/quotes` | generarea ofertei finale pentru versiunea curentă |
| `GET /quotes/{id}` | reîncărcarea ofertei |
| `POST /orders/{id}/payment/confirm` | plata demo (în producție: webhook de la procesator) |
| `GET /materials` | catalogul (punctul 1) |
| `GET /orders` | lista din atelier |
| `GET /inventory` | stocul de plăci |
| `POST /orders/{id}/procurement/{pid}/decision` | aprobă / respinge comanda la furnizor |
| `POST /orders/{id}/technical-review` | aprobarea tehnică |
| `POST /orders/{id}/release` | pornirea producției (doar cu stoc și aprobare) |
| `GET /ai-access-requests`, `POST /ai-access-requests/{id}/decision` | cererile de acces AI, în atelier |

Toate sunt într-un singur fișier: `src/api/http.ts`.

## 8. Câmpuri propuse în snapshot și comandă

- `Estimate.includes`, `budget_status`, `over_budget_minor`, `delivery_days`, `missing`: ca bara de preț să explice ce include totalul și dacă e în buget.
- `Furniture.dimensions_mm`: gabaritul, ca inspectorul să nu-l deducă din piese.
- `Version.restored_from`: pentru Undo corect după un restore.
- `ProjectSnapshot.quote_id`, `order_id`: ca la reîncărcare să știm pe ce pas suntem.
- `Order.furniture`: geometria versiunii acceptate, pentru previzualizarea din atelier.
- `Order.internal`: costurile interne. Se trimite **doar** personalului firmei.
- `Requirements.budget_asked`.

## 9. Mici convenții de confirmat

- **Erori**: corpul `{ code, message, issues?, current_version_id? }`. Parserul acceptă și `{ detail: … }` de la FastAPI.
- **Coduri folosite în UI**: `VERSION_CONFLICT` (409), `VALIDATION_FAILED` (422), `QUOTA_EXHAUSTED`.
- **Editarea manuală**: `PATCH /components/{id}` cu `{ expected_version_id, idempotency_key, changes }`.
  - Pe ID-ul corpului, `changes` acceptă `width_mm`, `height_mm`, `depth_mm`, `position_mm`, `rotation_rad`, `material_id`.
  - Pe o piesă, doar `material_id`.
- **Rolul**: `X-Demo-Role` e doar pentru demo; în producție îl dă autentificarea.
- **Re-rularea după plată**: după `payment/confirm`, frontendul pornește `POST /agent` cu `trigger: order_paid`, ca agentul de execuție să genereze documentele.
  - Alternativă: backendul pornește singur workflow-ul, iar frontendul doar face polling pe comandă.
