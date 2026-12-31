# SPEC-002: Narzędzia silnika, dziennik wykonań i ustalenia

- Status: szkic (merge = zatwierdzenie). Zmiany po przeglądzie Eksperta badania (#37): AC-41, AC-44, AC-71, AC-72.
- Decyzja: ADR-0005
- Zadania: „Silnik: rejestr narzędzi i dziennik wykonań”, „Silnik: wspólny format ustaleń”

## 1. Cel
Każdy krok badania ma znaną nazwę, wersję, wejście i wynik, a każde ustalenie prowadzi do źródła. Biegły może odtworzyć pracę, a kolejne obszary badania korzystają z tych samych zasad.

## 2. Zakres
**W zakresie:** rejestr narzędzi, dziennik wykonań, format ustaleń, podłączenie importu ksiąg i kontroli ksiąg.
**Poza zakresem:** agenci i usługi AI (ADR-0003), ekran dziennika, odporność dziennika na celową zmianę (wymaga serwera).

## 3. Kryteria akceptacji

### Rejestr narzędzi i dziennik wykonań
- **AC-35**: Narzędzie ma niepowtarzalną nazwę, wersję, opis po polsku oraz opis parametrów i wyniku jako dane (JSON Schema). Rejestr zwraca listę narzędzi; druga rejestracja tej samej nazwy to błąd.
- **AC-36**: W rejestrze są: import JPK_KR, import JPK_KR_PD, import Excela i kontrola ksiąg. Następne moduły silnika rejestrują się w swoich zadaniach.
- **AC-37**: Uruchomienie dopisuje wpis dziennika: kolejny numer, nazwa i wersja narzędzia, wersja silnika, SHA-256 plików wejściowych, parametry, SHA-256 wyniku, zakończenie (sukces, błąd, przerwanie) oraz kto i kiedy uruchomił. Osobę i czas przekazuje wywołujący; silnik ich nie odczytuje.
- **AC-38**: Ten sam plik i parametry dają ten sam SHA-256 wyniku. Sprawdzone przez dwukrotny import `JPK_KR_PD_2026.xml`. Kolejność kluczy w obiekcie nie zmienia skrótu.
- **AC-39**: Parametry niezgodne z opisem nie uruchamiają narzędzia; powstaje wpis z błędem i nazwą pola.
- **AC-40**: Wpisów nie można zmienić ani usunąć przez API silnika. Ponowne uruchomienie dodaje nowy wpis. Dziennik da się zapisać do JSON i odczytać bez zmian; trafia do pliku projektu (AC-33).

### Ustalenia
- **AC-41**: Ustalenie (`Finding`) ma: stały identyfikator, obszar (na razie `revenue`), rodzaj wyjątku, kod wyjaśnienia z parametrami, kwotę wpływu w groszach, kwotę niewyjaśnioną w groszach, dowody oraz autora propozycji: reguła, agent albo biegły, z nazwą i wersją.
- **AC-42**: Dowód wskazuje zapis księgi (plik, numer zapisu, konto), pole dokumentu (plik, pole, strona i położenie albo ścieżka XML) albo wpis dziennika wykonań. Ustalenia bez dowodu nie da się utworzyć.
- **AC-43**: Ustalenie nie ma pola „zatwierdzone”. Zatwierdza wyłącznie `Decision` osoby (AC-29), a do tego czasu kwota nie wchodzi do sum, bez względu na autora propozycji.
- **AC-71**: Ustalenie z sygnałem rozgraniczenia (AC-23) nie ma proponowanej kwoty wpływu (pole puste, nie zero). Różnica wynikająca z kursu waluty (AC-49) ma wyjątek „Kwota” z kodem wyjaśnienia `exchange-rate`, z kursem z faktury i kursem wynikającym z księgi w parametrach.
- **AC-72**: `Decision` zawiera: status (AC-29), kwotę zniekształcenia, rodzaj zniekształcenia (`factual`, `judgmental`, `projected`; AC-65), wyłączenie spod progu z uzasadnieniem (AC-69), przy pozycji bez dowodu rozstrzygnięcie zamknięcia (`alternative-procedure` z opisem i dowodem albo `full-misstatement`; AC-66), wykonawcę i czas oraz przegląd: przeglądający, czas i zakres (AC-67). Osobę i czas przekazuje wywołujący, jak w AC-37. Zmiana decyzji dodaje nową wersję; poprzednia zostaje w historii.
- **AC-44**: Dane z `cases.json` da się zapisać w tym formacie bez utraty rodzaju wyjątku i kwot. Powstaje 15 ustaleń (przypadki z wyjątkiem); T04, T12, T14 i T17 ich nie tworzą. Identyfikatory są takie same przy każdym uruchomieniu. Kwoty `effectGr` T02 i T03 to przykładowe decyzje biegłego, więc trafiają do `Decision`, a nie do ustalenia (AC-71).

## 4. Wskazówki
- Mały rejestr bez nowej zależności; wystarczy podzbiór JSON Schema używany przez nasze narzędzia.
- Czyste funkcje silnika pozostają bez zmian. Rejestr je opakowuje.
- Zadanie dopasowania i porównania (AC-22 do AC-28) zwraca wyjątki jako `Finding`.
