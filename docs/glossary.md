# Słownik

| Pojęcie | W kodzie | Znaczenie |
| --- | --- | --- |
| Zapis dziennika | `JournalEntry` | Jedna operacja w dzienniku |
| Okres zlecenia | `engagementPeriod` | Badany okres z danych zlecenia; kontrola `file-period` porównuje z nim okres z nagłówka pliku (AC-73) |
| Okres pliku | `header.periodStart` / `header.periodEnd` | `DataOd` i `DataDo` z nagłówka JPK; kontrola `booking-period` porównuje z nim daty księgowania |
| Pozycja przychodu | `RevenueLine` | Wiersz zapisu na koncie przychodów; jednostka doboru próby |
| Zbiór | `Population` | Wszystkie pozycje przychodu w badanym okresie |
| Istotność ogólna | `overallMateriality` | Próg dla sprawozdania jako całości |
| Istotność wykonawcza | `performanceMateriality` | Próg do planowania testów i próby |
| Próg błędów jawnie nieistotnych | `clearlyTrivialThreshold` | Poniżej błąd jest pokazany i sumowany osobno (AC-68), ale nie wchodzi do sumy „od progu” |
| Klucz numeru dokumentu | `documentNumberKey` | Służy tylko do znalezienia faktury; zgodność numerów sprawdza `sameDocumentNumber` |
| Miesiąc ujęcia | `bookingMonth` | Miesiąc z daty księgowania (`DataKsiegowania`, D_8) |
| Zgodna / Różnica / Brak dokumentu / Nieczytelna | `match` / `difference` / `missing` / `unreadable` | Propozycja statusu |
| Kwota ze sprawozdania | `statementAmount` | Przychody wpisane przez biegłego ze sprawozdania finansowego |
| Zgodność ze sprawozdaniem | `statementReconciliation` | Porównanie tej kwoty z sumą wybranych kont |
| Mapowanie do sprawozdania | `statementMapping` | Przypisanie kont do pozycji sprawozdania; poza etapem 1. To nie jest mapowanie kolumn Excela (AC-8) |
| Ustalenie | `Finding` | Propozycja wyjątku z dowodem; nie jest decyzją |
| Dowód | `Evidence` | Wskazanie zapisu, pola dokumentu lub uruchomienia narzędzia |
| Rodzaj wyjątku | `ExceptionKind` | Kwota / Inny miesiąc / Inny rok / Brak dokumentu / Nieczytelny / Zapis podwójny / Kontrahent / Numer dokumentu / Numer KSeF / Brak zapisu = `amount` / `other-month` / `other-year` / `missing-document` / `unreadable` / `duplicate-entry` / `counterparty` / `document-number` / `ksef-number` / `missing-entry` |
| Kwota wpływu | `effect` | Proponowana w ustaleniu kwota wpływu na przychody; pusta (`null`) przy sygnale rozgraniczenia (AC-71). Nie jest zniekształceniem, dopóki nie zatwierdzi jej `Decision` |
| Autor propozycji | `Proposer` | Reguła, agent albo biegły, z nazwą i wersją |
| Identyfikator ustalenia | `findingId` | `obszar:rodzaj:przedmiot`, np. `revenue:amount:4/SP/02/2026`; ten sam przy każdym uruchomieniu |
| Wpis dziennika wykonań | `RunRecord` | Jedno uruchomienie narzędzia silnika |
| Zniekształcenie | `misstatement` | Zatwierdzony wpływ błędu na przychody roku; plus = zawyżenie |
| Kwota niewyjaśniona | `unexplained` | Brak dowodu przed zamknięciem testu; przy zamknięciu procedura alternatywna albo zniekształcenie w pełnej kwocie (AC-66) |
| Rodzaj zniekształcenia | `misstatementKind` | `factual` (faktyczne), `judgmental` (z osądu), `projected` (z projekcji); wybiera biegły |
| Sygnał rozgraniczenia | `cutoffSignal` | Data z faktury w innym miesiącu lub roku niż księgowanie; nie jest błędem okresu, ocenia biegły |
| Uzgodnienie zbioru MUS | `musReconciliation` | Zbiór = pozycje kluczowe + zbiór MUS + kwoty ujemne + zera |
| Pozycja kluczowa | `keyItem` | Pozycja od progu wybrana przed MUS; poza zbiorem MUS i poza projekcją |
| Przegląd | `review` | Kto, kiedy i w jakim zakresie przejrzał decyzję |
| Pochodzenie pliku | `fileProvenance` | Kto, kiedy i jak przekazał plik źródłowy |
| Wyłączenie spod progu | `trivialOverride` | Decyzja biegłego, że pozycja poniżej progu jest sumowana |
| Profil mapowania | `MappingProfile` | Arkusz, wiersz nagłówków i kolumny pól zapisu (także część tekstu komórki, np. konto w opisie); JSON do ponownego użycia |
| Pominięty wiersz | `SkippedRow` | Wiersz Excela poza danymi: tytuł, nagłówek, suma albo pusty; zawsze z powodem |
| Skan | `scan` | PDF bez warstwy tekstowej na żadnej stronie; pól nie odczytujemy (bez OCR), biegły wpisuje je ręcznie |
| Wiersz tekstu / fragment | `TextLine` / `TextFragment` | Tekst PDF złożony w wiersz po pokryciu w pionie; fragment ma stronę, położenie i wielkość czcionki |
| Odczyt pól faktury | `FieldExtractor` | Zamienia tekst PDF na pola faktury; w etapie 1 reguły etykiet (`ruleFieldExtractor`, słownik `LABELS`) |
| Pole dokumentu | `DocumentField` | Wartość z surowym tekstem, stroną, położeniem i regułą; pole niepewne jest puste z powodem (`missingReason`) |
| Faktura do porównania | `InvoiceRecord` | Jeden dokument z plikiem XML, PDF albo obydwoma (`linkDocuments`); wartości z XML, różnice plików w `differences` |
| NIP sprzedawcy | `sellerTaxId` | Z `Podmiot1` w XML i z kolumny „Sprzedawca” w PDF; łączy pliki bez numeru KSeF |
| Dopasowanie | `matchDocuments` / `EntryMatch` | Zapis przychodu wskazuje fakturę: ręczne przypisanie, numer KSeF, klucz numeru dokumentu; kwota, data i kontrahent tylko rozstrzygają niejednoznaczność |
| Porównanie | `compareDocuments` / `Comparison` | Zapis (suma wierszy na kontach przychodów) a faktura: kwota, waluta, miesiąc, rok, kontrahent, numer KSeF (`ComparisonCheck`); brak wartości po jednej stronie = „niesprawdzone”. Daje propozycję statusu i ustalenia |
| Podpowiedź | `Hint` | Faktura bez zapisu podobna do zapisu bez faktury (co najmniej dwie zgodne cechy); nie jest dopasowaniem |
| Ręczne przypisanie | `ManualAssignment` | Biegły wskazuje fakturę zapisu (np. skan); cofnięcie to ponowne dopasowanie bez przypisania |
| Decyzja | `Decision` | Ocena biegłego jednej pozycji testu (zapisu): zatwierdzona / do wyjaśnienia / odrzucona = `approved` / `to-clarify` / `rejected`; odrzucona wymaga komentarza |
| Zamknięcie pozycji | `Closure` | Rozstrzygnięcie pozycji bez dowodu: `alternative-procedure` (opis i dowód) albo `full-misstatement` (zniekształcenie w pełnej kwocie zapisu); AC-66 |
| Podsumowanie zniekształceń | `summarizeMisstatements` / `MisstatementSummary` | Sumy z decyzji jak w zakładce „Zniekształcenia” arkusza: razem, od progu, poniżej progu, niewyjaśnione |
| Sygnał istotności | `MaterialitySignal` | \|od progu\| > istotność wykonawcza; \|od progu\| + niewyjaśnione > istotność ogólna. Sygnał, nie wniosek (AC-31) |
| Arkusz roboczy | `exportWorkpaper` / `WorkpaperItem` | Plik Excel: zakładki Zlecenie, Test, Zniekształcenia jak we wzorze oraz Pliki źródłowe i Próba; `W` z decyzji, `X` i sumy jak w `summarizeMisstatements` (AC-32) |
| Wpis ręczny | `manual` | Wartość pola wpisana przez biegłego (`enterFieldManually`); walidowana jak reguła i oznaczona |
