# CLI — inițializare și administrare operațională

Acest folder conține comenzi executate explicit de operator, din directorul `backend/`, cu mediul virtual și variabilele de mediu configurate.

## Ordinea inițializării

```bash
alembic upgrade head
python -m app.cli.setup_checkpoints
python -m app.cli.seed
```

1. Alembic creează schema de domeniu, integritatea și RLS.
2. `setup_checkpoints.py` cere SDK-ului LangGraph să creeze/actualizeze tabelele de checkpoint și activează RLS pentru datele private ale workflow-urilor.
3. `seed.py` adaugă idempotent roluri, furnizor, materiale și reguli/tarife demo. Nu înlocuiește automat un catalog existent.

## Bootstrap de rol: `manage.py`

Utilizatorul se autentifică prin Supabase și apelează `GET /me`, apoi operatorul poate rula:

```bash
python -m app.cli.manage grant-role UUID_UTILIZATOR admin
```

Comanda validează utilizatorul și rolul, apoi creează asocierea dacă nu există. Nu există un endpoint public de auto-promovare. După bootstrap, administratorul poate configura membership și catalog prin API.

Comenzile nu sunt executate implicit la fiecare startup al aplicației. Catalogul și prețurile seed sunt date demonstrative, nu reguli tehnice aprobate pentru producție.
