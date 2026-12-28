/**
 * Strumieniowy import JPK_KR (1) 1-0 i JPK_KR_PD (1) 1-1 (SPEC-001, AC-3, AC-4, AC-5).
 * Plik jest czytany w kawałkach: liczymy SHA-256, zgłaszamy postęp i można przerwać odczyt.
 * Rodzaj i wersję pliku rozpoznajemy po przestrzeni nazw korzenia i potwierdzamy nagłówkiem.
 */
import { SaxesParser, type SaxesTagNS } from 'saxes';
import { createSha256 } from '../core/hash';
import { documentNumberKey, normalizeNip, type Nip } from '../core/identifiers';
import { parseDate, type IsoDate } from '../core/date';
import { parseAmount, toGr, type Gr } from '../core/money';
import { err, ok, type Result } from '../core/result';
import type { AccountBalance, EntryLine, JournalEntry, SourceFile } from '../core/types';

export const JPK_KR_NAMESPACE = 'http://jpk.mf.gov.pl/wzor/2016/03/09/03091/';
export const JPK_KR_SYSTEM_CODE = 'JPK_KR (1)';
export const JPK_KR_SCHEMA_VERSION = '1-0';
export const JPK_KR_PD_NAMESPACE = 'http://jpk.mf.gov.pl/wzor/2024/09/04/09041/';
export const JPK_KR_PD_SYSTEM_CODE = 'JPK_KR_PD (1)';
export const JPK_KR_PD_SCHEMA_VERSION = '1-1';

export type JpkKind = 'jpk-kr' | 'jpk-kr-pd';

interface JpkFormat {
  readonly kind: JpkKind;
  readonly namespace: string;
  readonly formCode: string;
  readonly systemCode: string;
  readonly schemaVersion: string;
}

const FORMATS: readonly JpkFormat[] = [
  {
    kind: 'jpk-kr',
    namespace: JPK_KR_NAMESPACE,
    formCode: 'JPK_KR',
    systemCode: JPK_KR_SYSTEM_CODE,
    schemaVersion: JPK_KR_SCHEMA_VERSION,
  },
  {
    kind: 'jpk-kr-pd',
    namespace: JPK_KR_PD_NAMESPACE,
    formCode: 'JPK_KR_PD',
    systemCode: JPK_KR_PD_SYSTEM_CODE,
    schemaVersion: JPK_KR_PD_SCHEMA_VERSION,
  },
];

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
 * - `wrong-format`: to nie jest plik JPK_KR ani JPK_KR_PD (np. PDF, Excel, inny XML),
 * - `unsupported-version`: księgi JPK, ale inny wariant lub wersja schemy niż obsługiwane
 *   (albo format, którego dana funkcja nie przyjmuje),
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

/** Importuje JPK_KR albo JPK_KR_PD z kawałków pliku (np. `File.stream()`). Błąd jest wynikiem, nie wyjątkiem. */
export function importJpk(
  chunks: AsyncIterable<Uint8Array>,
  options: ImportOptions,
): Promise<Result<Ledger, JpkImportError>> {
  return importLedger(chunks, options, ['jpk-kr', 'jpk-kr-pd']);
}

/** Importuje wyłącznie JPK_KR (1) 1-0. */
export function importJpkKr(
  chunks: AsyncIterable<Uint8Array>,
  options: ImportOptions,
): Promise<Result<Ledger, JpkImportError>> {
  return importLedger(chunks, options, ['jpk-kr']);
}

/** Importuje wyłącznie JPK_KR_PD (1) 1-1. */
export function importJpkKrPd(
  chunks: AsyncIterable<Uint8Array>,
  options: ImportOptions,
): Promise<Result<Ledger, JpkImportError>> {
  return importLedger(chunks, options, ['jpk-kr-pd']);
}

