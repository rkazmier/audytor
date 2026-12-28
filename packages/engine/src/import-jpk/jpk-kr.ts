/**
 * Strumieniowy import JPK_KR (1), wersja schemy 1-0 (SPEC-001, AC-3, AC-5).
 * Plik jest czytany w kawałkach: liczymy SHA-256, zgłaszamy postęp i można przerwać odczyt.
 */
import { SaxesParser, type SaxesTagNS } from 'saxes';
import { createSha256 } from '../core/hash';
import { documentNumberKey } from '../core/identifiers';
import { parseDate, type IsoDate } from '../core/date';
import { parseAmount, toGr, type Gr } from '../core/money';
import { err, ok, type Result } from '../core/result';
import type { AccountBalance, EntryLine, JournalEntry, SourceFile } from '../core/types';

export const JPK_KR_NAMESPACE = 'http://jpk.mf.gov.pl/wzor/2016/03/09/03091/';
export const JPK_KR_SYSTEM_CODE = 'JPK_KR (1)';
export const JPK_KR_SCHEMA_VERSION = '1-0';

export interface ImportProgress {
  readonly bytesRead: number;
  readonly totalBytes: number | null;
}

export interface ImportOptions {
  readonly fileName: string;
  /** Rozmiar pliku, jeśli znany; służy tylko do pokazania postępu. */
  readonly totalBytes?: number;
  /** Np. `AbortSignal`; sprawdzany przed każdym kawałkiem. */
  readonly signal?: { readonly aborted: boolean };
  readonly onProgress?: (progress: ImportProgress) => void;
}

/**
 * Każdy rodzaj błędu ma osobny komunikat w interfejsie (AC-5).
 * - `wrong-format`: to nie jest plik JPK_KR (np. PDF, Excel, inny XML),
 * - `unsupported-version`: JPK, ale inny wariant lub wersja schemy niż JPK_KR (1) 1-0,
 * - `malformed-xml`: uszkodzony XML albo niepoprawne UTF-8,
 * - `invalid-value`: pole ma wartość nieczytelną (kwota, data) albo go brak,
 * - `aborted`: odczyt przerwany przez użytkownika.
 */
export type JpkImportError =
  | { readonly code: 'wrong-format'; readonly detail: string }
  | { readonly code: 'unsupported-version'; readonly found: string }
  | { readonly code: 'malformed-xml'; readonly line: number; readonly column: number; readonly detail: string }
  | { readonly code: 'invalid-value'; readonly element: string; readonly value: string | null; readonly line: number }
  | { readonly code: 'aborted' };

export interface LedgerHeader {
  readonly systemCode: string;
  readonly schemaVersion: string;
  readonly periodStart: IsoDate;
  readonly periodEnd: IsoDate;
  readonly currency: string;
  readonly entityName: string | null;
  readonly entityNip: string | null;
}

/** Sumy kontrolne zapisane w pliku (`DziennikCtrl`, `KontoZapisCtrl`); `null`, gdy ich brak. */
export interface LedgerControl {
  readonly journalCount: number | null;
  readonly journalAmountSum: Gr | null;
  readonly lineCount: number | null;
  readonly debitSum: Gr | null;
  readonly creditSum: Gr | null;
}

/** Wiersz `KontoZapis`, którego `NrZapisu` nie ma w dzienniku. */
export interface UnassignedLine {
  readonly journalNo: string;
  readonly line: EntryLine;
}

export interface Ledger {
  readonly source: SourceFile;
  readonly header: LedgerHeader;
  readonly accounts: readonly AccountBalance[];
  readonly entries: readonly JournalEntry[];
  readonly unassignedLines: readonly UnassignedLine[];
  /** Liczba elementów `KontoZapis` w pliku. */
  readonly lineRecords: number;
  readonly control: LedgerControl;
}

