# ADR-0001: Etap 1 działa w przeglądarce, bez serwera

- Status: zatwierdzona przez właściciela 2026-12-28

**Decyzja.** Pliki są przetwarzane lokalnie w Web Workerze. Stan pracy jest w IndexedDB i w pliku projektu.

**Powód.** Akta badania obejmuje tajemnica zawodowa. Pilotaż bez wysyłania danych nie zależy od wyboru hostingu i umów powierzenia.

**Skutki.** Brak kont i pracy zespołowej. Historia lokalna nie jest odporna na celową zmianę. Bardzo duże pliki ogranicza pamięć przeglądarki, dlatego JPK czytamy strumieniowo.
