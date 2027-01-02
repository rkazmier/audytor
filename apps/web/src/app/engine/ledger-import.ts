/**
 * Wczytanie ksiąg JPK i Excel w Web Workerze (SPEC-001, AC-5 – AC-11, AC-73 – AC-75).
 * Import i kontrola to funkcje silnika; tu tylko czytamy plik w kawałkach, zgłaszamy postęp
 * i obsługujemy przerwanie. Odpowiedź zawiera podsumowanie zamiast całych ksiąg.
 */
import {
  addGr,
  buildPopulation,
  combineSamples,
  controlLedger,
  reconcileStatement,
  importExcel,
  importJpk,
  proposeMapping,
  readWorkbook,
  type CombineError,
  type CombinedSample,
  type DatePeriod,
  type ExcelImportError,
  type Gr,
  type JournalEntry,
  type JpkImportError,
  type LedgerControlReport,
  type LedgerHeader,
  type MappingProfile,
  type MappingProposal,
  type SampleMethod,
  type Population,
  type PopulationItem,
  type SheetRow,
  type SkippedRow,
  type SourceFile,
  type StatementReconciliation,
} from '@audytor/engine';

/** Część `File` potrzebna do odczytu; `File` i `Blob` z nazwą ją spełniają. */
export interface LedgerFile {
  readonly name: string;
  readonly size: number;
  stream(): ReadableStream<Uint8Array>;
}

export type LedgerRequest =
  | {
      readonly type: 'import-ledger';
      readonly id: number;
      readonly file: LedgerFile;
      /** Okres zlecenia: kontrola „Okres pliku zgodny z okresem zlecenia” (AC-73). */
      readonly period: DatePeriod;
    }
  | { readonly type: 'read-workbook'; readonly id: number; readonly file: LedgerFile }
  | {
      readonly type: 'import-excel';
      readonly id: number;
      readonly file: LedgerFile;
      readonly profile: MappingProfile;
      /** Okres zlecenia: arkusz nie podaje okresu ksiąg, więc z nim porównujemy daty księgowania (AC-74). */
      readonly period: DatePeriod;
    }
  | { readonly type: 'abort-import'; readonly id: number }
  | {
      /** Zbiór z wybranych kont ostatnio wczytanych ksiąg i zgodność ze sprawozdaniem (AC-12, AC-56 – AC-59). */
      readonly type: 'reconcile-revenue';
      readonly id: number;
      readonly accounts: readonly string[];
      readonly statementAmount: Gr | null;
    }
  | {
      /** Próba z kilku metod dla zbioru z wybranych kont (AC-16, AC-17). */
      readonly type: 'select-sample';
      readonly id: number;
      readonly accounts: readonly string[];
      readonly methods: readonly SampleMethod[];
    };

/** Konto do wyboru: obroty z ZOiS w pliku albo, gdy pliku bez ZOiS (Excel), policzone z zapisów. */
export interface AccountTurnover {
  readonly account: string;
  readonly turnoverDebit: Gr;
  readonly turnoverCredit: Gr;
}

export interface LedgerSummary {
  readonly source: SourceFile;
  /** `null` dla Excela: arkusz nie ma nagłówka JPK. */
  readonly header: LedgerHeader | null;
  readonly entryCount: number;
  readonly lineRecords: number;
  readonly report: LedgerControlReport;
  /** Wiersze arkusza pominięte z powodem (AC-7); puste dla JPK. */
  readonly skippedRows: readonly SkippedRow[];
  readonly accounts: readonly AccountTurnover[];
  readonly accountsSource: 'zois' | 'entries';
}

/** Zbiór bez pozycji (do podglądu wystarczą liczby) i wynik zgodności ze sprawozdaniem. */
export interface RevenueResult {
  readonly itemCount: number;
  readonly entryCount: number;
  readonly sum: Gr;
  readonly reconciliation: StatementReconciliation;
}

/** Pozycja próby z danymi zapisu do podglądu i wszystkimi powodami wyboru (AC-17). */
export interface SamplePreviewItem extends Pick<PopulationItem, 'key' | 'journalNo' | 'account' | 'amount' | 'bookingDate' | 'documentNo'> {
  readonly reasons: CombinedSample['items'][number]['reasons'];
}

/** Zapis próby (metody z parametrami i wersją algorytmu) z pozycjami do podglądu. */
export interface SamplePreview extends Omit<CombinedSample, 'items'> {
  readonly items: readonly SamplePreviewItem[];
  readonly sum: Gr;
}

