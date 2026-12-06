# Database — persistență relațională

Acest folder conține infrastructura SQLAlchemy și înregistrările persistente ale domeniului.

## Fișiere

- `session.py`: motorul DB, `SessionLocal`, dependency-ul de sesiune HTTP, baza declarativă, UUID-urile și timestampurile UTC.
- `models.py`: cele 55 de tabele de domeniu, relațiile, constrângerile și indexurile FK.

## Fluxul unei operații persistente

1. API-ul sau un serviciu deschide o sesiune SQLAlchemy.
2. Încarcă înregistrările necesare și verifică apartenența lor la proiect și versiune.
3. Serviciul coordonează tranzacția, inclusiv blocările sau actualizările condiționate necesare.
4. `flush()` rezolvă dependențele dintre înregistrări, iar `commit()` publică atomic efectele operației.
5. La un conflict, serviciul oprește mutația și permite clientului să reîncarce starea.

## Surse autoritative

- `project_versions.snapshot` păstrează geometria și cerințele versionate; `projects.current_version_id` indică versiunea curentă.
- Candidații există separat, înainte de commit. BOM, nesting, prețuri și oferte referă versiuni exacte.
- Oferta acceptată și comanda păstrează referințele comerciale istorice.
- Taskurile A2A, conversațiile, quota și auditul sunt persistate distinct.
- Asset-urile păstrează chei Storage permanente, nu URL-uri semnate temporare.

Tabelele LangGraph sunt administrate de SDK. Migrarea schemei de domeniu se face prin [migrations/](../../migrations/README.md), nu prin `create_all()` la pornirea serverului. SQLite este folosit doar pentru testele izolate; producția folosește PostgreSQL/Supabase.
