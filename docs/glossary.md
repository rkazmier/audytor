# Słownik

| Pojęcie | W kodzie | Znaczenie |
| --- | --- | --- |
| Zapis dziennika | `JournalEntry` | Jedna operacja w dzienniku |
| Pozycja przychodu | `RevenueLine` | Wiersz zapisu na koncie przychodów; jednostka doboru próby |
| Zbiór | `Population` | Wszystkie pozycje przychodu w badanym okresie |
| Istotność ogólna | `overallMateriality` | Próg dla sprawozdania jako całości |
| Istotność wykonawcza | `performanceMateriality` | Próg do planowania testów i próby |
| Próg błędów jawnie nieistotnych | `clearlyTrivialThreshold` | Poniżej błąd jest pokazany, ale nie sumowany |
| Klucz numeru dokumentu | `documentNumberKey` | Służy tylko do znalezienia faktury; zgodność numerów sprawdza `sameDocumentNumber` |
| Miesiąc ujęcia | `bookingMonth` | Miesiąc z daty księgowania (`DataKsiegowania`, D_8) |
| Zgodna / Różnica / Brak dokumentu / Nieczytelna | `match` / `difference` / `missing` / `unreadable` | Propozycja statusu |
| Kwota ze sprawozdania | `statementAmount` | Przychody wpisane przez biegłego ze sprawozdania finansowego |
| Zgodność ze sprawozdaniem | `statementReconciliation` | Porównanie tej kwoty z sumą wybranych kont |
| Mapowanie do sprawozdania | `statementMapping` | Przypisanie kont do pozycji sprawozdania; poza etapem 1. To nie jest mapowanie kolumn Excela (AC-8) |
| Ustalenie | `Finding` | Propozycja wyjątku z dowodem; nie jest decyzją |
| Dowód | `Evidence` | Wskazanie zapisu, pola dokumentu lub uruchomienia narzędzia |
| Wpis dziennika wykonań | `RunRecord` | Jedno uruchomienie narzędzia silnika |
| Zniekształcenie | `misstatement` | Zatwierdzony wpływ błędu na przychody roku; plus = zawyżenie |
| Kwota niewyjaśniona | `unexplained` | Brak dowodu; nie jest jeszcze błędem |
| Profil mapowania | `MappingProfile` | Arkusz, wiersz nagłówków i kolumny pól zapisu (także część tekstu komórki, np. konto w opisie); JSON do ponownego użycia |
| Pominięty wiersz | `SkippedRow` | Wiersz Excela poza danymi: tytuł, nagłówek, suma albo pusty; zawsze z powodem |
