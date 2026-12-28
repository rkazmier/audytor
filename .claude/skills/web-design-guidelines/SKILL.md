---
name: web-design-guidelines
description: Review UI code for Web Interface Guidelines compliance. Use when asked to "review my UI", "check accessibility", "audit design", "review UX", or "check my site against best practices".
metadata:
  author: vercel
  version: "1.1.0"
  argument-hint: <file-or-pattern>
---

# Web Interface Guidelines

Review files for compliance with Web Interface Guidelines.

## How It Works

1. Read the bundled guidelines at [references/command.md](references/command.md)
2. Read the specified files (or prompt user for files/pattern)
3. Check against all rules in the guidelines
4. Output findings in the terse `file:line` format

## Guidelines Source

The rules are bundled with this skill in the [references/command.md](references/command.md) file. Read that file before each review. Do not fetch rules from the network.

The snapshot is pinned to a specific upstream commit:

Source: https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md

SHA-256: `d246b026f4f29b5823a9cc857f9edf3d2507002e055e32040cadeaf3b38e0234`

The file contains all the rules and output format instructions.
Where it says `$ARGUMENTS`, use the files or pattern the user asked to review.

## Updating the Guidelines

To update the snapshot to a newer upstream version:

1. Get the latest commit SHA: `gh api repos/vercel-labs/web-interface-guidelines/commits/main --jq .sha`
2. Download it: `curl -fsSL https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/<SHA>/command.md -o references/command.md`
3. Review the changes, then update the Source URL and SHA-256 above (`shasum -a 256 references/command.md`)
4. Regenerate `skills/web-design-guidelines.zip` so it matches the updated folder

## Usage

When a user provides a file or pattern argument:
1. Read [references/command.md](references/command.md)
2. Read the specified files
3. Apply all rules from the guidelines
4. Output findings using the format specified in the guidelines

If no files specified, ask the user which files to review.

## Dopasowanie reguł do projektu

(Dopisek projektu. Plik `references/command.md` jest kopią źródła Vercel i nie jest edytowany; przy aktualizacji zachowaj tę sekcję.)

- Stos: Angular i Angular Material, bez Reacta. Tłumacz reguły: `onClick` → `(click)`, `htmlFor` → `for`, `spellCheck` → `spellcheck`, `value`+`onChange` → formularze reaktywne, `focus-visible:ring-*` → `:focus-visible` z tokenem `--focus-ring`, `truncate`/`break-words` → CSS. Reguły „Hydration Safety” nie dotyczą: nie ma renderowania na serwerze.
- Długie listy: wirtualne przewijanie z Angular CDK.
- Język UI: polski. Zamiast „Title Case” wielka litera tylko na początku. Cudzysłowy „…”, wielokropek `…`. Teksty wyłącznie w `apps/web/src/i18n/pl.ts`.
- Kwoty: `Intl` z `pl-PL`, dopiero przy wyświetlaniu (w silniku są grosze). Daty dokumentów to `RRRR-MM-DD` bez strefy; nie przepuszczaj ich przez `Date`.
- Stan w adresie URL: tylko krok i filtr. Nigdy nazwy firm, NIP, kwoty ani numery dokumentów.
- Motyw: tylko jasny. Reguły trybu ciemnego poza `theme-color` nie dotyczą.
- Telefon jest poza zakresem etapu 1; reguły dotyku i „safe area” są drobne, nie blokujące. Klawiatura, focus i powiększenie 200% są blokujące.
- Wygląd sprawdzaj też względem `DESIGN.md` (skill `awesome-design`).
- Zakres: `apps/web/src/` (`.html`, `.ts` komponentów, `.css`/`.scss`). Pomijaj testy; w `i18n/pl.ts` sprawdzaj tylko reguły tekstów.
- Wynik zapisuj jako `plik:linia`; w recenzji uwagi blokujące (dostępność, formularze, focus) publikuj inline.
