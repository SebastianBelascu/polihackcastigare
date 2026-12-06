# Tests — verificări automate

Acest folder verifică comportamentele de domeniu și integrarea transporturilor fără a folosi implicit baza Supabase a echipei.

## Organizare

- `conftest.py`: DB SQLite izolată, catalog demo, utilizator și înlocuirea fabricilor de sesiuni în modulele testate.
- `test_domain.py`: geometrie, ID-uri stabile, validare, conflicte, restore, prețuri, oferte, alternative și exporturi inspectabile.
- `test_auth.py`: semnături/expirare/audience/issuer și respingerea escaladării prin user metadata.
- `test_quota.py`: rezervări, reconciliere idempotentă și permisiunile grants MCP.
- `test_protocols.py`: aplicație HTTP reală cu A2A, MCP și AG-UI, confirmare, estimare, acceptare și documente.
- `test_postgres.py`: rezervări concurente pe PostgreSQL, într-o schemă temporară proprie.

## Flux de testare

1. Fixture-urile pregătesc datele și sesiunile izolate.
2. Testele apelează servicii sau endpointuri și verifică efectele persistente, nu doar textul răspunsului.
3. Testul de protocoale parcurge graful și transporturile reale; numai OpenAI și Storage sunt înlocuite controlat.
4. Cu `TEST_CHECKPOINT_URL`, același flux folosește checkpointer PostgreSQL real.
5. Testul de concurență creează o schemă proprie și o șterge la final.

Din `backend/`:

```bash
pytest -q
ruff check app tests migrations main.py
```

Opțional, pe PostgreSQL de test:

```bash
TEST_POSTGRES_URL=postgresql+psycopg:///furniture_platform_dev \
TEST_CHECKPOINT_URL=postgresql:///furniture_platform_dev \
pytest -q
```

Fără `TEST_POSTGRES_URL`, testul concurent este skipped explicit. Testele nu confirmă conectivitatea live Supabase Auth/Storage sau OpenAI; aceasta necesită configurarea mediului echipei.
