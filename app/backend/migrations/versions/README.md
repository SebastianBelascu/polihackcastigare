# Versions — istoricul migrărilor

Fișierele din acest folder sunt revizii Alembic. Ordinea de execuție este determinată de `down_revision`, nu de ordinea alfabetică a numelor.

## Lanțul implementat

1. `098fb4af017a_create_furniture_domain_schema.py` — creează tabelele domeniului și relațiile inițiale.
2. `2d9a019bf002_integrity_and_supabase_rls.py` — completează FK-ul ciclic pentru versiunea curentă, protejează versiunile imutabile, adaugă verificări de integritate și RLS, plus FK Supabase unde este disponibil.
3. `a1e12a5db73c_index_domain_foreign_keys.py` — indexează FK-urile rămase pentru lookup-uri, ownership și join-uri.
4. `a19aab1d7f89_record_accounting_payment_evidence.py` — adaugă proveniența verificării contabile fără a inventa dovezi pentru înregistrările istorice.
5. `2dfdfa0878a8_idempotent_quote_generation.py` — adaugă cheia unică de idempotency pentru emiterea ofertelor.

## Fluxul unei revizii

Alembic citește revizia curentă → urmează lanțul până la `head` → execută `upgrade()` pentru fiecare revizie → actualizează `alembic_version`. `downgrade()` definește inversul structural pentru verificări și rollback controlat.

După reorganizarea codului, operațiile istorice de schemă rămân aceleași. Numai importurile environmentului Alembic folosesc noua structură de pachete.
