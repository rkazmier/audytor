# ADR-0002: Logika badania w osobnej bibliotece TypeScript

- Status: zatwierdzona przez właściciela 2026-12-28

**Decyzja.** `packages/engine` nie zależy od Angulara, DOM ani sieci. Kwoty w groszach jako liczby całkowite.

**Powód.** Ten sam kod testujemy w Node, uruchamiamy w przeglądarce, a w etapie 2 na serwerze.

**Skutki.** Zmiana algorytmu doboru próby lub odczytu wymaga podbicia jego wersji zapisanej w wyniku.
