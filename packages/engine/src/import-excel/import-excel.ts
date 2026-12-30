/**
 * Import ksiąg z Excela według potwierdzonego profilu mapowania (SPEC-001, AC-6, AC-7).
 * Tytuły, nagłówki, sumy i puste wiersze są pomijane z podaniem powodu. Wiersz danych z nieczytelną
 * wartością to błąd: nie zgadujemy i nie pomijamy go po cichu.
 */
import { sha256Hex } from '../core/hash';
import { documentNumberKey, normalizeNip } from '../core/identifiers';
import { parseDate, type IsoDate } from '../core/date';
import { parseAmount, toGr, type Gr } from '../core/money';
import { err, ok, type Result } from '../core/result';
import type { EntryLine, JournalEntry, SourceFile } from '../core/types';
import { missingFields, type ColumnSource, type ExcelField, type MappingProfile } from './mapping';
import { columnIndex, readWorkbook, type CellValue, type SheetRow, type WorkbookError } from './xlsx';

export type SkipReason = 'title' | 'header' | 'empty' | 'total';

export interface SkippedRow {
  readonly row: number;
  readonly reason: SkipReason;
  /** Niepuste komórki wiersza, do pokazania biegłemu. */
  readonly text: string;
}

export interface ExcelLedger {
  readonly source: SourceFile;
  readonly profile: MappingProfile;
  /** `amount` jest `null`: arkusz nie podaje kwoty operacji z dziennika. */
  readonly entries: readonly JournalEntry[];
  /** Numery wierszy arkusza każdego zapisu, w kolejności `entries`: źródło wartości. */
  readonly entryRows: readonly (readonly number[])[];
  /** Liczba wierszy danych. */
  readonly lineRecords: number;
  readonly skippedRows: readonly SkippedRow[];
}

export type ExcelImportError =
  | WorkbookError
  | { readonly code: 'missing-sheet'; readonly sheet: string }
  | { readonly code: 'missing-field'; readonly field: ExcelField }
  | {
      readonly code: 'header-mismatch';
      readonly field: ExcelField;
      readonly column: string;
      readonly expected: string;
      readonly found: string;
    }
  | {
      readonly code: 'invalid-value';
      readonly row: number;
      readonly column: string | null;
      readonly field: ExcelField;
      readonly value: string | null;
    }
  | { readonly code: 'inconsistent-entry'; readonly row: number; readonly journalNo: string; readonly field: string };

export interface ExcelImportOptions {
  readonly fileName: string;
  readonly profile: MappingProfile;
}

/** Wiersz sumy: zaczyna się od „Razem”, „Suma”, „Ogółem” itp. i nie ma numeru zapisu ani dowodu. */
const TOTAL = /^(razem|suma|ogółem|ogolem|łącznie|lacznie|total)(?=$|[\s:|])/iu;

class Failure {
  constructor(readonly error: ExcelImportError) {}
}

export function importExcel(bytes: Uint8Array, options: ExcelImportOptions): Result<ExcelLedger, ExcelImportError> {
  const { profile } = options;
  const workbook = readWorkbook(bytes);
  if (!workbook.ok) return workbook;
  const sheet = workbook.value.find((candidate) => candidate.name === profile.sheet);
  if (sheet === undefined) return err({ code: 'missing-sheet', sheet: profile.sheet });
  const [missing] = missingFields(profile);
  if (missing !== undefined) return err({ code: 'missing-field', field: missing });
  const header = sheet.rows.find((row) => row.row === profile.headerRow);
  for (const [field, source] of Object.entries(profile.columns) as [ExcelField, ColumnSource][]) {
    const found = String(header?.cells[columnIndex(source.column)] ?? '').trim();
    if (found !== source.header.trim()) {
      return err({ code: 'header-mismatch', field, column: source.column, expected: source.header, found });
    }
  }
  const headerText = header ? rowText(header) : '';
  const skippedRows: SkippedRow[] = [];
  const builder = new LedgerBuilder();
  try {
    for (const row of sheet.rows) {
      const text = rowText(row);
      const reader = new RowReader(row, profile);
      let reason: SkipReason | null = null;
      if (text === '') reason = 'empty';
      else if (row.row < profile.headerRow) reason = 'title';
      else if (row.row === profile.headerRow || text === headerText) reason = 'header';
      else if (reader.text('journalNo') === null && reader.text('documentNo') === null && TOTAL.test(text)) {
        reason = 'total';
      }
      if (reason === null) builder.add(reader);
      else skippedRows.push({ row: row.row, reason, text });
    }
  } catch (error) {
    if (error instanceof Failure) return err(error.error);
    throw error;
  }
  return ok({
    source: { name: options.fileName, sha256: sha256Hex(bytes), kind: 'excel' },
    profile,
    entries: builder.entries.map(({ entry, lines }) => ({ ...entry, lines })),
    entryRows: builder.entries.map(({ rows }) => rows),
    lineRecords: builder.lineRecords,
    skippedRows,
  });
}

