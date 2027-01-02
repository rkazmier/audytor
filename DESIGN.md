---
name: Audytor
colors:
  bg: "#F6F7F9"
  surface: "#FFFFFF"
  surface-muted: "#EDF0F4"
  border: "#C9D1DA"
  border-strong: "#6B7785"
  text: "#1B2430"
  text-muted: "#4F5B69"
  primary: "#1F4E79"
  on-primary: "#FFFFFF"
  input-bg: "#FFF9DB"
  match: "#1E6B3A"
  match-bg: "#E3F2E7"
  difference: "#8A4B00"
  difference-bg: "#FDEEDB"
  missing: "#A3231F"
  missing-bg: "#FBE6E5"
  info: "#1F4E79"
  info-bg: "#E6EEF6"
typography:
  font-family: 'system-ui, "Segoe UI", Roboto, Arial, sans-serif'
  body: { size: 14px, line: 20px }
  table: { size: 13px, line: 18px }
  small: { size: 12px, line: 16px }
  title: { size: 20px, line: 28px, weight: 600 }
  section: { size: 16px, line: 24px, weight: 600 }
spacing: { 1: 4px, 2: 8px, 3: 12px, 4: 16px, 6: 24px, 8: 32px }
radius: { sm: 4px, md: 6px }
focus-ring: "2px solid #1F4E79, odstęp 2px"
---

# DESIGN.md — Audytor

Narzędzie do długiej pracy z tabelami i dokumentami. Spokojne, gęste, czytelne. Wygląd startowy, do zmiany decyzją właściciela.
Wartości powyżej mają lustro w `apps/web/src/styles/tokens.css`: kolory jako `--color-<nazwa>`, odstępy jako `--space-<n>`.

## Layout

- Szerokość od 1280 px. Telefon poza zakresem etapu 1. Przy powiększeniu 200% wszystko pozostaje dostępne.
- Kroki pracy po lewej: zlecenie, księgi, przychody i próba, faktury, porównanie, podsumowanie.
- Porównanie: lista pozycji, dane z ksiąg i strona PDF obok siebie. Tabela przewija się w swoim obszarze, z nieruchomym nagłówkiem.

## Components

Podstawą jest Angular Material w gęstości „compact”, z motywem opartym na tokenach.

- **Przycisk główny**: jeden na widok. Decyzje przy pozycji są przyciskami drugorzędnymi.
- **Tabela**: liczby do prawej, cyfry tabelaryczne, format `1 234,56`; długie zbiory z wirtualnym przewijaniem.
- **Status**: ikona, tekst i kolor. Zgodna `match`, różnica `difference`, brak dokumentu i nieczytelna `missing`, niesprawdzone `info`.
- **Propozycja i decyzja**: propozycja systemu jest etykietą, decyzja biegłego osobną kontrolką. Nigdy nie wyglądają tak samo.
- **Pole do uzupełnienia**: tło `input-bg`, jak żółte pola w arkuszu Excel. Wartość wpisana ręcznie ma oznaczenie.
- **Różnica**: obok siebie wartość z ksiąg, z dokumentu i różnica ze znakiem.
- **Import**: postęp, możliwość przerwania, wynik z listą problemów.
  Postęp: pasek `<progress>` w kolorze `primary` i pod nim procent oraz MB cyframi tabelarycznymi; „Przerwij” jest przyciskiem drugorzędnym.
  Wybór pliku: ukryte `<input type="file">` uruchamiane przyciskiem (główny, gdy nic nie wczytano; drugorzędny „Wybierz inny plik” przy wyniku).
