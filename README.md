# Audytor

Narzędzie dla biegłych rewidentów: porównuje zapisy przychodów w księgach z fakturami i tworzy arkusz roboczy.
Pierwszy etap działa w całości w przeglądarce. Dane w `test-data/` są fikcyjne.

## Start

1. Utwórz repozytorium i wyślij do niego ten katalog:
   ```
   git init -b main && git add . && git commit -m "chore: project foundation"
   gh repo create rkazmier/audytor --public --source . --push
   ```
2. Dodaj sekrety (te same co w sv-competitions). `AGENT_GH_TOKEN` musi mieć dostęp do nowego repozytorium:
   ```
   gh secret set CLAUDE_CODE_OAUTH_TOKEN
   gh secret set AGENT_GH_TOKEN
   ```
   Aplikacja Claude na GitHubie też musi mieć dostęp do tego repozytorium.
3. Przeczytaj `docs/specs/001-revenue-test.md` i ADR. Popraw, co trzeba, i utwórz zadania:
   ```
   ./scripts/konfiguruj-github.sh rkazmier/audytor
   ```
4. Uruchom kolejkę: Actions → „Kolejka: następne zadanie” → Run workflow.

Od tego momentu każdy merge uruchamia następne zadanie.

## Repozytorium publiczne

Agentów uruchamiają tylko zgłoszenia i komentarze właściciela. Nie dodawaj tu prawdziwych ksiąg ani faktur.
Brak pliku LICENSE jest celowy: kod można czytać, ale nie udzielamy licencji na jego użycie.
Po zmianie na prywatne sprawdź limit minut Actions i ochronę gałęzi `main`.

## Aplikacja w sieci

https://rkazmier.github.io/audytor/ — aktualizuje się po każdym merge zmieniającym aplikację. Używaj tylko danych fikcyjnych.
Jednorazowo: Settings → Pages → Source: **GitHub Actions**.

## Dokumenty

`CLAUDE.md` zasady agentów · `docs/process.md` przebieg pracy · `docs/architecture.md` budowa · `docs/specs/` wymagania
