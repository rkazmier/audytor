/** Teksty interfejsu. Zasady pisania: DESIGN.md, sekcja „Teksty”. */
import type { ControlFinding, JpkImportError, LedgerCheckId, NotCheckedReason } from '@audytor/engine';

const NBSP = ' ';

/** Grupowanie także liczb czterocyfrowych (`1 234,56`, DESIGN.md „Tabela”); separator to twarda spacja. */
const decimal = (digits: number) =>
  new Intl.NumberFormat('pl-PL', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    useGrouping: 'always' as unknown as boolean,
  });
const zloty = decimal(2);
const oneDigit = decimal(1);

/** Kwota w groszach jako `1 234,56 zł`; grosze zamieniamy na złote dopiero przy wyświetlaniu. */
export function formatGr(gr: number): string {
  return `${zloty.format(gr / 100).replace(/\s/g, NBSP)}${NBSP}zł`;
}

const amounts = (f: ControlFinding, left: string, right: string): string =>
  `${left}: ${formatGr(f.expected ?? 0)}, ${right}: ${formatGr(f.actual ?? 0)}, różnica ${formatGr(f.differenceGr ?? 0)}.`;

export const pl = {
  app: {
    name: 'Audytor',
    skipToContent: 'Przejdź do treści',
    tagline: 'Test przychodów: księgi, próba, faktury i arkusz roboczy.',
    steps: 'Kroki pracy',
    stepNames: ['Zlecenie', 'Księgi', 'Przychody i próba', 'Faktury', 'Porównanie', 'Podsumowanie'],
    later: 'w kolejnej wersji',
  },
  engine: {
    loading: 'Uruchamianie silnika…',
    ready: (version: string) => `Silnik gotowy, wersja ${version}.`,
    error: 'Nie udało się uruchomić silnika. Odśwież stronę. Jeśli błąd wróci, zgłoś go.',
  },
  order: {
    title: 'Nowe zlecenie',
    hint: 'Nie ma jeszcze zlecenia. Wpisz dane jednostki i okres badania.',
    entityName: 'Nazwa jednostki',
    periodStart: 'Okres od',
    periodEnd: 'Okres do',
    ksbVersion: 'Wersja KSB',
    auditor: 'Biegły rewident wykonujący test',
    auditorHint: 'Aplikacja nie ma kont użytkowników. Osobę wpisujesz ręcznie.',
    required: 'Uzupełnij to pole.',
    periodOrder: 'Koniec okresu nie może być przed jego początkiem.',
    next: 'Dalej: księgi',
  },
  ledger: {
    title: 'Księgi',
    hint: 'Wybierz plik JPK_KR albo JPK_KR_PD (XML). Plik zostaje na tym komputerze. Import z Excela pojawi się w kolejnej wersji.',
    choose: 'Wybierz plik ksiąg',
    chooseOther: 'Wybierz inny plik',
    reading: (name: string) => `Wczytywanie pliku „${name}”…`,
    progress: (read: number, total: number) => {
      const mb = (bytes: number) => oneDigit.format(bytes / 1_048_576).replace(/\s/g, NBSP);
      return `${total ? Math.floor((read / total) * 100) : 0}${NBSP}% (${mb(read)} z ${mb(total)}${NBSP}MB)`;
    },
    abort: 'Przerwij',
    aborted: 'Wczytywanie przerwane. Nic nie zapisano. Wybierz plik ponownie, gdy zechcesz.',
    error: (name: string, e: JpkImportError): string => {
      const file = `Plik „${name}”`;
      switch (e.code) {
        case 'wrong-format':
          return `${file} to nie jest JPK_KR ani JPK_KR_PD. Wybierz plik XML z księgami.`;
        case 'unsupported-version':
          return `${file} ma nieobsługiwaną wersję: ${e.found}. Obsługujemy JPK_KR (1) 1-0 i JPK_KR_PD (1) 1-1. Poproś jednostkę o właściwy plik.`;
        case 'malformed-xml':
          return `${file} jest uszkodzony: błąd XML w wierszu ${e.line}, kolumna ${e.column}. Poproś jednostkę o ponowne przesłanie.`;
        case 'invalid-value':
          return `${file}: nieczytelna wartość ${e.element} w wierszu ${e.line}${e.value === null ? ' (brak wartości)' : `: „${e.value}”`}. Nie zgadujemy wartości. Poproś jednostkę o poprawiony plik.`;
        case 'aborted':
          return `${file}: wczytywanie przerwane.`;
      }
    },
    workerError: 'Silnik przestał działać podczas wczytywania. Odśwież stronę i wybierz plik ponownie.',
    file: 'Plik',
    sha256: 'SHA-256',
    period: 'Okres w pliku',
    content: 'Zawartość',
    counts: (entries: number, lines: number) => `${entries} zapisów, ${lines} wierszy`,
  },
  control: {
    title: 'Wynik kontroli ksiąg',
    check: 'Kontrola',
    result: 'Wynik',
    details: 'Problemy',
    results: { passed: 'Zaliczone', failed: 'Błąd', 'not-checked': 'Niesprawdzone' },
    overall: {
      passed: 'Wszystkie kontrole zaliczone.',
      failed: 'Kontrola wykazała błędy. Dalsza praca wymaga Twojej decyzji z uzasadnieniem.',
      'not-checked': 'Części kontroli nie da się wykonać w tym formacie. Dalsza praca wymaga Twojej decyzji z uzasadnieniem.',
    },
    checks: {
      'line-count': 'Liczba wierszy kont',
      'journal-count': 'Liczba zapisów dziennika',
      'debit-sum': 'Suma Winien',
      'credit-sum': 'Suma Ma',
      'amount-sum': 'Suma kwot operacji',
      'ledger-balance': 'Winien = Ma w całości',
      'entry-balance': 'Winien = Ma w każdym zapisie',
      'account-turnover': 'Zgodność z obrotami kont',
      'duplicate-numbers': 'Powtórzone numery zapisów',
      'number-gaps': 'Luki w numeracji zapisów',
      'booking-period': 'Daty księgowania w okresie',
    } satisfies Record<LedgerCheckId, string>,
    notChecked: {
      'not-in-format': 'Plik nie podaje wartości kontrolnej.',
      'missing-entry-amounts': 'Plik nie podaje kwot operacji wszystkich zapisów.',
      'no-account-balances': 'Plik nie ma obrotów kont (ZOiS).',
      'unknown-numbering': 'Numery zapisów nie mają postaci „liczba/seria”.',
    } satisfies Record<NotCheckedReason, string>,
    finding: (f: ControlFinding): string => {
      switch (f.code) {
        case 'count-mismatch':
          return `Suma kontrolna: ${f.expected}, w pliku: ${f.actual}.`;
        case 'sum-mismatch':
          return amounts(f, 'Suma kontrolna', 'w pliku');
        case 'unbalanced':
          return amounts(f, f.journalNo === null ? 'Księgi: Winien' : `Zapis ${f.journalNo}: Winien`, 'Ma');
        case 'unassigned-line':
          return `Wiersz konta ${f.account} wskazuje zapis ${f.journalNo}, którego nie ma w dzienniku.`;
        case 'entry-without-lines':
          return `Zapis ${f.journalNo} nie ma wierszy na kontach.`;
        case 'turnover-debit':
          return amounts(f, `Konto ${f.account}: obroty Winien w ZOiS`, 'z zapisów');
        case 'turnover-credit':
          return amounts(f, `Konto ${f.account}: obroty Ma w ZOiS`, 'z zapisów');
        case 'account-not-in-balances':
          return `Konto ${f.account} ma zapisy, ale nie ma go w ZOiS.`;
        case 'duplicate-number':
          return `Numer ${f.journalNo} występuje ${f.actual} razy.`;
        case 'number-gap':
          return f.expected === f.actual
            ? `Brakuje zapisu ${f.journalNo}.`
            : `Brakuje ${Number(f.actual) - Number(f.expected) + 1} kolejnych zapisów, od ${f.journalNo}.`;
        case 'booking-outside-period':
          return `Zapis ${f.journalNo} ma datę księgowania poza okresem pliku.`;
      }
    },
    decisionTitle: 'Decyzja biegłego',
    justification: 'Uzasadnienie dalszej pracy',
    justificationHint: 'Np. jakie wyjaśnienie dała jednostka i dlaczego księgi mogą być podstawą próby.',
    justificationRequired: 'Wpisz uzasadnienie. Bez niego nie można przejść dalej.',
    save: 'Zatwierdź decyzję',
    saved: (by: string, at: string) => `Decyzja zatwierdzona: ${by}, ${at}.`,
    nextLater: 'Krok „Przychody i próba” pojawi się w kolejnej wersji.',
  },
} as const;