- **Kroki pracy**: lista numerowana po lewej. Krok dostępny to przycisk, bieżący ma `aria-current="step"`, pasek `primary` z lewej i tło `surface-muted`. Krok niedostępny to tekst `text-muted`, a krok z kolejnej wersji ma dopisek „(w kolejnej wersji)”. Kroki pozostają w pamięci po przełączeniu.
- **Wynik kontroli**: dane pliku (nazwa, SHA-256, okres, liczby) jako lista opisowa, pod nią status całości i tabela „Kontrola | Wynik | Problemy”. Wynik to status z ikoną (✓ zaliczone `match`, ✕ błąd `missing`, ? niesprawdzone `info`). Każda niezgodność jest osobnym punktem: wartość kontrolna, wartość z pliku i różnica.
- **Kreator mapowania kolumn** (import z Excela): pola „Arkusz”, „Wiersz nagłówków”, „Nazwa profilu” w jednym rzędzie; „Podgląd arkusza” (kilka wierszy wokół nagłówków, litery kolumn, wiersz nagłówków na tle `info-bg` z dopiskiem „(nagłówki)”, długa komórka ucięta wielokropkiem z pełną treścią w `title`); tabela „Pole | Kolumna | Separator części | Nr części | Źródło”. Kolumna wskazana przez system ma etykietę „Propozycja systemu”, zmieniona przez biegłego „Wskazane”. Pola bez kolumny są wyłączone (`surface-muted`). „Zapisz profil” i „Wczytaj profil” to przyciski drugorzędne; „Wczytaj księgi według mapowania” jest przyciskiem głównym. Brak wymaganej kolumny: status `missing` nad przyciskiem i focus na pierwszym brakującym polu. Po imporcie tabela „Pominięte wiersze arkusza (n)”: wiersz, powód, treść.
- **Decyzja z uzasadnieniem**: gdy wynik nie jest „zaliczone”, pod tabelą pole „Uzasadnienie” (`input-bg`) i przycisk główny „Zatwierdź decyzję”. Po zatwierdzeniu: status `match` z osobą i czasem oraz cytat uzasadnienia z lewym paskiem `border-strong`.
- **Wybór kont i zgodność ze sprawozdaniem** (krok „Przychody i próba”): tabela „Konto | Obroty Winien | Obroty Ma”, pole wyboru i numer konta w jednej etykiecie w pierwszej kolumnie; na starcie nic nie jest zaznaczone. Pod nią jedno zdanie o zbiorze (pozycje, zapisy, suma). Pole „Kwota przychodów ze sprawozdania” (`input-bg`), pod nim status wyniku jak w „Wynik kontroli” i tabela „Konto | Pozycje | Suma” z wierszami „Razem wybrane konta”, „Sprawozdanie” i „Różnica (sprawozdanie minus konta)”; wiersze sum pogrubione. Przy wyniku innym niż „zaliczone” — „Decyzja z uzasadnieniem”.
- **Progi istotności**: trzy pola kwot w jednym rzędzie (zawijają się przy powiększeniu) i przycisk drugorzędny „Zapisz progi”; błąd pod każdym polem, focus na pierwszym błędnym. Po zapisie status `match` z wartościami.
- **Dobór próby** (krok „Przychody i próba”, pod progami): lista „Metoda doboru” i pola parametrów tej metody w jednym rzędzie (zawijają się; pola długie na całą szerokość). Metoda własna ma „Nazwa metody”, „Uzasadnienie metody” i wybór „Według reguły” / „Wklejona lista”. „Dodaj metodę do próby” jest przyciskiem drugorzędnym; parametry sprawdza silnik, błąd pod polem i focus na nim. Pod formularzem lista numerowana „Metody w próbie (n)”: nazwa, parametry, „Usuń” (drugorzędny, focus wraca na wybór metody), cytat uzasadnienia z paskiem `border-strong`, liczba pozycji i wersja algorytmu w `text-muted`, pozycje poza metodą; metoda bez projekcji ma status `info` „Nie przenosić na cały zbiór.”. Dalej „Podgląd próby”: zdanie z liczbą, sumą i liczbą pozycji zbioru, ten sam status dla całej próby i tabela „Lp. | Nr zapisu | Konto | Data księgowania | Nr dowodu | Kwota | Powody wyboru” przewijana w swoim obszarze (do 60% wysokości okna, nieruchomy nagłówek). Powody to numery i nazwy metod, przy MUS liczba trafień powyżej 1.
- **Historia kontroli**: po zmianie okresu zlecenia nad statusem całości komunikat `info` (kontrola wykonana ponownie, poprzednia decyzja nieważna). Pod wynikiem lista numerowana „Historia kontroli (n)”: plik, okres zlecenia i wynik, pod spodem decyzja (osoba, czas, cytat z paskiem `border-strong`) albo „Bez decyzji biegłego.” w `text-muted`. Niezgodność okresu to punkt z każdym zdaniem w osobnym wierszu.

## Stany

Każdy ekran ma stany: pusty z podpowiedzią, wczytywanie, błąd z radą, przerwane, gotowe.

## Klawiatura

Następna i poprzednia pozycja, zatwierdzenie i „do wyjaśnienia” bez myszy. Skróty są widoczne na ekranie i nie działają podczas pisania w polu.

## Teksty

- Po polsku, krótko, w trybie: co się stało, w którym pliku, co zrobić. Wielka litera tylko na początku.
- Nazwy pojęć według `docs/glossary.md`. System „proponuje”, a biegły „zatwierdza”.
- Cudzysłowy „…”, twarda spacja w kwotach i przed jednostką.

## Kontrast

| Para | Kontrast | Minimum |
| --- | --- | --- |
| `text` na `bg` | 14.6:1 | 4.5:1 |
| `text` na `surface` | 15.7:1 | 4.5:1 |
| `text` na `surface-muted` | 13.7:1 | 4.5:1 |
| `text-muted` na `surface` | 6.9:1 | 4.5:1 |
| `text-muted` na `bg` | 6.5:1 | 4.5:1 |
| `text-muted` na `surface-muted` | 6.1:1 | 4.5:1 |
| `on-primary` na `primary` | 8.7:1 | 4.5:1 |
| `primary` na `surface` | 8.7:1 | 4.5:1 |
| `text` na `input-bg` | 14.8:1 | 4.5:1 |
| `match` na `match-bg` | 5.6:1 | 4.5:1 |
| `difference` na `difference-bg` | 6.0:1 | 4.5:1 |
| `missing` na `missing-bg` | 6.2:1 | 4.5:1 |
| `info` na `info-bg` | 7.4:1 | 4.5:1 |
| `border-strong` na `surface` | 4.6:1 | 3:1 |
| `border-strong` na `input-bg` | 4.3:1 | 3:1 |

## Do's and Don'ts

- Rób: pokazuj źródło każdej wartości; zostaw widoczną każdą różnicę, także małą.
- Nie rób: samego koloru jako informacji, animacji ozdobnych, ukrywania pominiętych wierszy, automatycznego zatwierdzania.
