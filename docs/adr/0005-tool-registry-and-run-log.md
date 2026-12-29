# ADR-0005: Rejestr narzędzi, dziennik wykonań i wspólne ustalenia

- Status: kierunek zatwierdzony przez właściciela 2026-12-29; merge = zatwierdzenie szczegółów

**Decyzja.** Funkcje silnika są dostępne także jako narzędzia z nazwą, wersją i opisem danych. Każde uruchomienie trafia do dziennika. Wszystkie obszary badania zwracają ustalenia w jednym formacie, zawsze z dowodem.

**Powód.** Pracę trzeba umieć odtworzyć. Ten sam opis narzędzi posłuży później innym modułom i automatyzacji, bez przebudowy silnika. Dopisanie tego po zadaniach dopasowania i porównania oznaczałoby zmianę gotowego kodu.

**Skutki.** Etap 1 nadal nie używa AI (ADR-0003). Propozycja reguły lub agenta nigdy nie zastępuje decyzji biegłego. Dziennik lokalny nie jest odporny na celową zmianę (ADR-0001).
