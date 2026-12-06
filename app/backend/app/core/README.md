# Core — configurare și acces

Acest folder definește contextul de încredere al aplicației: configurația serverului, identitatea utilizatorilor și drepturile asupra proiectelor.

## Fișiere

- `config.py`: citește variabilele de mediu și `.env`, validează limitele de consum și furnizează configurația memorată prin `settings()`.
- `security.py`: verifică JWT-urile Supabase, construiește `Actor` și aplică ownership/membership/roluri.

## Flux de autentificare

1. Ruta HTTP cere `current_actor` prin dependency injection.
2. Tokenul Bearer este verificat cu JWKS Supabase: semnătură ES256/RS256, issuer, audience, expirare și subject UUID.
3. Dacă profilul local nu există, este creat pe identitatea semnată.
4. Rolurile sunt încărcate din DB prin `actor_from_db`; metadatele editabile ale utilizatorului nu acordă privilegii.
5. `project_access` verifică proiectul, proprietarul și membershipul. Operațiile de personal cer rolul potrivit pe proiect; administratorul are acces administrativ.

Serviciile și tools revalidează accesul; verificarea din router nu este singurul control. Modulele interne pot reconstrui actorul din DB pentru a evita folosirea unor roluri vechi sau furnizate de client.

Configurația și credențialele sunt folosite exclusiv server-side și nu sunt incluse în snapshoturile publice.