/** Arkusz do kreatora mapowania: pierwsze wiersze i propozycja z nagłówków. */
export interface SheetPreview {
  readonly name: string;
  readonly rows: readonly SheetRow[];
  readonly columnCount: number;
  readonly proposal: MappingProposal | null;
}

/** Ile pierwszych wierszy arkusza pokazujemy; propozycja szuka nagłówków w 30 pierwszych. */
export const PREVIEW_ROWS = 40;

export type LedgerResponse =
  | { readonly type: 'import-progress'; readonly id: number; readonly bytesRead: number; readonly totalBytes: number | null }
  | { readonly type: 'ledger-imported'; readonly id: number; readonly ledger: LedgerSummary }
  | { readonly type: 'import-failed'; readonly id: number; readonly error: JpkImportError }
  | { readonly type: 'workbook-read'; readonly id: number; readonly sheets: readonly SheetPreview[] }
  | { readonly type: 'excel-failed'; readonly id: number; readonly error: ExcelImportError }
  | { readonly type: 'revenue-reconciled'; readonly id: number; readonly revenue: RevenueResult }
  | { readonly type: 'sample-selected'; readonly id: number; readonly sample: SamplePreview }
  | { readonly type: 'sample-failed'; readonly id: number; readonly error: CombineError }
  | { readonly type: 'no-ledger'; readonly id: number };

export function isLedgerRequest(data: unknown): data is LedgerRequest {
  if (typeof data !== 'object' || data === null) return false;
  const type = (data as { type?: unknown }).type;
  return type === 'import-ledger' || type === 'read-workbook' || type === 'import-excel' || type === 'abort-import' || type === 'reconcile-revenue' || type === 'select-sample';
}

/** Zwraca obsługę komunikatów `LedgerRequest`; odpowiedzi trafiają do `post`. */
export function createLedgerImportHandler(post: (message: LedgerResponse) => void): (request: LedgerRequest) => void {
  const running = new Map<number, { aborted: boolean }>();
  /** Zapisy ostatnio wczytanych ksiąg; zbiór budujemy w Workerze, żeby nie przesyłać całych ksiąg. */
  let entries: readonly JournalEntry[] | null = null;
  return (request) => {
    if (request.type === 'reconcile-revenue') {
      if (entries === null) return post({ type: 'no-ledger', id: request.id });
      const population = buildPopulation(entries, request.accounts);
      const reconciliation = reconcileStatement(population, request.statementAmount);
      const revenue = { itemCount: population.items.length, entryCount: population.entryCount, sum: population.sum, reconciliation };
      return post({ type: 'revenue-reconciled', id: request.id, revenue });
    }
    if (request.type === 'select-sample') {
      if (entries === null) return post({ type: 'no-ledger', id: request.id });
      return post(sampleResponse(request, buildPopulation(entries, request.accounts)));
    }
    if (request.type === 'abort-import') {
      const signal = running.get(request.id);
      if (signal) signal.aborted = true;
      return;
    }
    const { id, file } = request;
    const signal = { aborted: false };
    running.set(id, signal);
    if (request.type !== 'import-ledger') {
      void readAll(file, signal, (bytesRead) => post({ type: 'import-progress', id, bytesRead, totalBytes: file.size })).then(
        (bytes) => {
          running.delete(id);
          if (bytes === null) return post({ type: 'import-failed', id, error: { code: 'aborted' } });
          if (request.type === 'read-workbook') return post(previewWorkbook(id, bytes));
          const response = excelLedger(request, bytes);
          if (response.type === 'ledger-imported') entries = response.entries;
          post(response.message);
        },
      );
      return;
    }
    void importJpk(chunks(file), {
      fileName: file.name,
      totalBytes: file.size,
      signal,
      onProgress: (progress) => post({ type: 'import-progress', id, ...progress }),
    }).then((result) => {
      running.delete(id);
      if (!result.ok) return post({ type: 'import-failed', id, error: result.error });
      const ledger = result.value;
      entries = ledger.entries;
      post({
        type: 'ledger-imported',
        id,
        ledger: {
          source: ledger.source,
          header: ledger.header,
          entryCount: ledger.entries.length,
          lineRecords: ledger.lineRecords,
          report: controlLedger(ledger, request.period),
          skippedRows: [],
          accounts: ledger.accounts.map(({ account, turnoverDebit, turnoverCredit }) => ({ account, turnoverDebit, turnoverCredit })),
          accountsSource: 'zois',
        },
      });
    });
  };
}

