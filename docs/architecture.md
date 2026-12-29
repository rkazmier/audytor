# Architektura (etap 1)

```
Księgi ──► import ──► kontrola ksiąg ──► zbiór przychodów ──► dobór próby ──┐
                                                                            ├─► porównanie ─► decyzja biegłego ─► zniekształcenia ─► Excel
Faktury PDF ──► tekst z położeniem ──► pola faktury ────────────────────────┘
```

## Moduły `packages/engine/src`

| Moduł | Zadanie |
| --- | --- |
| `core` | Kwoty w groszach, daty, normalizacja numerów i NIP, typy |
| `import-jpk` | Strumieniowy odczyt JPK_KR i JPK_KR_PD |
| `import-excel` | Mapowanie kolumn i czyszczenie |
| `control` | Kontrola kompletności ksiąg |
| `sampling` | Zbiór przychodów i metody doboru |
| `pdf` | Tekst z położeniem, pola faktury |
| `import-ksef` | Faktury XML FA(3) (SPEC-003) |
| `tools` | Rejestr narzędzi i dziennik wykonań (SPEC-002) |
| `findings` | Wspólny format ustaleń z dowodami (SPEC-002) |
| `matching` | Dopasowanie zapisu do dokumentu, propozycja statusu |
| `misstatements` | Zniekształcenia i progi |
| `workpaper` | Eksport Excel |
| `project` | Format pliku projektu i jego wersje |

Moduły zależą tylko od `core`; łączy je warstwa `pipeline`. Interfejs rozmawia z silnikiem przez komunikaty Web Workera.

## Model danych

| Obiekt | Najważniejsze pola |
| --- | --- |
| `Engagement` | jednostka, okres, wersja KSB, konta przychodów, progi |
| `SourceFile` | nazwa, SHA-256, rodzaj, wynik kontroli |
| `JournalEntry` | nr zapisu, nr dowodu, rodzaj, daty operacji / dowodu / księgowania, kontrahent, NIP, numer podatkowy (także zagraniczny), numer KSeF, opis |
| `EntryLine` | konto, Winien, Ma, waluta, kwota w walucie |
| `AccountBalance` | konto, bilans otwarcia, obroty, salda |
| `Sample` | metoda, parametry, wersja algorytmu, wybrane pozycje |
| `Document` | plik, czytelność, pola faktury |
| `DocumentField` | wartość, surowy tekst, strona, położenie, reguła odczytu |
| `Comparison` | zapis, dokument, wyniki kontroli, rodzaj wyjątku, propozycja statusu |
| `RunRecord` | numer, narzędzie i wersja, SHA-256 plików i wyniku, parametry, zakończenie, kto, kiedy |
| `Finding` | obszar, rodzaj wyjątku, kwoty, dowody, autor propozycji |
| `Decision` | zatwierdzona / do wyjaśnienia / odrzucona, kto, kiedy, komentarz |

Czas i osobę do `Decision` przekazuje interfejs; silnik ich nie odczytuje.

## Etap 2 (poza zakresem)

Konta, praca zespołowa, abonament, odporny dziennik zmian i opcjonalny odczyt AI. Silnik pozostaje bez zmian.
