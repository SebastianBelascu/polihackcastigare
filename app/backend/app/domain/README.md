# Domain — contracte și calcule deterministe

Acest folder definește datele validate și logica geometrică/comercială ce nu depinde de judecata unui LLM.

## Fișiere

- `schemas.py`: contracte Pydantic pentru cerințe, buget, cameră, mobilier, componente, mutații și rezultatele agenților.
- `engines.py`: generare parametrică, fezabilitate, BOM, nesting și calcul monetar.

## Flux geometric

1. Parametrii sunt validați prin `WardrobeParameters`.
2. `wardrobe()` generează panouri, spate, polițe și uși pentru șablonul suportat. ID-urile sunt deterministe, iar regenerarea păstrează identitatea componentelor existente.
3. `validate()` verifică limitele configurate, încadrarea, coliziunile între corpuri, clearance-ul, compartimentarea și compatibilitatea materialelor.
4. Rezultatul conține status și probleme cu identificatori. Serviciul decide dacă propunerea poate fi salvată.

Convenții: mm, Y vertical, contur local XY, grosime pe Z și rotații XYZ în radiani. Șablonul actual folosește panouri de 18 mm și spate de 3 mm; nu este un editor de mesh arbitrar.

## Flux comercial

```text
Snapshot validat
  → derive_bom(): piese fizice și materiale
  → nest(): grupare pe material, kerf/margini/rotații, plăci și placement
  → calculate_price(): consum + operații + manoperă excepțională + servicii
  → adaos configurat + taxe configurate → sume în unități minore
```

Nestingul este euristic, dreptunghiular și nu certifică executabilitatea guillotine/CNC. Costurile lipsă produc estimare incompletă, nu cost zero. Ratele demo per panou sunt alocații declarate, nu cuantificări industriale complete.
