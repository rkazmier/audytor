# ADR-0003: Etap 1 bez usług AI

- Status: zatwierdzona przez właściciela 2026-12-28

**Decyzja.** Faktury z warstwą tekstową czytają reguły. Moduł odczytu ma interfejs `FieldExtractor`, więc AI można dodać później.

**Powód.** Najpierw mierzymy skuteczność reguł na prawdziwych układach faktur, lokalnie u biegłego. Usługa AI wymaga zgód i umów.

**Warunek dodania AI.** Każda odczytana wartość musi dosłownie wystąpić w tekście dokumentu; w przeciwnym razie jest odrzucana.