/** Importuje JPK_KR z kawałków pliku (np. `File.stream()`). Błąd jest wynikiem, nie wyjątkiem. */
export async function importJpkKr(
  chunks: AsyncIterable<Uint8Array>,
  options: ImportOptions,
): Promise<Result<Ledger, JpkImportError>> {
  const hash = createSha256();
  const reader = new JpkKrReader();
  const totalBytes = options.totalBytes ?? null;
  let bytesRead = 0;
  try {
    for await (const chunk of chunks) {
      if (options.signal?.aborted) return err({ code: 'aborted' });
      hash.update(chunk);
      bytesRead += chunk.byteLength;
      reader.write(chunk);
      options.onProgress?.({ bytesRead, totalBytes });
    }
    if (options.signal?.aborted) return err({ code: 'aborted' });
    const sha256 = hash.digestHex();
    return ok(reader.finish({ name: options.fileName, sha256, kind: 'jpk-kr' }));
  } catch (error) {
    if (error instanceof Failure) return err(error.error);
    throw error;
  }
}

class Failure {
  constructor(readonly error: JpkImportError) {}
}

interface Utf8Decoder {
  decode(input?: Uint8Array, options?: { stream: boolean }): string;
}
type DecoderConstructor = new (label: 'utf-8', options: { fatal: boolean }) => Utf8Decoder;
/** `TextDecoder` jest w przeglądarce, Web Workerze i Node; silnik nie ładuje bibliotek DOM. */
const TextDecoderImpl = (globalThis as unknown as { TextDecoder: DecoderConstructor }).TextDecoder;

/** Elementy pod korzeniem `JPK`, z których czytamy dane. */
const RECORDS = new Set(['Naglowek', 'Podmiot1', 'ZOiS', 'Dziennik', 'KontoZapis', 'DziennikCtrl', 'KontoZapisCtrl']);
const XML_DECIMAL = /^(-?\d+)(?:\.(\d+))?$/;
const XML_DATE = /^\d{4}-\d{2}-\d{2}$/;
const XML_INTEGER = /^\d+$/;

type Fields = Map<string, string>;

interface EntryBuilder {
  readonly entry: Omit<JournalEntry, 'lines'>;
  readonly lines: EntryLine[];
}

class JpkKrReader {
  private readonly parser = new SaxesParser({ xmlns: true, position: true });
  private readonly decoder = new TextDecoderImpl('utf-8', { fatal: true });
  private depth = 0;
  private looksLikeXml = false;
  private rootSeen = false;
  private rootUri = '';
  private formAttributes = { systemCode: '', schemaVersion: '' };
  private record: { name: string; fields: Fields } | null = null;
  private text = '';
  private header: LedgerHeader | null = null;
  private readonly accounts: AccountBalance[] = [];
  private readonly entries: EntryBuilder[] = [];
  private readonly byJournalNo = new Map<string, EntryBuilder>();
  private readonly unassigned: UnassignedLine[] = [];
  private lineRecords = 0;
  private control: LedgerControl = {
    journalCount: null,
    journalAmountSum: null,
    lineCount: null,
    debitSum: null,
    creditSum: null,
  };

  constructor() {
    this.parser.on('error', (error) => {
      if (!this.rootSeen) throw new Failure({ code: 'wrong-format', detail: error.message });
      throw new Failure({
        code: 'malformed-xml',
        line: this.parser.line,
        column: this.parser.column,
        detail: error.message,
      });
    });
    this.parser.on('opentag', (tag) => this.open(tag));
    this.parser.on('closetag', (tag) => this.close(tag));
    this.parser.on('text', (text) => (this.text += text));
    this.parser.on('cdata', (text) => (this.text += text));
  }

  write(chunk: Uint8Array): void {
    if (!this.looksLikeXml && chunk.length > 0) {
      // Plik XML (z BOM UTF-8 lub bez) zaczyna się od `<`; inny plik (PDF, Excel) to zły format.
      const first = chunk[0] === 0xef && chunk[1] === 0xbb && chunk[2] === 0xbf ? chunk[3] : chunk[0];
      if (first !== 0x3c) throw new Failure({ code: 'wrong-format', detail: 'Plik nie jest dokumentem XML.' });
      this.looksLikeXml = true;
    }
    this.parser.write(this.decode(chunk, true));
  }

