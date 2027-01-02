/**
 * Eksport arkusza roboczego przychodów (SPEC-001, AC-32). Zakładki, kolumny i formuły jak
 * `Arkusz_roboczy_przychody_propozycja.xlsx`, z odstępstwami zatwierdzonymi przez biegłego (#13, odpowiedź 1A, 2A):
 * - `W` (wpływ na przychody) to kwota z decyzji biegłego, a nie formuła (AC-23);
 * - `T` (propozycja statusu) to wartość `proposedStatus` z silnika, a nie formuła (#49, odpowiedź B);
 * - `X` (kwota niewyjaśniona) liczy się według AC-29 i AC-66, z nową kolumną `AA` „Zamknięcie”;
 * - dwie nowe zakładki: „Pliki źródłowe” (SHA-256) i „Próba” (metody, parametry, powód wyboru każdej pozycji).
 * Sumy w Excelu są takie same jak w `summarizeMisstatements`.
 */
import { sha256Hex } from '../core/hash';
import type { IsoDate } from '../core/date';
import { addGr, type Gr } from '../core/money';
import { err, ok, type Result } from '../core/result';
import type { Decision, Engagement, ProposedStatus, SourceFile, SourceFileKind } from '../core/types';
import type { ExceptionKind } from '../findings/finding';
import { summarizeMisstatements, type ItemResult, type MisstatementError } from '../misstatements/misstatements';
import type { CombinedSample } from '../sampling/combine';
import type { Population } from '../sampling/population';
import type { SampleMethodName } from '../sampling/sampling';
import { canonicalJson } from '../tools/canonical';
import { STYLE as S, writeWorkbook, type Cell, type SheetSpec } from './xlsx-writer';

/** Wersja układu arkusza; zmiana kolumn lub formuł wymaga jej podbicia (ADR-0002). */
export const WORKPAPER_VERSION = '1.1.0';

/** Dokument pozycji testu: plik i strona oraz pola faktury (`null`, gdy ich nie odczytano). */
export interface WorkpaperDocument {
  readonly fileName: string;
  readonly page: number | null;
  readonly number: string | null;
  readonly saleDate: IsoDate | null;
  readonly issueDate: IsoDate | null;
  readonly buyerTaxId: string | null;
  readonly netAmount: Gr | null;
}

/** Pozycja testu (wiersz zakładki „Test”): zapis z porównania (`EntryComparison`) i jego dokument. */
export interface WorkpaperItem {
  readonly journalNo: string;
  readonly accounts: readonly string[];
  readonly documentNo: string;
  readonly bookingDate: IsoDate;
  readonly counterpartyTaxId: string | null;
  readonly revenueAmount: Gr;
  readonly methods: readonly SampleMethodName[];
  readonly document: WorkpaperDocument | null;
  readonly proposedStatus: ProposedStatus;
  readonly exceptionKinds: readonly ExceptionKind[];
}

export interface WorkpaperInput {
  readonly engagement: Engagement;
  readonly sourceFiles: readonly SourceFile[];
  /** Wynik kontroli kompletności ksiąg, tekstem (`Zlecenie!B10`). */
  readonly ledgerControl: string;
  readonly population: Population;
  readonly sample: CombinedSample;
  readonly items: readonly WorkpaperItem[];
  readonly decisions: readonly Decision[];
}