async function importLedger(
  chunks: AsyncIterable<Uint8Array>,
  options: ImportOptions,
  accepted: readonly JpkKind[],
): Promise<Result<Ledger, JpkImportError>> {
  const hash = createSha256();
  const reader = new JpkReader(accepted);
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
    return ok(reader.finish(options.fileName, sha256));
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
const KR_RECORDS = new Set(['Naglowek', 'Podmiot1', 'ZOiS', 'Dziennik', 'KontoZapis', 'DziennikCtrl', 'KontoZapisCtrl']);
/** Rekordy JPK_KR_PD pod korzeniem; warianty `ZOiS1`…`ZOiSn` leżą w `ZOiS`, a `KontoZapis` w `Dziennik`. */
const PD_RECORDS = new Set(['Naglowek', 'Podmiot1', 'Kontrahent', 'Dziennik', 'Ctrl']);
const ANY_RECORDS = new Set([...KR_RECORDS, ...PD_RECORDS]);
const ZOIS_VARIANT = /^ZOiS\d+$/;
const XML_DECIMAL = /^(-?\d+)(?:\.(\d+))?$/;
const XML_DATE = /^\d{4}-\d{2}-\d{2}$/;
const XML_INTEGER = /^\d+$/;

type Fields = Map<string, string>;

interface EntryBuilder {
  readonly entry: Omit<JournalEntry, 'lines'>;
  readonly lines: EntryLine[];
}

interface OpenRecord {
  readonly name: string;
  readonly depth: number;
  readonly fields: Fields;
  /** Wiersze zagnieżdżonych `KontoZapis` (JPK_KR_PD). */
  readonly lines: EntryLine[];
}

/** Kontrahent z JPK_KR_PD; `null`, gdy ten sam kod ma w pliku różne dane. */
type Counterparty = { readonly country: string | null; readonly taxId: string | null } | null;

class JpkReader {
  private readonly parser = new SaxesParser({ xmlns: true, position: true });
  private readonly decoder = new TextDecoderImpl('utf-8', { fatal: true });
  private readonly path: string[] = [];
  private looksLikeXml = false;
  private rootSeen = false;
  private rootUri = '';
  private formAttributes = { systemCode: '', schemaVersion: '' };
  private format: JpkFormat | null = null;
  private readonly records: OpenRecord[] = [];
  private readonly counterparties = new Map<string, Counterparty>();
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

  constructor(private readonly accepted: readonly JpkKind[]) {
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

  finish(name: string, sha256: string): Ledger {
    this.parser.write(this.decode(undefined, false));
    this.parser.close();
    if (this.header === null || this.format === null) {
      throw new Failure({ code: 'wrong-format', detail: 'Brak nagłówka JPK.' });
    }
    const source: SourceFile = { name, sha256, kind: this.format.kind };
    return {
      source,
      header: this.header,
      accounts: this.accounts,
      entries: this.entries.map(({ entry, lines }) => ({ ...this.withCounterparty(entry), lines })),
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
    this.path.push(tag.local);
    const depth = this.path.length;
    if (depth === 1) {
      if (tag.local !== 'JPK') throw new Failure({ code: 'wrong-format', detail: `Korzeń <${tag.name}>.` });
      this.rootSeen = true;
      this.rootUri = tag.uri;
    } else if (this.startsRecord(tag.local, depth)) {
      if (this.header === null && tag.local !== 'Naglowek') {
        throw new Failure({ code: 'wrong-format', detail: 'Brak nagłówka JPK na początku pliku.' });
      }
      this.records.push({ name: tag.local, depth, fields: new Map(), lines: [] });
    } else if (tag.local === 'KodFormularza' && this.records.at(-1)?.name === 'Naglowek') {
      this.formAttributes = {
        systemCode: tag.attributes['kodSystemowy']?.value ?? '',
        schemaVersion: tag.attributes['wersjaSchemy']?.value ?? '',
      };
    }
  }

  private startsRecord(local: string, depth: number): boolean {
    if (depth === 2) {
      const kind = this.format?.kind;
      return (kind === 'jpk-kr' ? KR_RECORDS : kind === 'jpk-kr-pd' ? PD_RECORDS : ANY_RECORDS).has(local);
    }
    if (depth !== 3 || this.format?.kind !== 'jpk-kr-pd') return false;
    const parent = this.path[1];
    return (parent === 'ZOiS' && ZOIS_VARIANT.test(local)) || (parent === 'Dziennik' && local === 'KontoZapis');
  }

  private close(tag: SaxesTagNS): void {
    const depth = this.path.length;
    this.path.pop();
    const record = this.records.at(-1);
    if (record === undefined) return;
    if (depth === record.depth) {
      this.records.pop();
      this.store(record, this.records.at(-1));
    } else {
      record.fields.set(tag.local, this.text.trim());
    }
    this.text = '';
  }

  private store(record: OpenRecord, parent: OpenRecord | undefined): void {
    const f = record.fields;
    if (ZOIS_VARIANT.test(record.name)) {
      this.accounts.push(this.readPdAccount(f));
      return;
    }
    switch (record.name) {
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
      case 'Kontrahent':
        this.addCounterparty(f);
        break;
      case 'Dziennik':
        if (this.format?.kind === 'jpk-kr-pd') this.addPdEntry(f, record.lines);
        else this.addEntry(f);
        break;
      case 'KontoZapis':
        if (parent) parent.lines.push(...this.readPdLines(f));
        else this.addLines(f);
        break;
      case 'Ctrl':
        this.control = {
          journalCount: this.integer(f, 'C_1'),
          journalAmountSum: this.amount(f, 'C_2'),
          lineCount: this.integer(f, 'C_3'),
          debitSum: this.amount(f, 'C_4'),
          creditSum: this.amount(f, 'C_5'),
        };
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
    const format = FORMATS.find((candidate) => candidate.namespace === this.rootUri);
    if (
      format === undefined ||
      !this.accepted.includes(format.kind) ||
      formCode !== format.formCode ||
      systemCode !== format.systemCode ||
      schemaVersion !== format.schemaVersion
    ) {
      throw new Failure({ code: 'unsupported-version', found: `${systemCode || formCode} ${schemaVersion}`.trim() });
    }
    this.format = format;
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

  /** `ZOiS1`…`ZOiSn` różnią się tylko znacznikami `S_12_x`; kwoty mają ten sam układ. */
  private readPdAccount(f: Fields): AccountBalance {
    return {
      account: this.required(f, 'S_1'),
      openingDebit: this.amount(f, 'S_4'),
      openingCredit: this.amount(f, 'S_5'),
      turnoverDebit: this.amount(f, 'S_6'),
      turnoverCredit: this.amount(f, 'S_7'),
      closingDebit: this.amount(f, 'S_10'),
      closingCredit: this.amount(f, 'S_11'),
    };
  }

  private addCounterparty(f: Fields): void {
    const code = this.required(f, 'T_1');
    const party = { country: f.get('T_2') || null, taxId: f.get('T_3') || null };
    if (!this.counterparties.has(code)) {
      this.counterparties.set(code, party);
      return;
    }
    // Ten sam kod z innymi danymi: nie zgadujemy, które są właściwe.
    const known = this.counterparties.get(code);
    if (known?.country !== party.country || known.taxId !== party.taxId) this.counterparties.set(code, null);
  }

  /** NIP i numer podatkowy kontrahenta z węzła `Kontrahent`; nieznany kod zostawia `null`. */
  private withCounterparty(entry: Omit<JournalEntry, 'lines'>): Omit<JournalEntry, 'lines'> {
    const party = entry.counterparty === null ? null : this.counterparties.get(entry.counterparty);
    if (!party?.taxId) return entry;
    let counterpartyNip: Nip | null = null;
    if (party.country === null || party.country === 'PL') {
      const nip = normalizeNip(party.taxId);
      counterpartyNip = nip.ok ? nip.value.nip : null;
    }
    return { ...entry, counterpartyNip, counterpartyTaxId: party.taxId };
  }

  private addPdEntry(f: Fields, lines: EntryLine[]): void {
    const documentNo = this.required(f, 'D_4');
    this.entries.push({
      entry: {
        journalNo: this.required(f, 'D_1'),
        documentNo,
        documentNoKey: documentNumberKey(documentNo),
        documentKind: f.get('D_5') || null,
        operationDate: this.optionalDate(f, 'D_6'),
        documentDate: this.optionalDate(f, 'D_7'),
        bookingDate: this.date(f, 'D_8'),
        counterparty: f.get('D_3') || null,
        counterpartyNip: null,
        counterpartyTaxId: null,
        ksefNumber: f.get('D_12') || null,
        description: f.get('D_10') ?? '',
        amount: this.amount(f, 'D_11'),
      },
      lines,
    });
  }

  /** `KontoZapis` JPK_KR_PD: jedno konto (`Z_3`), kwota Winien (`Z_4`) i/lub Ma (`Z_7`). */
  private readPdLines(f: Fields): EntryLine[] {
    this.lineRecords += 1;
    const account = this.required(f, 'Z_3');
    const lines: EntryLine[] = [];
    const sides = [
      ['Z_4', 'Z_5', 'Z_6'],
      ['Z_7', 'Z_8', 'Z_9'],
    ] as const;
    for (const [amountName, foreignName, currencyName] of sides) {
      if (!f.has(amountName)) {
        if (f.has(foreignName) || f.has(currencyName)) this.fail(amountName, null);
        continue;
      }
      const amount = this.amount(f, amountName);
      const zero = toGr(0);
      lines.push({
        account,
        debit: amountName === 'Z_4' ? amount : zero,
        credit: amountName === 'Z_7' ? amount : zero,
        currency: f.get(currencyName) || null,
        foreignAmount: f.has(foreignName) ? this.amount(f, foreignName) : null,
      });
    }
    return lines.length > 0 ? lines : this.fail('Z_4', null);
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
        counterpartyTaxId: null,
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
