# Proces

Taki sam jak w sv-competitions, ale z jednym środowiskiem: merge zmieniający aplikację publikuje ją na GitHub Pages (ADR-0004).

```
18 zadań w kolejce (backlog)
  └─► Kolejka: najstarsze zadanie → ready-for-dev
        └─► Implementator: kod + testy (PR)
              └─► CI + Recenzent ──(changes-requested)──► poprawki
                    └─► Ty: merge ──► następne zadanie
Nowa funkcja: issue z etykietą idea → Analityk → PR ze specyfikacją i nowe zadania
```

**Zrzuty ekranów:** PR zmieniający interfejs dostaje komentarz z podglądem ekranów. Pliki leżą na technicznej gałęzi `pr-screenshots`; nie scalaj jej i możesz ją skasować w każdej chwili.

**Gotowe do pracy:** specyfikacja w `main`, AC z liczbami, brak otwartych pytań.
**Gotowe do merge:** CI zielone, każde AC ma test, oczekiwane wyniki bez zmian, Recenzent ✅.

Odpowiadaj agentom komentarzem od `@claude`, np. `@claude 1-B, 2-A`.
Gdy kolejka stoi: sprawdź `question` i `in-progress`, potem Actions → „Kolejka: następne zadanie” → Run workflow.
