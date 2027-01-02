/** Teksty interfejsu. Zasady pisania: DESIGN.md, sekcja „Teksty”. */
import type {
  ControlFinding,
  DatePeriod,
  ExcelField,
  ExcelImportError,
  JpkImportError,
  LedgerCheckId,
  MethodSample,
  SampleMethodName,
  SelectionReason,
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

const methodNames = {
  mus: 'Dobór według wartości (MUS)',
  threshold: 'Dobór od progu',
  systematic: 'Dobór systematyczny',
  random: 'Dobór losowy',
  characteristics: 'Dobór celowy według cech',
  custom: 'Metoda własna',
} satisfies Record<SampleMethodName, string>;

const quoted = (text: unknown): string => `„${String(text)}”`;
const amountOf = (gr: unknown): string => formatGr(Number(gr));

/** Warunki reguły doboru (AC-16) w kolejności pól formularza. */
function describeRule(rule: Record<string, unknown>): string {
  const parts = [
    rule['accounts'] && `konta: ${(rule['accounts'] as string[]).join(', ')}`,
    rule['counterparty'] && `kontrahent: ${quoted(rule['counterparty'])}`,
    rule['periodFrom'] && `księgowane od ${String(rule['periodFrom'])}`,
    rule['periodTo'] && `księgowane do ${String(rule['periodTo'])}`,
    rule['minAmountGr'] !== undefined && `kwota od ${amountOf(rule['minAmountGr'])}`,
    rule['maxAmountGr'] !== undefined && `kwota do ${amountOf(rule['maxAmountGr'])}`,
    rule['descriptionContains'] && `opis zawiera ${quoted(rule['descriptionContains'])}`,
    rule['documentKinds'] && `rodzaj dowodu: ${(rule['documentKinds'] as string[]).join(', ')}`,
  ];
  return parts.filter(Boolean).join('; ');
}

function describeMethod({ method, parameters: p }: MethodSample): string {
  switch (method) {
    case 'random':
      return `ziarno ${quoted(p['seed'])}, liczba pozycji ${String(p['size'])}`;
    case 'systematic':
      return `co ${String(p['step'])}. pozycja, od ${String(p['start'])}.`;
    case 'mus':
      return `interwał ${amountOf(p['intervalGr'])}, start ${amountOf(p['startGr'])}`;
    case 'threshold':
      return `pozycje od ${amountOf(p['thresholdGr'])}`;
    case 'characteristics':
      return describeRule(p['rule'] as Record<string, unknown>);
    case 'custom': {
      const how = p['rule'] ? describeRule(p['rule'] as Record<string, unknown>) : `lista: ${(p['list'] as string[]).join(', ')}`;
      return `${quoted(p['name'])}: ${how}`;
    }
  }
}

const hitsText = (n: number): string => (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'trafienia' : 'trafień');

const samplingFields: Record<string, string> = {
  seed: 'Ziarno',
  size: 'Liczba pozycji',
  step: 'Krok (co która pozycja)',
  start: 'Pozycja startowa',
  intervalGr: 'Interwał',
  startGr: 'Start',
  thresholdGr: 'Próg',
  name: 'Nazwa metody',
  justification: 'Uzasadnienie metody',
  list: 'Lista pozycji',
  'rule.accounts': 'Konta',
  'rule.counterparty': 'Kontrahent',
  'rule.periodFrom': 'Data księgowania od',
  'rule.periodTo': 'Data księgowania do',
  'rule.minAmountGr': 'Kwota od',
  'rule.maxAmountGr': 'Kwota do',
  'rule.descriptionContains': 'Słowo w opisie',
  'rule.documentKinds': 'Rodzaj dowodu',
};

const optionalAmount = 'W złotych, pole nieobowiązkowe.';
const badAmount = 'Nieczytelna kwota. Wpisz ją w złotych, np. 5 000,00.';
const badDate = 'Wpisz datę w postaci RRRR-MM-DD.';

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
  },
  sampling: {
    title: 'Dobór próby',
    hint: 'Wybierz metodę, wpisz parametry i dodaj ją do próby. Metody można łączyć. Zmiana kont usuwa dobraną próbę.',
    method: 'Metoda doboru',
    methods: methodNames,
    source: 'Pozycje metody własnej',
    sources: { rule: 'Według reguły', list: 'Wklejona lista' },
    ruleHint: 'Pozycja trafia do próby, gdy spełnia wszystkie wypełnione warunki.',
    fields: samplingFields,
    notes: {
      seed: 'Np. 2026-TEST-1. To samo ziarno daje tę samą próbę.',
      size: 'Liczba całkowita, np. 25.',
      step: 'Liczba całkowita, np. 10.',
      start: 'Nie większa niż krok, np. 4.',
      intervalGr: 'W złotych, np. 100 000,00.',
      startGr: 'W złotych, nie większy niż interwał, np. 37 000,00.',
      thresholdGr: 'W złotych, np. 150 000,00. Do próby trafiają pozycje od tej kwoty.',
      justification: 'Dlaczego te pozycje trafiają do próby.',
      list: 'Numery zapisów albo „nr zapisu|konto”, każdy w osobnym wierszu.',
      'rule.accounts': 'Oddziel przecinkiem, np. 700-1, 730-1.',
      'rule.counterparty': 'Fragment nazwy albo NIP.',
      'rule.minAmountGr': optionalAmount,
      'rule.maxAmountGr': optionalAmount,
      'rule.documentKinds': 'Oddziel przecinkiem, np. FV, PK.',
    } as Record<string, string | undefined>,
    errors: {
      seed: 'Wpisz ziarno.',
      size: 'Wpisz liczbę całkowitą od 1, nie większą niż liczba pozycji zbioru.',
      step: 'Wpisz liczbę całkowitą od 1.',
      start: 'Wpisz liczbę całkowitą od 1, nie większą niż krok i liczba pozycji zbioru.',
      intervalGr: 'Wpisz kwotę w złotych większą od 0,00, np. 100 000,00.',
      startGr: 'Wpisz kwotę większą od 0,00 i nie większą niż interwał.',
      thresholdGr: 'Wpisz kwotę w złotych większą od 0,00, np. 150 000,00.',
      name: 'Wpisz nazwę metody.',
      justification: 'Wpisz uzasadnienie metody.',
      list: 'Wklej co najmniej jeden numer zapisu.',
      rule: 'Wypełnij co najmniej jeden warunek reguły.',
      'rule.periodFrom': badDate,
      'rule.periodTo': badDate,
      'rule.minAmountGr': badAmount,
      'rule.maxAmountGr': badAmount,
    } as Record<string, string | undefined>,
    invalid: 'Sprawdź tę wartość.',
    unknownItems: (values: readonly string[]) => `Tych pozycji nie ma w zbiorze: ${values.join(', ')}. Popraw listę.`,
    add: 'Dodaj metodę do próby',
    calculating: 'Dobieranie próby…',
    workerError: 'Silnik nie dobrał próby. Wczytaj księgi ponownie w kroku „Księgi”.',
    empty: 'Próba jest pusta. Dodaj co najmniej jedną metodę doboru.',
    methodsTitle: (n: number) => `Metody w próbie (${n})`,
    describe: describeMethod,
    methodResult: (count: number, version: string) => `Wybrano: ${count} ${items(count)}. Algorytm: ${version}.`,
    excluded: (list: readonly { amount: number }[]) =>
      `Poza metodą: ${list.length} ${items(list.length)} z kwotą ujemną lub zerową, razem ${formatGr(list.reduce((sum, i) => sum + i.amount, 0))}.`,
    notProjectable: 'Nie przenosić na cały zbiór.',
    remove: 'Usuń',
    removeLabel: (n: number) => `Usuń metodę ${n}`,
    previewTitle: 'Podgląd próby',
    summary: (count: number, sum: number, population: number) =>
      `Próba: ${count} ${items(count)} z ${population} w zbiorze, razem ${formatGr(sum)}. Pozycja wybrana kilka razy jest testowana raz.`,
    sampleNotProjectable: 'Próba zawiera metody oznaczone „nie przenosić na cały zbiór”. Wyników ich pozycji nie przenosi się na cały zbiór.',
    columns: {
      no: 'Lp.',
      journalNo: 'Nr zapisu',
      account: 'Konto',
      date: 'Data księgowania',
      documentNo: 'Nr dowodu',
      amount: 'Kwota',
      reasons: 'Powody wyboru',
    },
    reasons: (reasons: readonly SelectionReason[], methods: readonly MethodSample[]) =>
      reasons
        .map(({ methodIndex, method, hits }) => {
          const custom = method === 'custom' ? ` ${quoted(methods[methodIndex]?.parameters['name'])}` : '';
          const count = method === 'mus' && hits > 1 ? ` (${hits} ${hitsText(hits)})` : '';
          return `${methodIndex + 1}. ${methodNames[method]}${custom}${count}`;
        })
        .join('; '),
  },
} as const;