function cellText(cell: CellValue | undefined): string {
  return cell === null || cell === undefined ? '' : String(cell).trim();
}

function rowText(row: SheetRow): string {
  return row.cells.map(cellText).filter((text) => text !== '').join(' | ');
}

/** Wartości pól jednego wiersza danych. */
class RowReader {
  constructor(
    private readonly row: SheetRow,
    private readonly profile: MappingProfile,
  ) {}

  get rowNo(): number {
    return this.row.row;
  }

  mapped(field: ExcelField): boolean {
    return this.profile.columns[field] !== undefined;
  }

  /** Surowa wartość komórki albo wskazana część jej tekstu; pusta wartość to `null`. */
  raw(field: ExcelField): CellValue {
    const source = this.profile.columns[field];
    if (source === undefined) return null;
    const cell = this.row.cells[columnIndex(source.column)] ?? null;
    if (source.part === undefined) return typeof cell === 'string' && cell.trim() === '' ? null : cell;
    const piece = cellText(cell).split(source.part.separator)[source.part.index]?.trim() ?? '';
    return piece === '' ? null : piece;
  }

  text(field: ExcelField): string | null {
    const value = this.raw(field);
    return value === null ? null : cellText(value);
  }

  required(field: ExcelField): string {
    return this.text(field) ?? this.fail(field);
  }

  date(field: ExcelField): IsoDate | null {
    const value = this.raw(field);
    if (value === null) return null;
    const parsed = typeof value === 'boolean' ? null : parseDate(value);
    return parsed?.ok ? parsed.value : this.fail(field);
  }

  amount(field: ExcelField): Gr | null {
    const value = this.raw(field);
    if (value === null) return null;
    const parsed = typeof value === 'boolean' ? null : parseAmount(value);
    return parsed?.ok ? parsed.value : this.fail(field);
  }

  fail(field: ExcelField): never {
    const column = this.profile.columns[field]?.column ?? null;
    const value = this.raw(field);
    throw new Failure({
      code: 'invalid-value',
      row: this.row.row,
      column,
      field,
      value: value === null ? null : String(value),
    });
  }
}

interface EntryBuilder {
  readonly entry: Omit<JournalEntry, 'lines'>;
  readonly lines: EntryLine[];
  readonly rows: number[];
}

/** Wiersze z tym samym numerem zapisu tworzą jeden zapis; dane nagłówka zapisu muszą być w nich takie same. */
class LedgerBuilder {
  readonly entries: EntryBuilder[] = [];
  private readonly byJournalNo = new Map<string, EntryBuilder>();
  lineRecords = 0;

  add(r: RowReader): void {
    const entry = this.readEntry(r);
    const lines = this.readLines(r);
    this.lineRecords += 1;
    const known = this.byJournalNo.get(entry.journalNo);
    if (known === undefined) {
      const builder = { entry, lines, rows: [r.rowNo] };
      this.entries.push(builder);
      this.byJournalNo.set(entry.journalNo, builder);
      return;
    }
    for (const key of Object.keys(entry) as (keyof typeof entry)[]) {
      if (known.entry[key] !== entry[key]) {
        throw new Failure({ code: 'inconsistent-entry', row: r.rowNo, journalNo: entry.journalNo, field: key });
      }
    }
    known.lines.push(...lines);
    known.rows.push(r.rowNo);
  }

  private readEntry(r: RowReader): Omit<JournalEntry, 'lines'> {
    const documentNo = r.required('documentNo');
    const taxId = r.text('counterpartyTaxId');
    const nip = taxId === null ? null : normalizeNip(taxId);
    return {
      journalNo: r.required('journalNo'),
      documentNo,
      documentNoKey: documentNumberKey(documentNo),
      documentKind: r.text('documentKind'),
      operationDate: r.date('operationDate'),
      documentDate: r.date('documentDate'),
      bookingDate: r.date('bookingDate') ?? r.fail('bookingDate'),
      counterparty: r.text('counterparty'),
      counterpartyNip: nip?.ok ? nip.value.nip : null,
      counterpartyTaxId: taxId,
      ksefNumber: r.text('ksefNumber'),
      description: r.text('description') ?? '',
      amount: null,
    };
  }

  /** Wiersz daje stronę Winien i/lub Ma (kwota różna od zera); pusta strona to zero, ale nie obie naraz. */
  private readLines(r: RowReader): EntryLine[] {
    const account = r.required('account');
    const debit = r.amount('debit');
    const credit = r.amount('credit');
    if (debit === null && credit === null) r.fail(r.mapped('credit') ? 'credit' : 'debit');
    const zero = toGr(0);
    const base = { account, currency: r.text('currency'), foreignAmount: r.amount('foreignAmount') };
    const lines: EntryLine[] = [];
    if (debit) lines.push({ ...base, debit, credit: zero });
    if (credit) lines.push({ ...base, debit: zero, credit });
    return lines.length > 0 ? lines : [{ ...base, debit: zero, credit: zero }];
  }
}
