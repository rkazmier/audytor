/** Teksty interfejsu. Zasady pisania: DESIGN.md, sekcja „Teksty”. */
import type {
  ControlFinding,
  DatePeriod,
  ExcelField,
  ExcelImportError,
  JpkImportError,
  LedgerCheckId,
  NotCheckedReason,
  SkipReason,
  Thresholds,
} from '@audytor/engine';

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

/** Forma „pozycja / pozycje / pozycji” dla liczby (1, 2–4 poza 12–14, reszta). */
const items = (n: number): string =>
  n === 1 ? 'pozycja' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'pozycje' : 'pozycji';

const range = (p: DatePeriod): string => `${p.start} – ${p.end}`;

/** Pola zapisu w mapowaniu kolumn Excela. */
const fields = {
  journalNo: 'Nr zapisu',
  documentNo: 'Nr dowodu',
  documentKind: 'Rodzaj dowodu',
  operationDate: 'Data operacji',
  documentDate: 'Data dowodu',
  bookingDate: 'Data księgowania',
  account: 'Konto',
  debit: 'Kwota Winien',
  credit: 'Kwota Ma',
  currency: 'Waluta',
  foreignAmount: 'Kwota w walucie',
  counterparty: 'Kontrahent',
  counterpartyTaxId: 'NIP kontrahenta',
  ksefNumber: 'Numer KSeF',
  description: 'Opis',
} satisfies Record<ExcelField, string>;

const thresholdNames = {
  overallMateriality: 'Istotność ogólna',
  performanceMateriality: 'Istotność wykonawcza',
  clearlyTrivialThreshold: 'Próg błędów jawnie nieistotnych',
} satisfies Record<keyof Thresholds, string>;

