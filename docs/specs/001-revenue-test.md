# SPEC-001: Test przychodów, od ksiąg do dokumentów

- Status: zakres zatwierdzony przez właściciela 2026-12-28. Pytania do biegłego: sekcja 4.
- Zmiany po przeglądzie Eksperta badania (#37, odpowiedzi biegłego Q2, Q3, Q5, Q6 i uwagi 7, 9–12, 14): AC-13, AC-17, AC-23, AC-29, AC-30, AC-61–AC-70.
- Zmiany po decyzjach w PR #49 (właściciel: odpowiedź B o kolumnie `T`; biegły: odpowiedź A o pozycjach bez dowodu): AC-29, AC-32.
- Zmiana po decyzji właściciela w PR #50 (pytanie Eksperta badania, odpowiedź A; #52) i odpowiedziach w PR #54 (biegły: 1A, 2A; właściciel: 3A): AC-9, AC-73–AC-75.
- Zadania: `scripts/zadania/01`–`18`

## 1. Cel
Biegły sprawdza, czy zapisy przychodów mają pokrycie w fakturach: we właściwej kwocie, okresie i u właściwego kontrahenta.

## 2. Zakres
**W zakresie:** JPK_KR (1), JPK_KR_PD (1) wersja 1-1, Excel, PDF z warstwą tekstową, faktury XML z KSeF (SPEC-003), dziennik wykonań i ustalenia (SPEC-002), przychody, eksport arkusza.
**Poza zakresem:** skany (OCR), sprzedaż niezaksięgowana, inne obszary, konta użytkowników, AI, automatyczne liczenie istotności, test rozgraniczenia na przełomie roku (próba zapisów po dacie bilansu).
Projekcję zniekształceń na zbiór (odpowiedź biegłego Q1 A) opisze osobna zmiana specyfikacji (#37, PR 2).

**Stwierdzenia i podstawa KSB** (do potwierdzenia przez biegłego, tekst nieotwarty):

| Stwierdzenie | Czy test je obejmuje | Podstawa |
| --- | --- | --- |
| Wystąpienie | Częściowo: faktura sprzedaży od jednostki potwierdza ujęcie faktury, nie wykonanie sprzedaży | KSB 500, KSB 240 |
| Dokładność | Tak: kwota netto, kontrahent, waluta | KSB 500 |
| Rozgraniczenie okresów | Tylko sygnał (AC-23); ocena należy do biegłego | UoR art. 6, KSR 15 |
| Klasyfikacja | Częściowo: konta przychodów a zbiór (AC-56–AC-60) | KSB 330 |
| Kompletność | Nie (T19) | KSB 330 |

## 3. Kryteria akceptacji
Liczby pochodzą z `test-data/expected/`.

### Podstawy
- **AC-1**: Kwoty są w groszach jako liczby całkowite; `1 234,56`, `(1 234,56)`, `-1234.56` i liczba z Excela dają ten sam zapis; wartość nieczytelna to błąd, nie zero.
- **AC-2**: Numery dokumentów są zgodne tylko przy identycznym zapisie; pomijane są jedynie spacje na początku i końcu. `fs 2-04-2026` ≠ `FS/2/04/2026`, `FS/2/4/2026` ≠ `FS/2/04/2026`.
  Do wskazania faktury służy osobny klucz wyszukiwania (wielkie litery, separatory jako `/`, bez zer wiodących), który nie rozstrzyga o zgodności. `FS/1/12/2026` i `FS/11/2/2026` mają różne klucze.

### Import
- **AC-3**: `JPK_KR_2026.xml` daje 226 zapisów i 585 wierszy, 16 426 347,12 zł po obu stronach.
- **AC-4**: `JPK_KR_PD_2026.xml` daje te same zapisy i kwoty co JPK_KR, a dodatkowo NIP kontrahenta i numer KSeF.
- **AC-5**: Plik jest czytany strumieniowo, z postępem i możliwością przerwania. Zły format, zła wersja i uszkodzony XML mają osobne komunikaty.
- **AC-6**: `Ksiegi_2026.xlsx` po wskazaniu kolumn daje te same zapisy co JPK_KR_PD.
- **AC-7**: `Przychody_2026_do_czyszczenia.xlsx` daje 127 wierszy i 7 236 646,34 zł. Pominięte wiersze (tytuły, sumy, puste) są wymienione z powodem.
- **AC-8**: Mapowanie kolumn i kont można zapisać jako profil i użyć ponownie.

### Kontrola ksiąg
- **AC-9**: Sprawdzane są: liczby wierszy i sumy kontrolne, Winien = Ma w całości i w każdym zapisie, zgodność zapisów z obrotami kont, luki i powtórzenia numerów, zgodność dat księgowania z okresem podanym w pliku oraz zgodność okresu pliku z okresem zlecenia (AC-73–AC-75).
- **AC-10**: `JPK_KR_2026_niekompletny.xml`: 584 wiersze zamiast 585, różnica 23 054,43 zł, wskazany zapis `1/SP/07/2026` i konto `730-1`. Dalsza praca wymaga decyzji biegłego z uzasadnieniem.
- **AC-11**: Kontrola, której nie da się wykonać w danym formacie, ma wynik „niesprawdzone”, a nie „zaliczone”. Wynik „niesprawdzone” też wymaga decyzji biegłego z uzasadnieniem przed dalszą pracą (decyzja właściciela, PR #23).
  Luki w numeracji: numer `liczba/seria` (np. `7/SP/03/2026`), w każdej serii numery od 1 bez przerw; inna postać numeru (także zera wiodące, np. `01/SP/03/2026`, i numer `0`) daje „niesprawdzone”. Ten sam niezbilansowany zapis może pojawić się jako `unbalanced` w kilku kontrolach (sumy Wn/Ma i bilans zapisu), bo tłumaczy każdą z tych niezgodności. Kolejne brakujące numery są zgłaszane jako jeden zakres.
- **AC-73**: Kontrola „Okres pliku zgodny z okresem zlecenia” porównuje `DataOd` i `DataDo` z nagłówka JPK z okresem zlecenia. Zgodność to równość obu dat (odpowiedź biegłego, PR #54). Oczekiwany okres pliku: `filePeriod` w `test-data/expected/control.json`.
  - Given zlecenie 2026-01-01 – 2026-12-31, When wczytam `JPK_KR_2026.xml`, `JPK_KR_PD_2026.xml` albo `JPK_KR_2026_niekompletny.xml` (nagłówek 2026-01-01 – 2026-12-31), Then kontrola ma wynik „zaliczone” (pułapka: w `JPK_KR_2026_niekompletny.xml` inne kontrole mają błąd, ta nie).
  - Given zlecenie 2025-01-01 – 2025-12-31 (inny rok) albo 2026-01-01 – 2026-06-30 (część roku pliku), When wczytam `JPK_KR_2026.xml`, Then kontrola ma wynik „błąd”, a wynik całości to „błąd”. Kontrola „Daty księgowania w okresie” nadal porównuje daty z okresem z pliku i ma wynik „zaliczone”.
  - Niezgodność pokazuje okres zlecenia, okres z pliku oraz datę lub daty, które się różnią. Dowód (SPEC-002, AC-42) wskazuje plik, jego SHA-256 i ścieżki XML `Naglowek/DataOd` i `Naglowek/DataDo`; okres zlecenia pochodzi z danych zlecenia.
  - Dalsza praca wymaga decyzji biegłego z uzasadnieniem, jak w AC-10.
  - Interfejs: krok „Księgi” dostaje okres zlecenia. Tabela „Kontrola | Wynik | Problemy” (DESIGN.md, „Wynik kontroli”) ma osobny wiersz „Okres pliku zgodny z okresem zlecenia”. Problem jest punktem: „Okres zlecenia: 2025-01-01 – 2025-12-31. Okres w pliku: 2026-01-01 – 2026-12-31.” Lista danych pliku pokazuje oba okresy.
- **AC-74**: Arkusz Excel nie podaje okresu, więc kontrola ma wynik „niesprawdzone” z powodem „format nie podaje okresu” (AC-11). Daty księgowania z Excela porównuje się z okresem zlecenia.
- **AC-75**: Zmiana okresu zlecenia po wczytaniu ksiąg unieważnia wynik tej kontroli i decyzję biegłego; kontrola jest wykonywana ponownie, historia obu zostaje (jak AC-60).
  Poza zakresem: zawężenie zbioru do zapisów z okresu zlecenia. Zapisy spoza okresu zlecenia zostają w zbiorze, a biegły rozstrzyga je w decyzji.

### Zbiór i próba
- **AC-12**: Konta `700-1` i `730-1` dają 127 pozycji w 126 zapisach, razem 7 236 646,34 zł.
- **AC-13**: MUS (interwał 100 000 zł, start 37 000 zł): 73 trafienia, 68 pozycji. Kwoty ujemne są poza zbiorem MUS i jest to pokazane.
- **AC-61**: Przy MUS widać uzgodnienie zbiorów: zbiór 127 pozycji, 7 236 646,34 zł = zbiór MUS 126 pozycji, 7 241 646,34 zł + kwoty ujemne 1 pozycja (`11/SP/08/2026`, T14), −5 000,00 zł. Pozycja zerowa trafia do osobnego wiersza z kwotą 0,00 zł. Różnica uzgodnienia inna niż 0,00 zł to błąd silnika.
- **AC-62**: Gdy są kwoty ujemne poza MUS, dalsza praca wymaga decyzji biegłego o procedurze dla tych pozycji (np. wszystkie doborem celowym) z uzasadnieniem, jak w AC-10. System nie proponuje procedury. Pozycje wybrane tą decyzją są oznaczone jak w AC-18.
- **AC-63**: Start MUS i start doboru systematycznego mają zapisane źródło: wyliczony z ziarna albo wpisany ręcznie (wariant do decyzji biegłego, sekcja 4). Eksport pokazuje wszystkie losowania z dziennika wykonań (AC-40) z parametrami, nie tylko ostatnie, i która próba została użyta.
- **AC-14**: Dobór od progu 150 000 zł: 4 pozycje. Systematyczny co 10 od 4.: 13 pozycji.
- **AC-15**: Losowy, ziarno `2026-TEST-1`, 25 pozycji: lista z `samples.json`. Algorytm: SHA-256 z `ziarno|nr zapisu|konto`, rosnąco.
- **AC-16**: Metoda własna: reguła (konto, kontrahent, okres, kwota, słowo w opisie, rodzaj dowodu) albo wklejona lista; wymaga nazwy i uzasadnienia.
- **AC-17**: Metody można łączyć; pozycja wybrana kilka razy jest testowana raz i pamięta wszystkie powody. Zapis próby zawiera parametry i wersję algorytmu.
- **AC-64**: Przy łączeniu doboru od progu z MUS najpierw wybiera się pozycje kluczowe (od progu), a MUS losuje tylko z reszty zbioru. Dla progu 150 000 zł 4 pozycje z AC-14 nie należą do zbioru MUS; uzgodnienie z AC-61 ma dodatkowy wiersz „pozycje kluczowe”. Zniekształcenia pozycji kluczowych i próbki MUS są sumowane osobno, a tylko część z MUS podlega projekcji. Każda pozycja należy do jednej części; pierwszeństwo ma pozycja kluczowa. Oczekiwane liczby dopisze zadanie do `samples.json` (klucz `combined`) z niezależnego wyliczenia.
- **AC-18**: Wynik doboru celowego i własnego jest oznaczony: „nie przenosić na cały zbiór”.

### Zgodność zbioru ze sprawozdaniem
Sprawdza, czy wybrane konta składają się na całą kwotę przychodów w sprawozdaniu, zanim biegły oprze na nich próbę. Pełne przypisanie kont do wszystkich pozycji sprawozdania jest poza zakresem etapu 1.
- **AC-56**: Biegły wpisuje kwotę przychodów ze sprawozdania. System pokazuje sumę każdego wybranego konta, sumę razem i różnicę (sprawozdanie minus konta), z dokładnością do grosza.
- **AC-57**: Dla kwoty 7 236 646,34 zł: `700-1` 3 621 796,80 zł, `730-1` 3 614 849,54 zł, różnica 0,00 zł, wynik „zaliczone”. Wynik jest taki sam dla JPK_KR, JPK_KR_PD i `Ksiegi_2026.xlsx`.
- **AC-58**: Gdy wybrane jest tylko `700-1`, różnica wynosi 3 614 849,54 zł. Każda różnica, także 0,01 zł, daje wynik „niezaliczone” i jest pokazana. System nie dobiera kont, żeby ją usunąć.
- **AC-59**: Bez kwoty ze sprawozdania wynik to „niesprawdzone”. Przy „niezaliczone” i „niesprawdzone” dalsza praca wymaga decyzji biegłego z uzasadnieniem, jak w AC-10 i AC-11.
- **AC-60**: Zmiana wybranych kont lub kwoty unieważnia poprzedni wynik i decyzję; historia obu zostaje.

### Dokumenty
- **AC-19**: 123 z 124 plików ma tekst; `dok_071.pdf` jest oznaczony jako skan.
- **AC-20**: Numer, data wystawienia, data sprzedaży, NIP nabywcy, kwota netto, waluta, kwota netto w PLN, numer KSeF i numer faktury korygowanej są zgodne z `documents.json` dla wszystkich 123 plików.
- **AC-21**: Każde pole ma stronę i położenie. Pole nieznalezione albo niejednoznaczne jest puste z powodem i można je wpisać ręcznie; wpis ręczny jest oznaczony.

### Porównanie
- **AC-22**: Dopasowanie: numer KSeF, potem klucz wyszukiwania numeru dokumentu (AC-2). Jeśli zapis numeru różni się od faktury, faktura jest wskazana, a pozycja ma wyjątek „numer dokumentu” z oboma zapisami obok siebie. Wyjaśnia ją biegły; system nie przyjmuje, że to ta sama faktura. Kwota, data i kontrahent rozstrzygają tylko niejednoznaczność; samo ich podobieństwo daje najwyżej podpowiedź, nie dopasowanie.
- **AC-23**: Miesiąc i rok księgowania porównuje się z datą sprzedaży, a gdy jej brak, z datą wystawienia. Inny rok jest osobnym wyjątkiem. Oba wyjątki („Inny miesiąc”, „Inny rok”) są **sygnałem rozgraniczenia**, a nie błędem okresu: data z faktury (pojęcie VAT) nie rozstrzyga o momencie przychodu bilansowego. System nie proponuje kwoty wpływu; kwotę i ocenę wpisuje biegły w decyzji. Kwoty wpływu T02 i T03 w `cases.json` to przykładowe decyzje biegłego.
- **AC-24**: Wiersze jednego zapisu na różnych kontach przychodów są sumowane przed porównaniem z kwotą netto.
- **AC-25**: Drugi zapis tej samej faktury ma wyjątek „zapis podwójny”.
- **AC-26**: Cały zbiór z JPK_KR_PD, przed ręczną pracą: 112 zgodnych, 11 różnic, 3 bez dokumentu, 1 nieprzypisany skan. Po ręcznym przypisaniu `dok_071.pdf` do `FS/3/11/2026`: 2 bez dokumentu i 1 nieczytelna.
- **AC-27**: Cały zbiór z JPK_KR: 114 zgodnych, 9 różnic, 3 bez dokumentu. Kontrahent i numer KSeF mają wynik „niesprawdzone”.
- **AC-28**: Przypadki T01–T18 mają status i rodzaj wyjątku z `cases.json`. Faktura T19 jest na liście dokumentów bez zapisu, z informacją, że test kompletności jest poza zakresem.

### Ocena i wynik
- **AC-29**: Decyzje: zatwierdzona, do wyjaśnienia, odrzucona z komentarzem. Dopóki nie ma decyzji, pozycja nie wchodzi do sum. Wyjątek: pozycja bez dowodu (brak dokumentu, nieczytelna) jest w sumie „niewyjaśnione” od chwili porównania do zamknięcia (AC-66), także bez decyzji.
- **AC-65**: Zatwierdzona decyzja ze zniekształceniem ma rodzaj wybrany przez biegłego: faktyczne, z osądu albo z projekcji. System rodzaju nie podpowiada. Eksport i podsumowanie podają osobne sumy każdego rodzaju i sumę razem.
- **AC-66**: Zamknięcie testu wymaga decyzji dla każdej pozycji bez dowodu (brak dokumentu, nieczytelna): procedura alternatywna z opisem i dowodem (plik z SHA-256 albo opis dokumentu) albo zniekształcenie w pełnej kwocie zapisu. Pozycji próby nie można wymienić na inną ani usunąć z próby. Do zamknięcia kwota pozostaje w sumie „niewyjaśnione”.
- **AC-67**: Decyzję może przejrzeć druga osoba: przeglądający, data i zakres przeglądu (pozycja, cały test). Eksport pokazuje wykonawcę i przeglądającego przy każdej decyzji oraz informację: „Osoby wpisano ręcznie, aplikacja nie ma kont użytkowników”. Brak przeglądu jest widoczny, ale nie blokuje eksportu.
- **AC-30**: Dla decyzji jak w przykładowym arkuszu: zniekształcenia 230 568,15 zł, od progu 5 000 zł 230 565,15 zł, kwoty niewyjaśnione 411 900,00 zł. Gdy biegły przy zamknięciu (AC-66) uzna T05, T07 i T16 za zniekształcenia w pełnej kwocie: zniekształcenia 642 468,15 zł, niewyjaśnione 0,00 zł.
- **AC-68**: Podsumowanie pokazuje sumę zniekształceń poniżej progu błędów jawnie nieistotnych i ich liczbę: dla przykładowych decyzji 3,00 zł, 1 pozycja (T10).
- **AC-69**: Biegły może wyłączyć pozycję spod progu (np. oznaka oszustwa, powód jakościowy) z uzasadnieniem. Pozycja wyłączona wchodzi do sumy „od progu” mimo niskiej kwoty: po wyłączeniu T10 suma od progu wynosi 230 568,15 zł.
- **AC-31**: Porównanie z istotnością wykonawczą i ogólną jest sygnałem; wniosek wpisuje biegły.
- **AC-32**: Eksport ma zakładki, kolumny i formuły jak `Arkusz_roboczy_przychody_propozycja.xlsx`, pliki źródłowe z SHA-256 oraz pełny opis próby. Odstępstwa od wzoru: `W` to kwota z decyzji biegłego; `T` to status z silnika (wartość, nie formuła; lista wyboru dla dopisanych wierszy i notatka, że się nie przelicza); `X` liczy się według AC-29 i AC-66 z kolumną `AA` „Zamknięcie”; „Zniekształcenia” pokazują liczbę pozycji bez decyzji i pozycji bez dowodu bez zamknięcia z uwagą „Test niezamknięty”. Sumy w Excelu są takie same jak w silniku.
- **AC-70**: Przy każdym pliku źródłowym biegły wpisuje, kto go przekazał, kiedy i w jaki sposób (np. e-mail, nośnik, portal klienta). Pola są opcjonalne, ale puste są widoczne w eksporcie jako „nie wpisano”. Wartość odczytana z nazwy pliku (np. numer KSeF, AC-50) ma źródło „nazwa pliku od jednostki”.
- **AC-33**: Zamknięcie karty nie gubi pracy. Plik projektu przywraca ją na innym komputerze; zawiera dane i decyzje, ale nie pliki PDF, które trzeba wskazać ponownie (sprawdzane po SHA-256).
- **AC-34**: Podczas całego scenariusza aplikacja nie wysyła żadnego żądania poza własny adres. Pilnuje tego polityka CSP i test E2E.

## 4. Pytania do biegłego rewidenta
| Pytanie | Przyjęte do czasu odpowiedzi |
| --- | --- |
| Czy porównywać datę sprzedaży, a wystawienia tylko przy jej braku? | Tak |
| Start MUS i doboru systematycznego (AC-63): wyliczany z ziarna, wpisywany ręcznie z uzasadnieniem, czy oba? | Oba: domyślnie z ziarna (SHA-256 jak AC-15), wpis ręczny z uzasadnieniem (tak powstały dane testowe: start 37 000 zł) |
| Czy korekta faktury z innego roku ma być osobnym wyjątkiem (uwaga 6 z #37)? | Nie w tej zmianie |
| Czy wzór MUS i współczynnik 3,0 (95%, bez oczekiwanych błędów) są właściwe? | Tak, z możliwością wpisania własnych wartości |
| Czy arkusz ma wszystkie potrzebne kolumny? | Układ z propozycji |
| Czy różnica między kontami a sprawozdaniem ma wymagać uzasadnienia przed dalszą pracą? | Tak |
| Czy sprawozdanie w tysiącach złotych wymaga osobnego progu na zaokrąglenia? | Nie; różnica jest pokazana, a biegły ją wyjaśnia |
| Okres pliku a okres zlecenia (AC-73): wymagać równości obu dat, czy wystarczy, że plik obejmuje okres zlecenia? | Odpowiedź biegłego (PR #54): równość obu dat; każda inna sytuacja to „błąd” z decyzją biegłego |
| Czy zmiana okresu zlecenia ma unieważniać wynik kontroli i decyzję (AC-75)? | Odpowiedź biegłego (PR #54): tak, jak przy zmianie kont (AC-60) |
