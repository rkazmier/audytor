#!/usr/bin/env bash
# Wołane przez workflow „Agent: Recenzent”. Zapisuje PNG na gałęzi technicznej i aktualizuje jeden komentarz w PR.
# Wymaga: REPO, PR, SHA, BRANCH, SOURCE (katalog z PNG), WORK (katalog roboczy), GH_TOKEN.
set -euo pipefail

short="${SHA:0:7}"
remote="${REMOTE:-https://x-access-token:${GH_TOKEN}@github.com/${REPO}.git}"
marker="<!-- pr-screenshots -->"

# Nazwy pochodzą z kodu PR: przepuszczamy tylko bezpieczne.
mapfile -t files < <(cd "$SOURCE" && find . -maxdepth 1 -type f -name '*.png' -printf '%f\n' | grep -E '^[a-z0-9-]+\.png$' | sort | head -60)
[ "${#files[@]}" -gt 0 ] || { echo "Brak zrzutów."; exit 0; }

published=false
for attempt in 1 2 3; do
  rm -rf "$WORK"; git init -q "$WORK"; git -C "$WORK" remote add origin "$remote"
  expected=""
  if git -C "$WORK" fetch -q --depth 1 origin "$BRANCH" 2>/dev/null; then
    expected=$(git -C "$WORK" rev-parse FETCH_HEAD)
    git -C "$WORK" checkout -q --detach FETCH_HEAD
  fi
  rm -rf "${WORK:?}/pr-$PR"; mkdir -p "$WORK/pr-$PR/$short"
  for f in "${files[@]}"; do cp "$SOURCE/$f" "$WORK/pr-$PR/$short/$f"; done
  # Jeden commit bez historii, żeby repozytorium nie rosło.
  git -C "$WORK" checkout -q --orphan publish
  git -C "$WORK" add -A
  git -C "$WORK" -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
    commit -q -m "chore: screenshots for pull requests"
  if git -C "$WORK" push -q --force-with-lease="refs/heads/$BRANCH:$expected" origin "publish:refs/heads/$BRANCH"; then published=true; break; fi
  sleep $((attempt * 3))
done
$published || { echo "::error::Nie udało się zapisać zrzutów."; exit 1; }

base="https://raw.githubusercontent.com/${REPO}/${BRANCH}/pr-${PR}/${short}"
{
  echo "$marker"
  echo "## Zrzuty ekranów (${short})"
  for f in "${files[@]}"; do
    name="${f%.png}"
    [[ "$name" == *-zoom200 ]] && continue
    printf '\n**%s**\n\n<img src="%s/%s" alt="%s" width="800">\n' "${name%-1280}" "$base" "$f" "$name"
  done
  printf '\n<details><summary>Powiększenie 200%%</summary>\n'
  for f in "${files[@]}"; do
    [[ "$f" == *-zoom200.png ]] || continue
    printf '\n**%s**\n\n<img src="%s/%s" alt="%s" width="480">\n' "${f%-zoom200.png}" "$base" "$f" "${f%.png}"
  done
  printf '\n</details>\n\nDane na zrzutach są fikcyjne. Komentarz odświeża się po każdej zmianie w PR.\n'
} > "$WORK.md"

existing=$(gh api --paginate "repos/$REPO/issues/$PR/comments?per_page=100" \
  | jq -rs --arg m "$marker" 'add | map(select(.user.login == "github-actions[bot]" and (.body | startswith($m)))) | .[0].id // empty')
if [ -n "$existing" ]; then
  gh api -X PATCH "repos/$REPO/issues/comments/$existing" -F body=@"$WORK.md" --silent
else
  gh api -X POST "repos/$REPO/issues/$PR/comments" -F body=@"$WORK.md" --silent
fi
