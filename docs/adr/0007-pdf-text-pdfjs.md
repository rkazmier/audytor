# ADR-0007: Tekst z PDF czyta pdf.js w wątku silnika

- Status: propozycja (#8); merge = zatwierdzenie

**Decyzja.** Moduł `pdf` czyta tekst biblioteką `pdfjs-dist` (Mozilla, Apache-2.0), wersja `legacy`. Moduł przetwarzający pdf.js działa w tym samym wątku co silnik (już w Web Workerze), ładowany dopiero przy pierwszym pliku PDF. Bez czcionek systemowych, bez pobierania czcionek, map znaków i WASM. Plik bez tekstu jest oznaczony jako skan; OCR jest poza zakresem (SPEC-001).

**Powód.** PDF-y faktur mają osadzone czcionki z podzbiorami znaków, mapy `ToUnicode`, strumienie obiektów i szyfrowanie. Własny parser tego nie udźwignie w rozsądnym rozmiarze. pdf.js jest dojrzały, działa w przeglądarce i w Node bez DOM, nie wysyła żądań, gdy nie podamy mu adresów. Wersja `legacy`, bo zwykła wymaga `Promise.try`, którego nie ma w Node 22.

**Skutki.** Paczka interfejsu ma dwa leniwie ładowane fragmenty workera (ok. 460 kB po kompresji); pierwsze ładowanie strony się nie zmienia. Wynik zależy od wersji pdf.js, więc jej zmiana wymaga sprawdzenia testów AC-19 i, jeśli wynik się zmieni, podbicia `PDF_TEXT_VERSION` (ADR-0002). npm instaluje opcjonalny `@napi-rs/canvas` (MIT) używany tylko do rysowania w Node; silnik go nie wywołuje.
