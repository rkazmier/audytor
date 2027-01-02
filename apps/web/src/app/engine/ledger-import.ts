/**
 * Wczytanie ksiąg JPK w Web Workerze (SPEC-001, AC-5, AC-9 – AC-11).
 * Import i kontrola to funkcje silnika; tu tylko czytamy plik w kawałkach, zgłaszamy postęp
 * i obsługujemy przerwanie. Odpowiedź zawiera podsumowanie zamiast całych ksiąg.
 */
import {
  controlLedger,
  importJpk,
  type JpkImportError,
  type LedgerControlReport,
  type LedgerHeader,
  type SourceFile,
} from '@audytor/engine';

/** Część `File` potrzebna do odczytu; `File` i `Blob` z nazwą ją spełniają. */
export interface LedgerFile {
  readonly name: string;
  readonly size: number;
  stream(): ReadableStream<Uint8Array>;
}

export type LedgerRequest =
  | { readonly type: 'import-ledger'; readonly id: number; readonly file: LedgerFile }
  | { readonly type: 'abort-import'; readonly id: number };

export interface LedgerSummary {
  readonly source: SourceFile;
  readonly header: LedgerHeader;
  readonly entryCount: number;
  readonly lineRecords: number;
  readonly report: LedgerControlReport;
}

export type LedgerResponse =
  | { readonly type: 'import-progress'; readonly id: number; readonly bytesRead: number; readonly totalBytes: number | null }
  | { readonly type: 'ledger-imported'; readonly id: number; readonly ledger: LedgerSummary }
  | { readonly type: 'import-failed'; readonly id: number; readonly error: JpkImportError };

export function isLedgerRequest(data: unknown): data is LedgerRequest {
  if (typeof data !== 'object' || data === null) return false;
  const type = (data as { type?: unknown }).type;
  return type === 'import-ledger' || type === 'abort-import';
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
          report: controlLedger(ledger),
        },
      });
    });
  };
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
