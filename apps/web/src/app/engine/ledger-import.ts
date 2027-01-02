/**
 * Wczytanie ksiąg JPK i Excel w Web Workerze (SPEC-001, AC-5 – AC-11, AC-73 – AC-75).
 * Import i kontrola to funkcje silnika; tu tylko czytamy plik w kawałkach, zgłaszamy postęp
 * i obsługujemy przerwanie. Odpowiedź zawiera podsumowanie zamiast całych ksiąg.
 */
import {
  controlLedger,
  importExcel,
  importJpk,
  proposeMapping,
  readWorkbook,
  type DatePeriod,
  type ExcelImportError,
  type JpkImportError,
  type LedgerControlReport,
  type LedgerHeader,
  type MappingProfile,
  type MappingProposal,
  type SheetRow,
  type SkippedRow,
  type SourceFile,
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
  | { readonly type: 'abort-import'; readonly id: number };

export interface LedgerSummary {
  readonly source: SourceFile;
  /** `null` dla Excela: arkusz nie ma nagłówka JPK. */
  readonly header: LedgerHeader | null;
  readonly entryCount: number;
  readonly lineRecords: number;
  readonly report: LedgerControlReport;
  /** Wiersze arkusza pominięte z powodem (AC-7); puste dla JPK. */
  readonly skippedRows: readonly SkippedRow[];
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
  | { readonly type: 'excel-failed'; readonly id: number; readonly error: ExcelImportError };

export function isLedgerRequest(data: unknown): data is LedgerRequest {
  if (typeof data !== 'object' || data === null) return false;
  const type = (data as { type?: unknown }).type;
  return type === 'import-ledger' || type === 'read-workbook' || type === 'import-excel' || type === 'abort-import';
}

/** Zwraca obsługę komunikatów `LedgerRequest`; odpowiedzi trafiają do `post`. */
export function createLedgerImportHandler(post: (message: LedgerResponse) => void): (request: LedgerRequest) => void {
  const running = new Map<number, { aborted: boolean }>();
  return (request) => {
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
          post(request.type === 'read-workbook' ? previewWorkbook(id, bytes) : excelLedger(request, bytes));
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
        },
      });
    });
  };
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
function excelLedger(request: Extract<LedgerRequest, { type: 'import-excel' }>, bytes: Uint8Array): LedgerResponse {
  const { id, file, profile, period } = request;
  const result = importExcel(bytes, { fileName: file.name, profile });
  if (!result.ok) return { type: 'excel-failed', id, error: result.error };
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
  return { type: 'ledger-imported', id, ledger: { ...summary, report, skippedRows: ledger.skippedRows } };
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
