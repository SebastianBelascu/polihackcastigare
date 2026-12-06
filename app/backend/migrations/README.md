# Migrations — evoluția schemei de domeniu

Acest folder conține integrarea Alembic cu modelele SQLAlchemy și istoricul migrărilor PostgreSQL.

## Fișiere

- `env.py`: încarcă configurația din `app/core/config.py` și metadata din `app/database/models.py`.
- `script.py.mako`: șablonul pentru o revizie nouă.
- [`versions/`](versions/README.md): operațiile versionate de creare și modificare a schemei.

## Flux de deploy

1. Operatorul configurează `DATABASE_URL` pentru instanța țintă.
2. Din `backend/`, `alembic upgrade head` aplică reviziile restante în ordinea dependențelor.
3. `alembic check` compară modelele cu schema pentru a detecta diferențe neacoperite.
4. Separat, `python -m app.cli.setup_checkpoints` inițializează tabelele SDK LangGraph.

```bash
alembic upgrade head
alembic current
alembic check
```

Migrările inițializează schema, nu seed-ul comercial. PostgreSQL local este suportat; FK spre identitățile Supabase este adăugat doar dacă `auth.users` există. RLS se aplică tabelelor proprii, iar accesul aplicației este autorizat în backend.

La modificarea modelelor se generează și se inspectează o revizie nouă; migrările deja distribuite nu sunt rescrise pentru a urmări automat metadata. Downgrade-ul se verifică pe baze de test dedicate, deoarece poate elimina date.