/** Odpowiedź na `select-sample` dla zbioru; eksport dla atrapy Workera w testach komponentu. */
export function sampleResponse(request: Extract<LedgerRequest, { type: 'select-sample' }>, population: Population): LedgerResponse {
  const combined = combineSamples(population, request.methods);
  if (!combined.ok) return { type: 'sample-failed', id: request.id, error: combined.error };
  const byKey = new Map(population.items.map((item) => [item.key, item]));
  const items = combined.value.items.map(({ key, reasons }) => {
    const { journalNo, account, amount, bookingDate, documentNo } = byKey.get(key)!;
    return { key, journalNo, account, amount, bookingDate, documentNo, reasons };
  });
  const sample = { ...combined.value, items, sum: addGr(...items.map((item) => item.amount)) };
  return { type: 'sample-selected', id: request.id, sample };
}

function previewWorkbook(id: number, bytes: Uint8Array): LedgerResponse {
  const book = readWorkbook(bytes);
  if (!book.ok) return { type: 'excel-failed', id, error: book.error };
  const sheets = book.value.map((sheet) => ({
    name: sheet.name,
    rows: sheet.rows.slice(0, PREVIEW_ROWS),
    columnCount: Math.max(0, ...sheet.rows.slice(0, PREVIEW_ROWS).map((row) => row.cells.length)),
    proposal: proposeMapping(sheet, sheet.name),
  }));
  return { type: 'workbook-read', id, sheets };
}

/** Arkusz nie ma sum kontrolnych, obrotów kont ani okresu: te kontrole są „niesprawdzone” (AC-11, AC-74). */
function excelLedger(
  request: Extract<LedgerRequest, { type: 'import-excel' }>,
  bytes: Uint8Array,
): { type: 'ledger-imported'; entries: readonly JournalEntry[]; message: LedgerResponse } | { type: 'failed'; message: LedgerResponse } {
  const { id, file, profile, period } = request;
  const result = importExcel(bytes, { fileName: file.name, profile });
  if (!result.ok) return { type: 'failed', message: { type: 'excel-failed', id, error: result.error } };
  const ledger = result.value;
  const report = controlLedger(
    {
      source: ledger.source,
      header: null,
      entries: ledger.entries,
      unassignedLines: [],
      lineRecords: ledger.lineRecords,
      accounts: null,
      control: null,
    },
    period,
  );
  const summary = { source: ledger.source, header: null, entryCount: ledger.entries.length, lineRecords: ledger.lineRecords };
  const ledgerSummary = { ...summary, report, skippedRows: ledger.skippedRows, accounts: turnovers(ledger.entries), accountsSource: 'entries' as const };
  return { type: 'ledger-imported', entries: ledger.entries, message: { type: 'ledger-imported', id, ledger: ledgerSummary } };
}

/** Obroty kont policzone z zapisów, w kolejności numerów kont; tylko do wyboru kont, nie do kontroli. */
function turnovers(entries: readonly JournalEntry[]): AccountTurnover[] {
  const sums = new Map<string, { debit: Gr[]; credit: Gr[] }>();
  for (const line of entries.flatMap((entry) => entry.lines)) {
    const sum = sums.get(line.account) ?? { debit: [], credit: [] };
    sum.debit.push(line.debit);
    sum.credit.push(line.credit);
    sums.set(line.account, sum);
  }
  return [...sums]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([account, sum]) => ({ account, turnoverDebit: addGr(...sum.debit), turnoverCredit: addGr(...sum.credit) }));
}

/** Cały plik w pamięci, z postępem; `null` po przerwaniu. */
async function readAll(file: LedgerFile, signal: { aborted: boolean }, onProgress: (read: number) => void): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [];
  let read = 0;
  for await (const chunk of chunks(file)) {
    if (signal.aborted) return null;
    parts.push(chunk);
    read += chunk.length;
    onProgress(read);
  }
  if (signal.aborted) return null;
  const bytes = new Uint8Array(read);
  parts.reduce((at, part) => (bytes.set(part, at), at + part.length), 0);
  return bytes;
}

/**
 * Odczyt z bufora strumienia kończy się w mikrozadaniach, więc bez oddania sterowania komunikat
 * „przerwij” czekałby do końca pliku. Po pierwszym kawałku i potem co ok. 1 MiB (16 kawałków
 * `File.stream()`) czekamy na nowe zadanie pętli zdarzeń; rzadziej, bo `setTimeout` trwa kilka ms.
 */
const YIELD_EVERY = 16;

const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

async function* chunks(file: LedgerFile): AsyncGenerator<Uint8Array> {
  const reader = file.stream().getReader();
  try {
    for (let n = 0; ; n++) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
      if (n % YIELD_EVERY === 0) await nextTask();
    }
  } finally {
    reader.releaseLock();
  }
}
