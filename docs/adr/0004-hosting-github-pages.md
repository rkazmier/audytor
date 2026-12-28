# ADR-0004: Etap 1 hostowany na GitHub Pages

- Status: decyzja właściciela 2026-12-28 (hosting na GitHubie); merge = zatwierdzenie szczegółów

**Decyzja.** Aplikacja jest publikowana na GitHub Pages po każdym merge do `main`, który zmienia aplikację lub silnik. Adres: https://rkazmier.github.io/audytor/

**Powód.** Etap 1 to pliki statyczne (ADR-0001). GitHub udostępnia tylko kod aplikacji; księgi i faktury przetwarza przeglądarka użytkownika.

**Zasady**
- Ścieżkę bazową podaje GitHub w trakcie budowania. Kod nie zakłada, że aplikacja działa w katalogu głównym domeny.
- Na stronę trafia wyłącznie wynik budowania. Workflow przerywa publikację, jeśli są w nim pliki XML, Excel, PDF, CSV lub ZIP.
- Pages nie pozwala ustawić własnych nagłówków HTTP, dlatego polityka CSP jest w `<meta>` (zadanie 18, AC-34). Do tego czasu używamy tylko danych fikcyjnych.

**Ograniczenia**
- **Wspólna domena.** Wszystkie strony `rkazmier.github.io` mają wspólną pamięć przeglądarki (IndexedDB), więc inna strona z tego konta mogłaby odczytać dane audytora. Przed użyciem prawdziwych danych potrzebna jest osobna domena lub subdomena.
- **Strona jest publiczna**, także gdy repozytorium będzie prywatne. Pages w prywatnym repozytorium wymaga płatnego planu.
- **Nie dla płatnej usługi.** Regulamin GitHub Pages nie pozwala prowadzić na nim komercyjnej usługi online. Nadaje się na demonstrację i pilotaż; przed sprzedażą abonamentu wybierzemy inny hosting. Kod aplikacji się nie zmieni.
  Źródło: https://docs.github.com/pages/getting-started-with-github-pages/github-pages-limits
