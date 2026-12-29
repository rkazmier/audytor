# ADR-0006: Faktury XML z KSeF czytamy z plików

- Status: kierunek zatwierdzony przez właściciela 2026-12-29; merge = zatwierdzenie szczegółów

**Decyzja.** Etap 1 czyta pliki FA(3) wskazane na dysku. Nie łączy się z KSeF.

**Powód.** Pola XML są jednoznaczne, więc odczyt jest pewniejszy niż z PDF. Połączenie z KSeF wymagałoby uprawnień klienta i złamałoby zasadę, że aplikacja niczego nie wysyła.

**Skutki.** Aplikacja nie potwierdza, że plik pochodzi z KSeF, i mówi o tym wprost. PDF pozostaje dla faktur sprzed KSeF i spoza niego.