export interface Workpaper {
  readonly version: string;
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

const TEST_OBJECTIVE = 'Sprawdzenie, czy zapisy przychodów mają pokrycie w dokumentach, we właściwej kwocie i okresie';
const SHEET_METHOD: Record<SampleMethodName, string> = { random: 'Losowa', systematic: 'Systematyczna', mus: 'MUS', threshold: 'Celowa', characteristics: 'Celowa', custom: 'Własna' };
const METHOD: Record<SampleMethodName, string> = { random: 'Losowa', systematic: 'Systematyczna', mus: 'MUS', threshold: 'Od progu', characteristics: 'Według cech', custom: 'Własna' };
const EXCEPTION: Record<ExceptionKind, string> = {
  amount: 'Kwota', 'other-month': 'Inny miesiąc', 'other-year': 'Inny rok', counterparty: 'Kontrahent', 'duplicate-entry': 'Zapis podwójny',
  'ksef-number': 'Numer KSeF', 'document-number': 'Numer dokumentu', 'missing-document': 'Brak dokumentu', unreadable: 'Nieczytelny', 'missing-entry': 'Inny',
};
const STATUS: Record<ProposedStatus, string> = { match: 'Zgodna', difference: 'Różnica', missing: 'Brak dokumentu', unreadable: 'Nieczytelna' };
const DECISION: Record<Decision['kind'], string> = { approved: 'Zatwierdzona', 'to-clarify': 'Do wyjaśnienia', rejected: 'Odrzucona' };
const FILE_KIND: Record<SourceFileKind, string> = { 'jpk-kr': 'JPK_KR', 'jpk-kr-pd': 'JPK_KR_PD', excel: 'Excel', pdf: 'PDF', 'ksef-xml': 'XML z KSeF' };

/**
 * Formuły wiersza zakładki „Test”; `#` to numer wiersza. `O`–`R` jak we wzorze, `X` według AC-29 i AC-66.
 * `T` nie ma formuły: to status silnika (`STATUS`), więc sumy zawsze są takie same jak w `summarizeMisstatements`.
 * Formuła ze wzoru dałaby „Różnica” dla faktury czytelnej, z kwotą, ale bez dat, a silnik daje „Nieczytelna”.
 * `X`: pozycja bez dowodu jest niewyjaśniona do zamknięcia także bez decyzji (#49, odpowiedź A biegłego).
 */
export const TEST_FORMULAS: Readonly<Record<string, string>> = {
  O: 'IF(OR(H#="",N#=""),0,ROUND(H#-N#,2))',
  P: 'IF(OR(F#="",AND(K#="",L#="")),"",IF(AND(MONTH(F#)=MONTH(IF(K#<>"",K#,L#)),YEAR(F#)=YEAR(IF(K#<>"",K#,L#))),"tak","nie"))',
  Q: 'IF(OR(F#="",AND(K#="",L#="")),"",IF(YEAR(F#)=YEAR(IF(K#<>"",K#,L#)),"tak","nie"))',
  R: 'IF(OR(G#="",M#=""),"",IF(TRIM(G#)=TRIM(M#),"tak","nie"))',
  X: 'IF(H#="",0,IF(AND(OR(T#="Brak dokumentu",T#="Nieczytelna"),AA#=""),H#,IF(OR(V#="",V#="Zatwierdzona"),0,H#)))',
};
const T_NOTE = 'Kolumnę „Propozycja statusu” wypełnia Audytor i nie przelicza się; po zmianie danych dokumentu wczytaj je ponownie. W dopisanym wierszu wybierz status z listy.';
const FIRST_ROW = 5;
/** Wzór ma 51 wierszy pozycji (5–55); dłuższa próba wydłuża zakres formuł. */
const MIN_ROWS = 51;

export function exportWorkpaper(input: WorkpaperInput): Result<Workpaper, MisstatementError> {
  const { overallMateriality, performanceMateriality, clearlyTrivialThreshold } = input.engagement;
  const thresholds = { overallMateriality, performanceMateriality, clearlyTrivialThreshold };
  const summary = summarizeMisstatements({ items: input.items, decisions: input.decisions, thresholds });
  if (!summary.ok) return err(summary.error);
  const last = FIRST_ROW + Math.max(MIN_ROWS, input.items.length) - 1;
  const bytes = writeWorkbook(
    [engagementSheet(input), testSheet(input, summary.value.items, last), misstatementsSheet(last), filesSheet(input.sourceFiles), sampleSheet(input)],
    { Test: '$3:$4' },
  );
  return ok({ version: WORKPAPER_VERSION, bytes, sha256: sha256Hex(bytes) });
}

const text = (value: string | null | undefined, style: number = S.input): Cell => ({ style, text: value ?? '' });
const amount = (value: number | null, style: number = S.amount): Cell => (value === null ? { style } : { style, number: decimal(value) });
const date = (value: string | null): Cell => (value === null ? { style: S.date } : { style: S.date, number: String(excelDate(value)) });
const integer = (value: number): Cell => ({ style: S.count, number: String(value) });
const formula = (value: string, style: number = S.total): Cell => ({ style, formula: value });
const labelled = (label: string, value: Cell): Cell[] => [text(label, S.label), value];

function engagementSheet({ engagement: e, sourceFiles, ledgerControl, sample }: WorkpaperInput): SheetSpec {
  const pdfs = sourceFiles.filter((file) => file.kind === 'pdf').length;
  const xmls = sourceFiles.filter((file) => file.kind === 'ksef-xml').length;
  const ledgers = sourceFiles.filter((file) => file.kind !== 'pdf' && file.kind !== 'ksef-xml').map((file) => file.name);
  const counts = [pdfs > 0 ? `${pdfs} ${plural(pdfs, 'plik', 'pliki', 'plików')} PDF` : '', xmls > 0 ? `${xmls} ${plural(xmls, 'plik', 'pliki', 'plików')} XML z KSeF` : ''];
  const justifications = sample.methods.flatMap((method) => (typeof method.parameters['justification'] === 'string' ? [method.parameters['justification']] : []));
  return {
    name: 'Zlecenie',
    widths: [40, 78],
    rows: [
      [text('Arkusz roboczy: przychody ze sprzedaży', S.title)],
      [text('Żółte pola wypełnia biegły lub system; pola bez koloru liczą się same.', S.note)],
      [],
      labelled('Badana jednostka', text(e.entityName)),
      labelled('Badany okres', text(`${e.periodStart} do ${e.periodEnd}`)),
      labelled('Obszar i konta', text(`Przychody: ${e.revenueAccounts.join(', ')}`)),
      labelled('Cel testu', text(TEST_OBJECTIVE)),
      labelled('Wersja KSB', text(e.ksbVersion)),
      labelled('Pliki źródłowe', text([...ledgers, ...counts.filter(Boolean)].join('; ') + ' (lista z SHA-256: zakładka „Pliki źródłowe”)')),
      labelled('Kontrola kompletności ksiąg', text(ledgerControl)),
      labelled('Metoda doboru', text(sample.methods.map((method) => METHOD[method.method]).join(', ') + ' (szczegóły: zakładka „Próba”)')),
      labelled('Uzasadnienie doboru', text(justifications.join('; '))),
      labelled('Wykonał, data', text('')),
      labelled('Sprawdził, data', text('')),
      [],
      labelled('Wartość zbioru (PLN)', amount(sample.populationSumGr, S.inputAmount)),
      labelled('Istotność ogólna (PLN)', amount(e.overallMateriality, S.inputAmount)),
      labelled('Istotność wykonawcza (PLN)', amount(e.performanceMateriality, S.inputAmount)),
      labelled('Próg błędów jawnie nieistotnych (PLN)', amount(e.clearlyTrivialThreshold, S.inputAmount)),
    ],
  };
}

const TEST_HEADERS = [
  'Lp', 'Metoda doboru', 'Nr zapisu', 'Konto', 'Nr dowodu', 'Data ujęcia', 'Kontrahent (NIP)', 'Kwota netto (PLN)', 'Plik i strona', 'Nr dokumentu',
  'Data sprzedaży', 'Data wystawienia', 'Nabywca (NIP)', 'Kwota netto (PLN)', 'Różnica kwoty (PLN)', 'Ten sam miesiąc', 'Ten sam rok', 'Ten sam kontrahent',
  'Rodzaj wyjątku', 'Propozycja statusu', 'Wyjaśnienie', 'Decyzja biegłego', 'Wpływ na przychody roku (PLN)', 'Kwota niewyjaśniona (PLN)', 'Zatwierdził', 'Data', 'Zamknięcie',
];

function testSheet({ items, decisions }: WorkpaperInput, results: readonly ItemResult[], last: number): SheetSpec {
  const decisionOf = new Map(decisions.map((decision) => [decision.journalNo, decision]));
  const resultOf = new Map(results.map((result) => [result.journalNo, result]));
  const rows: Cell[][] = [[text('Porównanie ksiąg z dokumentami', S.title)], [text(T_NOTE, S.note)]];
  const band = (label: string): Cell => text(label, S.band);
  const bands: Cell[] = [];
  [['Pozycja', 0], ['Księgi', 2], ['Dokument', 8], ['Porównanie', 14], ['Ocena biegłego', 20]].forEach(([label, c]) => (bands[c as number] = band(label as string)));
  rows.push(bands);
  rows.push(TEST_HEADERS.map((header) => text(header, S.header)));
  for (let r = FIRST_ROW; r <= last; r++) {
    const item = items[r - FIRST_ROW];
    const doc = item?.document ?? null;
    const decision = item === undefined ? undefined : decisionOf.get(item.journalNo);
    const misstatement = decision?.kind === 'approved' ? resultOf.get(decision.journalNo)!.misstatement : null;
    const f = (column: string, style: number = S.computedText): Cell => formula(TEST_FORMULAS[column]!.replace(/#/g, String(r)), style);
    rows.push([
      item === undefined ? text('') : { style: S.input, number: String(r - FIRST_ROW + 1) },
      text([...new Set(item?.methods.map((method) => SHEET_METHOD[method]))].join('; ')),
      text(item?.journalNo),
      text(item?.accounts.join('; ')),
      text(item?.documentNo),
      date(item?.bookingDate ?? null),
      text(item?.counterpartyTaxId),
      amount(item?.revenueAmount ?? null),
      text(doc === null ? '' : doc.page === null ? doc.fileName : `${doc.fileName}, s. ${doc.page}`),
      text(doc?.number),
      date(doc?.saleDate ?? null),
      date(doc?.issueDate ?? null),
      text(doc?.buyerTaxId),
      amount(doc?.netAmount ?? null),
      f('O', S.computed),
      f('P'),
      f('Q'),
      f('R'),
      text([...new Set(item?.exceptionKinds.map((kind) => EXCEPTION[kind]))].join('; ')),
      text(item === undefined ? '' : STATUS[item.proposedStatus], S.computedText),
      text(decision?.comment),
      text(decision === undefined ? '' : DECISION[decision.kind]),
      amount(misstatement),
      f('X', S.computed),
      text(decision?.by),
      decision !== undefined && /^\d{4}-\d{2}-\d{2}/.test(decision.at) ? date(decision.at.slice(0, 10)) : text(decision?.at, S.date),
      text(closureText(decision)),
    ]);
  }
  const list = (ref: string, values: readonly string[]) =>
    `<dataValidation type="list" allowBlank="1" sqref="${ref}${FIRST_ROW}:${ref}${last}"><formula1>"${values.join(',')}"</formula1></dataValidation>`;
  const status = (value: string, priority: number, dxf: number) =>
    `<cfRule type="expression" priority="${priority}" dxfId="${dxf}"><formula>$T${FIRST_ROW}="${value}"</formula></cfRule>`;
  return {
    name: 'Test',
    widths: [5, 11, 14, 14, 17, 12, 13, 15, 18, 17, 12, 12, 13, 15, 14, 10, 8, 12, 16, 15, 46, 16, 17, 17, 14, 12, 40],
    rows,
    heights: { 4: 44 },
    merges: ['A3:B3', 'C3:H3', 'I3:N3', 'O3:T3', 'U3:AA3'],
    frozen: { columns: 5, rows: 4 },
    extra:
      `<conditionalFormatting sqref="T${FIRST_ROW}:T${last}">${status('Zgodna', 1, 0)}${status('Różnica', 2, 1)}${status('Brak dokumentu', 3, 2)}${status('Nieczytelna', 4, 2)}</conditionalFormatting>` +
      `<dataValidations count="5">${list('T', Object.values(STATUS))}${list('S', [...new Set(Object.values(EXCEPTION))])}${list('V', Object.values(DECISION))}${list('B', ['Losowa', 'Systematyczna', 'MUS', 'Celowa', 'Własna'])}${list('AA', ['Procedura alternatywna', 'Zniekształcenie w pełnej kwocie'])}</dataValidations>`,
  };
}

function closureText(decision: Decision | undefined): string {
  const closure = decision?.closure;
  if (closure == null) return '';
  if (closure.kind === 'full-misstatement') return 'Zniekształcenie w pełnej kwocie';
  const { evidence } = closure;
  const proof = evidence.kind === 'file' ? `${evidence.name} (SHA-256 ${evidence.sha256})` : evidence.text;
  return `Procedura alternatywna: ${closure.description}. Dowód: ${proof}`;
}

function misstatementsSheet(last: number): SheetSpec {
  const range = (column: string) => `Test!$${column}$${FIRST_ROW}:$${column}$${last}`;
  const row = (label: string, value: Cell, note = ''): Cell[] => [text(label, S.label), value, text(note, S.computedText)];
  const count = (status: string) => `COUNTIF(${range('T')},"${status}")`;
  return {
    name: 'Zniekształcenia',
    widths: [58, 20, 52],
    rows: [
      [text('Zestawienie zniekształceń i wnioski', S.title)],
      [],
      ['Pozycja', 'Wartość', 'Uwagi'].map((header) => text(header, S.header)),
      row('Liczba sprawdzonych pozycji', formula(`COUNT(${range('H')})`, S.count)),
      row('Wartość sprawdzonych pozycji (PLN)', formula(`SUM(${range('H')})`)),
      row('Zgodne', formula(count('Zgodna'), S.count)),
      row('Różnice', formula(count('Różnica'), S.count)),
      row('Brak dokumentu lub plik nieczytelny', formula(`${count('Brak dokumentu')}+${count('Nieczytelna')}`, S.count)),
      row('Zatwierdzone zniekształcenia razem (PLN)', formula(`SUM(${range('W')})`), 'Plus oznacza zawyżenie przychodów'),
      row('W tym od progu błędów jawnie nieistotnych (PLN)', formula(`SUMIF(${range('W')},">="&Zlecenie!B19)+SUMIF(${range('W')},"<="&-Zlecenie!B19)`), 'Mniejsze błędy są pokazane, ale nie wchodzą do tej sumy'),
      row('Błąd prognozowany dla reszty zbioru (PLN)', { style: S.inputTotal }, 'Wpisuje biegły, tylko dla próby statystycznej'),
      row('Zniekształcenia do oceny (PLN)', formula('B10+B11')),
      row('Kwoty niewyjaśnione (PLN)', formula(`SUM(${range('X')})`), 'Nie są jeszcze błędem; wymagają dowodu'),
      row('Zniekształcenia przekraczają istotność wykonawczą?', formula('IF(ABS(B12)>Zlecenie!B18,"TAK","NIE")', S.flag)),
      row('Zniekształcenia z kwotami niewyjaśnionymi przekraczają istotność ogólną?', formula('IF(ABS(B12)+B13>Zlecenie!B17,"TAK","NIE")', S.flag), 'Sygnał do dalszych procedur'),
      // Stan testu (KSB 230 par. 8): pozycje bez decyzji i pozycje bez dowodu przed zamknięciem (AC-29, AC-66).
      [text('Pozycje bez decyzji biegłego', S.label), formula(`COUNTIFS(${range('H')},"<>",${range('V')},"")`, S.count), formula('IF(B16+B17>0,"Test niezamknięty","")', S.computedText)],
      row('Pozycje bez dowodu bez zamknięcia (AC-66)', formula(`COUNTIFS(${range('T')},"Brak dokumentu",${range('AA')},"")+COUNTIFS(${range('T')},"Nieczytelna",${range('AA')},"")`, S.count), 'Kwota jest w kwotach niewyjaśnionych do zamknięcia'),
      [text('Wniosek biegłego', S.bold)],
      [{ style: S.conclusion }],
    ],
    merges: ['A19:C23'],
  };
}

function filesSheet(files: readonly SourceFile[]): SheetSpec {
  const rows = files.map((file, i) => [integer(i + 1), text(file.name, S.computedText), text(FILE_KIND[file.kind], S.computedText), text(file.sha256, S.computedText)]);
  return {
    name: 'Pliki źródłowe',
    widths: [6, 40, 14, 70],
    rows: [[text('Pliki źródłowe', S.title)], [], ['Lp', 'Nazwa pliku', 'Rodzaj', 'SHA-256'].map((header) => text(header, S.header)), ...rows],
  };
}

function sampleSheet({ population, sample }: WorkpaperInput): SheetSpec {
  const itemOf = new Map(population.items.map((item) => [item.key, item]));
  const selected = sample.items.map((item) => ({ ...item, line: itemOf.get(item.key)! }));
  const value = addGr(...selected.map((item) => item.line.amount));
  const plain = (value: string) => text(value, S.computedText);
  const methods = sample.methods.map((method, i) => [
    integer(i + 1), plain(METHOD[method.method]), plain(canonicalJson(method.parameters)), plain(method.algorithmVersion), integer(method.items.length),
    plain(method.excluded.map((item) => `${item.key} (${item.reason === 'negative' ? 'kwota ujemna' : 'kwota zerowa'})`).join('; ')),
  ]);
  const items = selected.map((item, i) => [
    integer(i + 1), plain(item.line.journalNo), plain(item.line.account), amount(item.line.amount, S.computed),
    plain(item.reasons.map((reason) => `${reason.methodIndex + 1}. ${METHOD[reason.method]}${reason.hits > 1 ? ` (trafienia: ${reason.hits})` : ''}`).join('; ')),
  ]);
  const header = (...labels: string[]) => labels.map((label) => text(label, S.header));
  return {
    name: 'Próba',
    widths: [6, 22, 60, 18, 18, 50],
    rows: [
      [text('Opis próby', S.title)],
      [],
      labelled('Konta', plain(sample.accounts.join(', '))),
      labelled('Liczba pozycji zbioru', integer(sample.populationCount)),
      labelled('Wartość zbioru (PLN)', amount(sample.populationSumGr, S.total)),
      labelled('Liczba pozycji próby', integer(selected.length)),
      labelled('Wartość pozycji próby (PLN)', amount(value, S.total)),
      labelled('Przenoszenie wyniku na zbiór', plain(sample.projectable ? 'tak' : 'nie przenosić na cały zbiór')),
      [],
      header('Nr', 'Metoda', 'Parametry', 'Wersja algorytmu', 'Liczba pozycji', 'Pominięte przez metodę'),
      ...methods,
      [],
      header('Lp', 'Nr zapisu', 'Konto', 'Kwota (PLN)', 'Powód wyboru (nr i metoda)'),
      ...items,
    ],
  };
}

/** Grosze jako liczba dziesiętna tekstem, bez błędów zaokrąglenia. */
function decimal(gr: number): string {
  if (!Number.isSafeInteger(gr)) throw new Error(`Błąd silnika: kwota ${gr} nie jest liczbą groszy.`);
  const abs = Math.abs(gr);
  return `${gr < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Numer dnia w Excelu (1900-01-01 = 1) dla daty `RRRR-MM-DD`. */
function excelDate(value: string): number {
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000;
}

function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  return n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many;
}
