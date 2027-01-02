# SPEC-003: Faktury XML z KSeF

- Status: szkic (merge = zatwierdzenie). Pytania do biegłego: sekcja 4. Zmiany po przeglądzie Eksperta badania (#37): AC-49, AC-50.
- Decyzja: ADR-0006
- Zadanie: „Silnik: faktury XML z KSeF”

## 1. Cel
Biegły wczytuje faktury ustrukturyzowane przekazane przez klienta. Wartości są odczytane z pól XML, bez rozpoznawania układu strony.

## 2. Zakres
**W zakresie:** pliki XML FA(3) sprzedaży z dysku, korekty, waluta obca, praca razem z PDF.
**Poza zakresem:** pobieranie z KSeF i potwierdzanie w KSeF (aplikacja niczego nie wysyła), FA(2) i starsze, faktury zakupu, archiwa ZIP.

## 3. Kryteria akceptacji
Liczby pochodzą z `test-data/expected/ksef-invoices.json`.

- **AC-45**: 93 pliki z `test-data/4_Faktury_KSeF` dają numer, datę wystawienia, datę sprzedaży, identyfikator nabywcy, walutę, kwotę netto, kwotę netto w walucie, numer KSeF i numer faktury korygowanej jak w pliku oczekiwanych wyników. Suma netto: 5 295 488,47 zł.
- **AC-46**: Każde pole ma źródło: plik i ścieżkę elementu XML. Wynik ma ten sam typ `Document` co PDF, więc porównanie nie rozróżnia formatu.
- **AC-47**: Kwota netto to suma pól `P_13_*`. Na korekcie jest to różnica, także ujemna. Gdy wypełnione jest `P_13_11` (marża), kwota netto jest pusta z powodem.
- **AC-48**: Data sprzedaży to `P_6`, a gdy go brak, jednakowa data `P_6A` ze wszystkich wierszy. Różne daty w wierszach albo `OkresFa`: pole puste z powodem. Gdy nie ma żadnej z tych dat, pole jest puste i obowiązuje AC-23.
- **AC-49**: Kwota netto w PLN dla waluty obcej to kwota razy `KursWaluty`, zaokrąglona do pełnego grosza (połowa od zera, także dla kwot ujemnych) i oznaczona jako wyliczona; reguła zaokrąglenia jest zapisana przy polu. Brak kursu albo różne kursy w wierszach: pole puste z powodem. `KursWaluty` to kurs według przepisów o VAT, a księgi stosują kurs według UoR art. 30 (do potwierdzenia przez biegłego, tekst nieotwarty). Gdy kwota w walucie jest zgodna, a w PLN nie, różnica ma kod wyjaśnienia `exchange-rate` (AC-71), jak w T09, i nie jest automatycznie zniekształceniem.
- **AC-50**: Numeru KSeF nie ma w treści faktury. Odczytujemy go z nazwy pliku, jeśli ma pełną budowę numeru. 3 pliki `faktura_01`–`03.xml` nie mają go w nazwie: pole jest puste z powodem, a kontrola numeru KSeF ma wynik „niesprawdzone”. Numer odczytany z nazwy pliku ma źródło „nazwa pliku od jednostki” (AC-70), a nie ścieżkę elementu XML.
- **AC-51**: Zła suma kontrolna numeru KSeF (CRC-8, wielomian 0x07) to ostrzeżenie, nie odmowa. W zestawie testowym sumy są celowo nieprawdziwe.
- **AC-52**: Inna wersja struktury, uszkodzony XML i XML niebędący fakturą mają osobne komunikaty; pozostałe pliki są wczytane. Deklaracja DTD lub encje w pliku powodują jego odrzucenie. Błędne pliki do AC-47, AC-48, AC-49 i AC-52 testy tworzą w pamięci; w zestawie testowym wszystkie faktury są poprawne.
- **AC-53**: Plik XML i PDF z tym samym numerem KSeF to jeden dokument z dwoma plikami. Bez numeru KSeF łączy je ten sam numer faktury i NIP sprzedawcy. Wartości pochodzą z XML, a każda różnica między plikami jest pokazana.
- **AC-54**: Cały zbiór z JPK_KR_PD daje takie same wyniki jak w AC-26 (112, 11, 3) w dwóch układach: 93 faktury XML zamiast odpowiadających im PDF oraz wszystkie PDF razem z XML. Test dopisuje zadanie porównania, gdy powstanie; to zadanie sprawdza zgodność pól i łączenie plików.
- **AC-55**: Przy dokumencie z XML jest informacja: „Pliku nie potwierdzono w KSeF”.

## 4. Pytania do biegłego rewidenta
| Pytanie | Przyjęte do czasu odpowiedzi |
| --- | --- |
| Czy przy różnicy między XML a PDF wartości brać z XML i pokazywać różnicę? | Tak |
| Czy plik XML od klienta wystarcza, czy trzeba go potwierdzić w KSeF? | Pokazujemy informację, że go nie potwierdzono |
| Czy kwotę w PLN liczyć kursem z faktury (`KursWaluty`)? | Tak, oznaczona jako wyliczona |
| Jak zaokrąglać kwotę w PLN, gdy iloczyn nie daje pełnych groszy? | Do pełnego grosza, połowa od zera (odpowiedź 1A w PR #43) |
| Czy suma kontrolna numeru KSeF to CRC-8: wielomian 0x07, wartość początkowa 0x00, bez odbicia bitów, z pierwszych 32 znaków? | Tak (odpowiedź 2A w PR #43) |
| Jak traktować faktury zaliczkowe i rozliczeniowe (`RodzajFaktury` ZAL, ROZ, KOR_ZAL, KOR_ROZ)? | Kwota netto to suma `P_13_*` jak zwykle; przy dokumencie jest ostrzeżenie `advance-invoice` z rodzajem faktury, np. „Faktura zaliczkowa: kwota to zaliczka, nie przychód”. Biegły sam ocenia porównanie (odpowiedź 3A w PR #43) |

## 5. Źródła
- [Broszura o strukturze FA(3), Ministerstwo Finansów](https://ksef.podatki.gov.pl/media/nuclnu0w/broszura-informacyjna-dotyczaca-struktury-logicznej-fa-3.pdf)
- [Budowa numeru KSeF, Ministerstwo Finansów](https://ksef.podatki.gov.pl/media/pebnjq5y/ksef-numer-ksef.pdf)

Pliki testowe zbudowano według broszury. Nie sprawdzono ich pełnym plikiem XSD.