  finish(source: SourceFile): Ledger {
    this.parser.write(this.decode(undefined, false));
    this.parser.close();
    if (this.header === null) throw new Failure({ code: 'wrong-format', detail: 'Brak nagłówka JPK.' });
    return {
      source,
      header: this.header,
      accounts: this.accounts,
      entries: this.entries.map(({ entry, lines }) => ({ ...entry, lines })),
      unassignedLines: this.unassigned,
      lineRecords: this.lineRecords,
      control: this.control,
    };
  }

  private decode(chunk: Uint8Array | undefined, stream: boolean): string {
    try {
      return this.decoder.decode(chunk, { stream });
    } catch {
      const { line, column } = this.parser;
      throw new Failure({ code: 'malformed-xml', line, column, detail: 'Niepoprawne UTF-8.' });
    }
  }

  private open(tag: SaxesTagNS): void {
    this.text = '';
    this.depth += 1;
    if (this.depth === 1) {
      if (tag.local !== 'JPK') throw new Failure({ code: 'wrong-format', detail: `Korzeń <${tag.name}>.` });
      this.rootSeen = true;
      this.rootUri = tag.uri;
    } else if (this.depth === 2 && RECORDS.has(tag.local)) {
      if (this.header === null && tag.local !== 'Naglowek') {
        throw new Failure({ code: 'wrong-format', detail: 'Brak nagłówka JPK na początku pliku.' });
      }
      this.record = { name: tag.local, fields: new Map() };
    } else if (tag.local === 'KodFormularza' && this.record?.name === 'Naglowek') {
      this.formAttributes = {
        systemCode: tag.attributes['kodSystemowy']?.value ?? '',
        schemaVersion: tag.attributes['wersjaSchemy']?.value ?? '',
      };
    }
  }

  private close(tag: SaxesTagNS): void {
    this.depth -= 1;
    const record = this.record;
    if (record === null) return;
    if (this.depth > 1) {
      record.fields.set(tag.local, this.text.trim());
    } else if (this.depth === 1) {
      this.record = null;
      this.store(record.name, record.fields);
    }
    this.text = '';
  }

  private store(name: string, f: Fields): void {
    switch (name) {
      case 'Naglowek':
        this.header = this.readHeader(f);
        break;
      case 'Podmiot1':
        // `open` gwarantuje, że nagłówek jest już odczytany.
        this.header = { ...this.header!, entityName: f.get('PelnaNazwa') || null, entityNip: f.get('NIP') || null };
        break;
      case 'ZOiS':
        this.accounts.push(this.readAccount(f));
        break;
      case 'Dziennik':
        this.addEntry(f);
        break;
      case 'KontoZapis':
        this.addLines(f);
        break;
      case 'DziennikCtrl':
        this.control = {
          ...this.control,
          journalCount: this.integer(f, 'LiczbaWierszyDziennika'),
          journalAmountSum: this.amount(f, 'SumaKwotOperacji'),
        };
        break;
      case 'KontoZapisCtrl':
        this.control = {
          ...this.control,
          lineCount: this.integer(f, 'LiczbaWierszyKontoZapisj'),
          debitSum: this.amount(f, 'SumaWinien'),
          creditSum: this.amount(f, 'SumaMa'),
        };
        break;
    }
  }

  private readHeader(f: Fields): LedgerHeader {
    const formCode = f.get('KodFormularza') ?? '';
    if (!formCode.startsWith('JPK_KR')) {
      throw new Failure({ code: 'wrong-format', detail: `KodFormularza ${formCode || '(brak)'}.` });
    }
    const { systemCode, schemaVersion } = this.formAttributes;
    if (
      formCode !== 'JPK_KR' ||
      systemCode !== JPK_KR_SYSTEM_CODE ||
      schemaVersion !== JPK_KR_SCHEMA_VERSION ||
      this.rootUri !== JPK_KR_NAMESPACE
    ) {
      throw new Failure({ code: 'unsupported-version', found: `${systemCode || formCode} ${schemaVersion}`.trim() });
    }
    return {
      systemCode,
      schemaVersion,
      periodStart: this.date(f, 'DataOd'),
      periodEnd: this.date(f, 'DataDo'),
      currency: this.required(f, 'DomyslnyKodWaluty'),
      entityName: null,
      entityNip: null,
    };
  }