export const pl = {
  money: formatGr,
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
    hint: 'Wybierz plik JPK_KR, JPK_KR_PD (XML) albo księgi z Excela (XLSX). Plik zostaje na tym komputerze.',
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
          return `${file} to nie jest JPK_KR ani JPK_KR_PD. Wybierz plik XML z księgami albo skoroszyt XLSX.`;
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
    engagementPeriod: 'Okres zlecenia',
    noFilePeriod: 'Arkusz nie podaje okresu. Daty księgowania porównujemy z okresem zlecenia.',
    content: 'Zawartość',
    counts: (entries: number, lines: number) => `${entries} zapisów, ${lines} wierszy`,
    excelError: (name: string, e: ExcelImportError): string => {
      const file = `Plik „${name}”`;
      switch (e.code) {
        case 'wrong-format':
          return `${file} to nie jest skoroszyt XLSX. Zapisz księgi w Excelu jako XLSX albo wybierz plik JPK.`;
        case 'malformed-file':
          return `${file} jest uszkodzony i nie da się go otworzyć. Poproś jednostkę o ponowne przesłanie.`;
        case 'missing-sheet':
          return `${file} nie ma arkusza „${e.sheet}”. Wybierz arkusz w mapowaniu.`;
        case 'missing-field':
          return `Wskaż kolumnę pola „${fields[e.field]}”.`;
        case 'header-mismatch':
          return `Kolumna ${e.column} (${fields[e.field]}) ma nagłówek „${e.found}”, a profil oczekuje „${e.expected}”. Sprawdź wiersz nagłówków i kolumny.`;
        case 'invalid-value':
          return `Wiersz ${e.row}${e.column ? `, kolumna ${e.column}` : ''}: nieczytelna wartość pola „${fields[e.field]}”${e.value === null ? ' (brak wartości)' : `: „${e.value}”`}. Nie zgadujemy wartości. Popraw mapowanie albo poproś jednostkę o poprawiony plik.`;
        case 'inconsistent-entry':
          return `Wiersz ${e.row}: zapis ${e.journalNo} ma w różnych wierszach inne dane (${e.field}). Sprawdź mapowanie kolumn.`;
      }
    },
    skippedTitle: (count: number) => `Pominięte wiersze arkusza (${count})`,
    skippedRow: 'Wiersz',
    skippedReason: 'Powód',
    skippedText: 'Treść',
    skipReasons: { title: 'Tytuł nad nagłówkami', header: 'Nagłówki', empty: 'Pusty wiersz', total: 'Suma' } satisfies Record<SkipReason, string>,
  },
  mapping: {
    title: 'Mapowanie kolumn',
    hint: (name: string) =>
      `System zaproponował kolumny „${name}” na podstawie nagłówków. Sprawdź je, uzupełnij brakujące i potwierdź.`,
    sheet: 'Arkusz',
    headerRow: 'Wiersz nagłówków',
    profileName: 'Nazwa profilu',
    preview: 'Podgląd arkusza',
    row: 'Wiersz',
    headerMark: '(nagłówki)',
    columns: 'Kolumny ksiąg',
    field: 'Pole',
    column: 'Kolumna',
    none: '— brak —',
    separator: 'Separator części',
    part: 'Nr części',
    partHint: 'Np. konto „700-1” z „700-1 | Sprzedaż usług”: separator „|”, część 1. Puste pole: cała komórka.',
    origin: 'Źródło',
    proposed: 'Propozycja systemu',
    chosen: 'Wskazane',
    required: '(wymagane)',
    fields,
    missing: (labels: readonly string[]) => `Wskaż kolumny: ${labels.join(', ')}. Bez nich nie można wczytać ksiąg.`,
    side: 'Kwota Winien lub Kwota Ma',
    saveProfile: 'Zapisz profil',
    loadProfile: 'Wczytaj profil',
    profileLoaded: (name: string) => `Wczytano profil „${name}”. Sprawdź kolumny i potwierdź.`,
    profileError: (detail: string) => `Nie można użyć profilu: ${detail} Wybierz plik profilu zapisany w Audytorze.`,
    profileSheet: (sheet: string) => `Profil dotyczy arkusza „${sheet}”, którego nie ma w tym pliku.`,
    confirm: 'Wczytaj księgi według mapowania',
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
      'file-period': 'Okres pliku zgodny z okresem zlecenia',
    } satisfies Record<LedgerCheckId, string>,
    notChecked: {
      'not-in-format': 'Plik nie podaje wartości kontrolnej.',
      'missing-entry-amounts': 'Plik nie podaje kwot operacji wszystkich zapisów.',
      'no-account-balances': 'Plik nie ma obrotów kont (ZOiS).',
      'unknown-numbering': 'Numery zapisów nie mają postaci „liczba/seria”.',
      'no-file-period': 'Format nie podaje okresu.',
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
          return `Zapis ${f.journalNo} ma datę księgowania poza okresem.`;
        case 'period-mismatch': {
          if (!f.period) return 'Okres w pliku różni się od okresu zlecenia.';
          const { engagement, file, differing } = f.period;
          const dates =
            differing.length === 2 ? 'Różnią się obie daty' : `Różni się data ${differing[0] === 'start' ? 'początku' : 'końca'}`;
          // Każde zdanie w osobnym wierszu (`.findings` ma `white-space: pre-line`): daty nie łamią się na łączniku.
          return `Okres zlecenia: ${range(engagement)}.\nOkres w pliku: ${range(file)}.\n${dates}.`;
        }
      }
    },
    decisionTitle: 'Decyzja biegłego',
    justification: 'Uzasadnienie dalszej pracy',
    justificationHint: 'Np. jakie wyjaśnienie dała jednostka i dlaczego księgi mogą być podstawą próby.',
    justificationRequired: 'Wpisz uzasadnienie. Bez niego nie można przejść dalej.',
    save: 'Zatwierdź decyzję',
    saved: (by: string, at: string) => `Decyzja zatwierdzona: ${by}, ${at}.`,
    next: 'Dalej: przychody i próba',
    rechecked:
      'Okres zlecenia się zmienił, więc kontrola została wykonana ponownie. Poprzedni wynik i decyzja są nieważne i zostały w historii.',
    historyTitle: (n: number) => `Historia kontroli (${n})`,
    historyEntry: (file: string, period: DatePeriod, result: string) =>
      `${file}, okres zlecenia ${range(period)}: ${result}. Unieważniony zmianą okresu zlecenia.`,
    historyNoDecision: 'Bez decyzji biegłego.',
  },
  revenue: {
    title: 'Przychody i próba',
    accountsTitle: 'Konta przychodów',
    accountsHint: {
      zois: 'Konta z zestawienia obrotów i sald (ZOiS) w pliku ksiąg. Zaznacz konta przychodów; system ich nie wybiera.',
      entries: 'Plik nie ma zestawienia obrotów i sald, więc obroty policzono z zapisów. Zaznacz konta przychodów; system ich nie wybiera.',
    },
    account: 'Konto',
    debit: 'Obroty Winien',
    credit: 'Obroty Ma',
    noAccounts: 'Nie wybrano kont. Zaznacz co najmniej jedno konto przychodów.',
    population: (count: number, entries: number, sum: number) =>
      `Zbiór: ${count} ${items(count)} w ${entries} ${entries === 1 ? 'zapisie' : 'zapisach'}, razem ${formatGr(sum)}.`,
    calculating: 'Liczenie zbioru dla wybranych kont…',
    workerError: 'Silnik nie policzył zbioru. Wczytaj księgi ponownie w kroku „Księgi”.',
    statementTitle: 'Zgodność zbioru ze sprawozdaniem',
    statementAmount: 'Kwota przychodów ze sprawozdania',
    statementHint: 'W złotych, np. 7 236 646,34. Bez kwoty wynik to „niesprawdzone”.',
    amountInvalid: 'Nieczytelna kwota. Wpisz ją w złotych, np. 7 236 646,34.',
    itemCount: 'Pozycje',
    sum: 'Suma (Ma minus Winien)',
    accountsSum: 'Razem wybrane konta',
    statement: 'Sprawozdanie',
    difference: 'Różnica (sprawozdanie minus konta)',
    notEntered: 'nie wpisano',
    result: {
      passed: 'Zaliczone: wybrane konta składają się na kwotę ze sprawozdania.',
      failed: 'Niezaliczone: wybrane konta nie składają się na kwotę ze sprawozdania. Dalsza praca wymaga Twojej decyzji z uzasadnieniem.',
      'not-checked': 'Niesprawdzone: nie wpisano kwoty ze sprawozdania. Dalsza praca wymaga Twojej decyzji z uzasadnieniem.',
    },
    justificationHint: 'Np. z czego wynika różnica i dlaczego wybrane konta mogą być podstawą próby.',
    thresholdsTitle: 'Progi istotności zlecenia',
    thresholdsHint: 'Kwoty w złotych ustala biegły. System ich nie liczy.',
    thresholds: thresholdNames,
    thresholdInvalid: 'Wpisz kwotę w złotych, nie mniejszą niż 0,00, np. 150 000,00.',
    saveThresholds: 'Zapisz progi',
    thresholdsSaved: (t: Thresholds) =>
      `Progi zapisane. ${(Object.keys(thresholdNames) as (keyof Thresholds)[]).map((k) => `${thresholdNames[k]}: ${formatGr(t[k])}`).join('; ')}.`,
    samplingLater: 'Dobór próby pojawi się w kolejnej wersji.',
  },
} as const;
