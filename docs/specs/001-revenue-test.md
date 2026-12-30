# SPEC-001: Test przychodów, od ksiąg do dokumentów

- Status: zakres zatwierdzony przez właściciela 2026-12-28. Pytania do biegłego: sekcja 4.
- Zadania: `scripts/zadania/01`–`18`

## 1. Cel
Biegły sprawdza, czy zapisy przychodów mają pokrycie w fakturach: we właściwej kwocie, okresie i u właściwego kontrahenta.

## 2. Zakres
**W zakresie:** JPK_KR (1), JPK_KR_PD (1) wersja 1-1, Excel, PDF z warstwą tekstową, faktury XML z KSeF (SPEC-003), dziennik wykonań i ustalenia (SPEC-002), przychody, eksport arkusza.
**Poza zakresem:** skany (OCR), sprzedaż niezaksięgowana, inne obszary, konta użytkowników, AI, automatyczne liczenie istotności, prognoza błędu na zbiór.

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
- **AC-9**: Sprawdzane są: liczby wierszy i sumy kontrolne, Winien = Ma w całości i w każdym zapisie, zgodność zapisów z obrotami kont, luki i powtórzenia numerów, zgodność dat księgowania z okresem.
- **AC-10**: `JPK_KR_2026_niekompletny.xml`: 584 wiersze zamiast 585, różnica 23 054,43 zł, wskazany zapis `1/SP/07/2026` i konto `730-1`. Dalsza praca wymaga decyzji biegłego z uzasadnieniem.
- **AC-11**: Kontrola, której nie da się wykonać w danym formacie, ma wynik „niesprawdzone”, a nie „zaliczone”. Wynik „niesprawdzone” też wymaga decyzji biegłego z uzasadnieniem przed dalszą pracą (decyzja właściciela, PR #23).
  Luki w numeracji: numer `liczba/seria` (np. `7/SP/03/2026`), w każdej serii numery od 1 bez przerw; inna postać numeru (także zera wiodące, np. `01/SP/03/2026`, i numer `0`) daje „niesprawdzone”. Ten sam niezbilansowany zapis może pojawić się jako `unbalanced` w kilku kontrolach (sumy Wn/Ma i bilans zapisu), bo tłumaczy każdą z tych niezgodności. Kolejne brakujące numery są zgłaszane jako jeden zakres.

### Zbiór i próba
- **AC-12**: Konta `700-1` i `730-1` dają 127 pozycji w 126 zapisach, razem 7 236 646,34 zł.
- **AC-13**: MUS (interwał 100 000 zł, start 37 000 zł): 73 trafienia, 68 pozycji. Kwoty ujemne są poza zbiorem MUS i jest to pokazane.
- **AC-14**: Dobór od progu 150 000 zł: 4 pozycje. Systematyczny co 10 od 4.: 13 pozycji.
- **AC-15**: Losowy, ziarno `2026-TEST-1`, 25 pozycji: lista z `samples.json`. Algorytm: SHA-256 z `ziarno|nr zapisu|konto`, rosnąco.
- **AC-16**: Metoda własna: reguła (konto, kontrahent, okres, kwota, słowo w opisie, rodzaj dowodu) albo wklejona lista; wymaga nazwy i uzasadnienia.
- **AC-17**: Metody można łączyć; pozycja wybrana kilka razy jest testowana raz i pamięta wszystkie powody. Zapis próby zawiera parametry i wersję algorytmu.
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
- **AC-23**: Miesiąc i rok księgowania porównuje się z datą sprzedaży, a gdy jej brak, z datą wystawienia. Inny rok jest osobnym wyjątkiem.
- **AC-24**: Wiersze jednego zapisu na różnych kontach przychodów są sumowane przed porównaniem z kwotą netto.
- **AC-25**: Drugi zapis tej samej faktury ma wyjątek „zapis podwójny”.
- **AC-26**: Cały zbiór z JPK_KR_PD, przed ręczną pracą: 112 zgodnych, 11 różnic, 3 bez dokumentu, 1 nieprzypisany skan. Po ręcznym przypisaniu `dok_071.pdf` do `FS/3/11/2026`: 2 bez dokumentu i 1 nieczytelna.
- **AC-27**: Cały zbiór z JPK_KR: 114 zgodnych, 9 różnic, 3 bez dokumentu. Kontrahent i numer KSeF mają wynik „niesprawdzone”.
- **AC-28**: Przypadki T01–T18 mają status i rodzaj wyjątku z `cases.json`. Faktura T19 jest na liście dokumentów bez zapisu, z informacją, że test kompletności jest poza zakresem.

### Ocena i wynik
- **AC-29**: Decyzje: zatwierdzona, do wyjaśnienia, odrzucona z komentarzem. Dopóki nie ma decyzji, pozycja nie wchodzi do sum.
- **AC-30**: Dla decyzji jak w przykładowym arkuszu: zniekształcenia 230 568,15 zł, od progu 5 000 zł 230 565,15 zł, kwoty niewyjaśnione 411 900,00 zł.
- **AC-31**: Porównanie z istotnością wykonawczą i ogólną jest sygnałem; wniosek wpisuje biegły.
- **AC-32**: Eksport ma zakładki, kolumny i formuły jak `Arkusz_roboczy_przychody_propozycja.xlsx`, pliki źródłowe z SHA-256 oraz pełny opis próby.
- **AC-33**: Zamknięcie karty nie gubi pracy. Plik projektu przywraca ją na innym komputerze; zawiera dane i decyzje, ale nie pliki PDF, które trzeba wskazać ponownie (sprawdzane po SHA-256).
- **AC-34**: Podczas całego scenariusza aplikacja nie wysyła żadnego żądania poza własny adres. Pilnuje tego polityka CSP i test E2E.

## 4. Pytania do biegłego rewidenta
| Pytanie | Przyjęte do czasu odpowiedzi |
| --- | --- |
| Czy porównywać datę sprzedaży, a wystawienia tylko przy jej braku? | Tak |
| Czy wzór MUS i współczynnik 3,0 (95%, bez oczekiwanych błędów) są właściwe? | Tak, z możliwością wpisania własnych wartości |
| Czy arkusz ma wszystkie potrzebne kolumny? | Układ z propozycji |
| Czy różnica między kontami a sprawozdaniem ma wymagać uzasadnienia przed dalszą pracą? | Tak |
| Czy sprawozdanie w tysiącach złotych wymaga osobnego progu na zaokrąglenia? | Nie; różnica jest pokazana, a biegły ją wyjaśnia |