  private readAccount(f: Fields): AccountBalance {
    return {
      account: this.required(f, 'KodKonta'),
      openingDebit: this.amount(f, 'BilansOtwarciaWinien'),
      openingCredit: this.amount(f, 'BilansOtwarciaMa'),
      turnoverDebit: this.amount(f, 'ObrotyWinien'),
      turnoverCredit: this.amount(f, 'ObrotyMa'),
      closingDebit: this.amount(f, 'SaldoWinien'),
      closingCredit: this.amount(f, 'SaldoMa'),
    };
  }

  private addEntry(f: Fields): void {
    const journalNo = this.required(f, 'NrZapisuDziennika');
    const documentNo = this.required(f, 'NrDowoduKsiegowego');
    const builder: EntryBuilder = {
      entry: {
        journalNo,
        documentNo,
        documentNoKey: documentNumberKey(documentNo),
        documentKind: f.get('RodzajDowodu') || null,
        operationDate: this.optionalDate(f, 'DataOperacji'),
        documentDate: this.optionalDate(f, 'DataDowodu'),
        bookingDate: this.date(f, 'DataKsiegowania'),
        counterparty: null,
        counterpartyNip: null,
        ksefNumber: null,
        description: f.get('OpisOperacji') ?? '',
        amount: this.amount(f, 'DziennikKwotaOperacji'),
      },
      lines: [],
    };
    this.entries.push(builder);
    // Powtórzony numer zapisu wykrywa kontrola ksiąg; wiersze trafiają do pierwszego wystąpienia.
    if (!this.byJournalNo.has(journalNo)) this.byJournalNo.set(journalNo, builder);
  }

  /** `KontoZapis` ma stronę Winien, Ma albo obie; konto `null` oznacza brak strony. */
  private addLines(f: Fields): void {
    this.lineRecords += 1;
    const journalNo = this.required(f, 'NrZapisu');
    const lines: EntryLine[] = [];
    for (const side of ['Winien', 'Ma'] as const) {
      const account = f.get(`KodKonta${side}`);
      const amount = this.amount(f, `Kwota${side}`);
      if (account === undefined || account === '' || account === 'null') {
        if (amount !== 0) this.fail(`KodKonta${side}`, account ?? null);
        continue;
      }
      const zero = toGr(0);
      lines.push({
        account,
        debit: side === 'Winien' ? amount : zero,
        credit: side === 'Ma' ? amount : zero,
        currency: f.get(`KodWaluty${side}`) || null,
        foreignAmount: f.has(`Kwota${side}Waluta`) ? this.amount(f, `Kwota${side}Waluta`) : null,
      });
    }
    if (lines.length === 0) this.fail('KodKontaWinien', f.get('KodKontaWinien') ?? null);
    const builder = this.byJournalNo.get(journalNo);
    for (const line of lines) {
      if (builder) builder.lines.push(line);
      else this.unassigned.push({ journalNo, line });
    }
  }

  private fail(element: string, value: string | null): never {
    throw new Failure({ code: 'invalid-value', element, value, line: this.parser.line });
  }

  private required(f: Fields, name: string): string {
    const value = f.get(name);
    return value ? value : this.fail(name, value ?? null);
  }

  private amount(f: Fields, name: string): Gr {
    const value = this.required(f, name);
    const match = XML_DECIMAL.exec(value);
    // xsd:decimal: kropka dziesiętna, bez separatorów tysięcy; końcowe zera nie zmieniają kwoty.
    const fraction = match?.[2]?.replace(/0+$/, '') ?? '';
    if (!match || fraction.length > 2) return this.fail(name, value);
    const parsed = parseAmount(`${match[1]}.${fraction.padEnd(2, '0')}`);
    return parsed.ok ? parsed.value : this.fail(name, value);
  }

  private integer(f: Fields, name: string): number {
    const value = this.required(f, name);
    return XML_INTEGER.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : this.fail(name, value);
  }

  private date(f: Fields, name: string): IsoDate {
    const value = this.required(f, name);
    const parsed = XML_DATE.test(value) ? parseDate(value) : null;
    return parsed?.ok ? parsed.value : this.fail(name, value);
  }

  private optionalDate(f: Fields, name: string): IsoDate | null {
    return f.get(name) ? this.date(f, name) : null;
  }
}
