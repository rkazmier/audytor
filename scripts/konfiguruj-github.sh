#!/usr/bin/env bash
# Jednorazowo: etykiety, kamienie milowe, ochrona main i 18 zadań w kolejce.
# Wymaga gh (gh auth login) i uprawnień administratora repozytorium.
# Użycie z katalogu repo:  ./scripts/konfiguruj-github.sh rkazmier/audytor
set -euo pipefail
REPO="${1:?Podaj repozytorium, np. rkazmier/audytor}"
cd "$(dirname "$0")/.."

echo "==> Etykiety"
label() { gh label create "$1" -R "$REPO" --color "$2" --description "$3" --force >/dev/null; echo "   $1"; }
label idea              "a2eeef" "Pomysł do analizy — uruchamia Analityka"
label spec              "5319e7" "PR ze specyfikacją"
label backlog           "c5def5" "Zadanie w kolejce"
label ready-for-dev     "0e8a16" "Następne do realizacji — uruchamia Implementatora"
label in-progress       "fbca04" "W realizacji"
label implementation    "1d76db" "PR z kodem"
label changes-requested "d93f0b" "Recenzent chce poprawek — uruchamia Implementatora"
label question          "e99695" "Agent czeka na odpowiedź właściciela"
label blocked           "b60205" "Zablokowane"
label bug               "d73a4a" "Błąd"

echo "==> Kamienie milowe"
existing_ms=$(gh api "repos/${REPO}/milestones?state=all&per_page=100" -q '.[].title')
for m in "M1 Księgi i próba" "M2 Faktury i porównanie" "M3 Aplikacja dla biegłego"; do
  if grep -Fxq "$m" <<<"$existing_ms"; then echo "   $m (już jest)"; else
    gh api -X POST "repos/${REPO}/milestones" -f title="$m" >/dev/null; echo "   $m"; fi
done

echo "==> Zadania (kolejność ma znaczenie)"
existing=$(gh issue list -R "$REPO" --state all --limit 500 --json title -q '.[].title')
for f in scripts/zadania/[0-9][0-9].md; do
  title=$(sed -n 1p "$f"); ms=$(sed -n 2p "$f")
  if grep -Fxq "$title" <<<"$existing"; then echo "   pomijam: $title"; continue; fi
  tail -n +4 "$f" | gh issue create -R "$REPO" --title "$title" --label backlog --milestone "$ms" --body-file - >/dev/null
  echo "   $title"
  sleep 2   # różne czasy utworzenia = pewna kolejność w kolejce
done

echo "==> Ochrona gałęzi main"
gh api -X POST "repos/${REPO}/rulesets" --input - >/dev/null 2>&1 <<'JSON' || echo "   Nie ustawiono (reguła już istnieje albo plan GitHub jej nie obejmuje). Sprawdź Settings → Rules."
{ "name": "main-protection", "target": "branch", "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "rules": [
    { "type": "deletion" }, { "type": "non_fast_forward" },
    { "type": "pull_request", "parameters": { "required_approving_review_count": 0, "dismiss_stale_reviews_on_push": false,
      "require_code_owner_review": false, "require_last_push_approval": false, "required_review_thread_resolution": false } },
    { "type": "required_status_checks", "parameters": { "strict_required_status_checks_policy": false,
      "required_status_checks": [ { "context": "checks" } ] } } ] }
JSON
echo "Gotowe. Agenci ruszą dopiero po ręcznym starcie kolejki (README, krok 4)."
