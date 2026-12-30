import { createReadStream, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  addGr,
  importExcel,
  importJpkKrPd,
  parseProfile,
  proposeMapping,
  readWorkbook,
  serializeProfile,
  type ExcelLedger,
  type JournalEntry,
  type MappingProfile,
  type Sheet,
} from '../src/index';

const testData = (path: string): URL => new URL(`../../../test-data/${path}`, import.meta.url);
const LEDGER_XLSX = readFileSync(testData('1_Ksiegi/Ksiegi_2026.xlsx'));
const MESSY_XLSX = readFileSync(testData('1_Ksiegi/Przychody_2026_do_czyszczenia.xlsx'));
const messyExpected = (
  JSON.parse(readFileSync(testData('expected/control.json'), 'utf8')) as { messyExcel: { rows: number; sumGr: number } }
).messyExcel;

function sheet(bytes: Uint8Array, name: string): Sheet {
  const book = readWorkbook(bytes);
  if (!book.ok) throw new Error(JSON.stringify(book.error));
  const found = book.value.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no sheet ${name}`);
  return found;
}

function load(bytes: Uint8Array, profile: MappingProfile, fileName = 'plik.xlsx'): ExcelLedger {
  const result = importExcel(bytes, { fileName, profile });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

/** Profil potwierdzony przez użytkownika: propozycja bez zmian (wszystkie wymagane pola rozpoznane). */
function ledgerProfile(): MappingProfile {
  const proposal = proposeMapping(sheet(LEDGER_XLSX, 'Zapisy'), 'Księgi FK');
  expect(proposal?.missing).toEqual([]);
  return proposal!.profile;
}

/** Konto jest w kolumnie „Treść” przed znakiem `|`; użytkownik wskazuje je ręcznie. */
function messyProfile(): MappingProfile {
  const proposal = proposeMapping(sheet(MESSY_XLSX, 'Wydruk z konta'), 'Wydruk przychodów');
  expect(proposal?.missing).toEqual(['account']);
  const { columns } = proposal!.profile;
  return {
    ...proposal!.profile,
    columns: {
      ...columns,
      account: { column: 'C', header: 'Treść', part: { separator: '|', index: 0 } },
      description: { column: 'C', header: 'Treść', part: { separator: '|', index: 1 } },
    },
  };
}

/** Pól, których arkusz nie ma (kwota operacji, rodzaj dowodu), nie porównujemy. */
const comparable = (entry: JournalEntry): JournalEntry => ({ ...entry, amount: null, documentKind: null });

async function pdEntries(): Promise<readonly JournalEntry[]> {
  const result = await importJpkKrPd(createReadStream(testData('1_Ksiegi/JPK_KR_PD_2026.xml')), {
    fileName: 'JPK_KR_PD_2026.xml',
  });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value.entries;
}

/** Mały skoroszyt z jednym arkuszem `Arkusz1`; komórki jako tekst wbudowany lub liczby. */
function workbook(rows: readonly (readonly (string | number | null)[])[]): Uint8Array {
  const cell = (value: string | number | null, column: number, row: number): string => {
    const ref = `${String.fromCharCode(65 + column)}${row}`;
    if (value === null) return '';
    if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`;
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${value}</t></is></c>`;
  };
  const sheetData = rows
    .map((cells, i) => `<row r="${i + 1}">${cells.map((value, c) => cell(value, c, i + 1)).join('')}</row>`)
    .join('');
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return zipSync({
    'xl/workbook.xml': strToU8(
      `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Arkusz1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    ),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet xmlns="${ns}"><sheetData>${sheetData}</sheetData></worksheet>`),
  });
}

const HEADER = ['Nr zapisu', 'Nr dowodu', 'Data księgowania', 'Konto', 'Kwota Ma'];
const smallProfile = (): MappingProfile => proposeMapping(sheet(workbook([HEADER]), 'Arkusz1'), 'Mały')!.profile;

describe('Excel import: Ksiegi_2026.xlsx', () => {
  it('AC-6: proposes the column mapping from the header row', () => {
    const { columns, headerRow, sheet: sheetName } = ledgerProfile();
    expect(sheetName).toBe('Zapisy');
    expect(headerRow).toBe(1);
    expect(columns).toEqual({
      journalNo: { column: 'B', header: 'Nr zapisu' },
      documentNo: { column: 'D', header: 'Nr dowodu' },
      operationDate: { column: 'E', header: 'Data operacji' },
      documentDate: { column: 'F', header: 'Data dowodu' },
      bookingDate: { column: 'G', header: 'Data księgowania' },
      account: { column: 'H', header: 'Konto' },
      debit: { column: 'I', header: 'Kwota Wn' },
      credit: { column: 'J', header: 'Kwota Ma' },
      currency: { column: 'K', header: 'Waluta' },
      foreignAmount: { column: 'L', header: 'Kwota w walucie' },
      counterparty: { column: 'M', header: 'Kod kontrahenta' },
      counterpartyTaxId: { column: 'O', header: 'NIP' },
      ksefNumber: { column: 'P', header: 'Numer KSeF' },
      description: { column: 'Q', header: 'Opis' },
    });
  });

  it('AC-6: after the columns are confirmed gives the same entries as JPK_KR_PD', async () => {
    const ledger = load(LEDGER_XLSX, ledgerProfile(), 'Ksiegi_2026.xlsx');
    expect(ledger.entries.map(comparable)).toEqual((await pdEntries()).map(comparable));
    expect(ledger.lineRecords).toBe(585);
    expect(ledger.skippedRows).toEqual([{ row: 1, reason: 'header', text: expect.stringContaining('Nr zapisu') }]);
    expect(ledger.entries.every((entry) => entry.amount === null)).toBe(true);
    expect(ledger.entryRows[0]).toEqual([2, 3, 4]);
    expect(ledger.source).toEqual({
      name: 'Ksiegi_2026.xlsx',
      sha256: createHash('sha256').update(LEDGER_XLSX).digest('hex'),
      kind: 'excel',
    });
  });
});

describe('Excel import: Przychody_2026_do_czyszczenia.xlsx', () => {
  it('AC-7: gives 127 rows and 7 236 646,34 zł', () => {
    const ledger = load(MESSY_XLSX, messyProfile());
    const lines = ledger.entries.flatMap((entry) => entry.lines);
    expect(ledger.lineRecords).toBe(messyExpected.rows);
    expect(lines).toHaveLength(messyExpected.rows);
    expect(addGr(...lines.map((line) => line.credit))).toBe(messyExpected.sumGr);
    expect(new Set(lines.map((line) => line.account))).toEqual(new Set(['700-1', '730-1']));
  });

  it('AC-7: lists skipped titles, headers, totals and empty rows with the reason', () => {
    const { skippedRows } = load(MESSY_XLSX, messyProfile());
    const reasons = (reason: string): number[] => skippedRows.filter((r) => r.reason === reason).map((r) => r.row);
    expect(reasons('title')).toEqual([1, 2, 3]);
    expect(reasons('header')).toEqual([5]);
    expect(reasons('empty')).toEqual([4, 51, 98, 147]);
    expect(reasons('total')).toEqual([16, 27, 38, 50, 61, 73, 84, 97, 109, 120, 132, 146, 148]);
    expect(skippedRows.find((r) => r.row === 148)).toEqual({ row: 148, reason: 'total', text: 'OGÓŁEM | 7 236 646,34' });
  });

  it('AC-7: cleans dates, amounts and document numbers without changing how they are written', () => {
    const ledger = load(MESSY_XLSX, messyProfile());
    const entry = (journalNo: string): JournalEntry => ledger.entries.find((e) => e.journalNo === journalNo)!;
    expect(entry('1/SP/01/2026')).toMatchObject({ bookingDate: '2026-01-04', documentDate: '2026-01-04' });
    expect(entry('2/SP/01/2026').bookingDate).toBe('2026-01-15');
    expect(entry('3/SP/01/2026').bookingDate).toBe('2026-01-16');
    expect(entry('10/SP/01/2026').documentNo).toBe('FS/10/01/2026');
    expect(entry('2/SP/04/2026').documentNo).toBe('fs 2-04-2026');
    expect(entry('11/SP/08/2026').lines).toEqual([
      { account: '730-1', debit: 0, credit: -500000, currency: null, foreignAmount: null },
    ]);
    expect(entry('9/SP/04/2026').lines.map((line) => [line.account, line.credit])).toEqual([
      ['700-1', 3600000],
      ['730-1', 6000000],
    ]);
    expect(entry('1/SP/01/2026').description).toBe('Sprzedaż usług Gamma Test Sp. z o.o.');
  });
});

describe('Excel import: mapping profile', () => {
  it('AC-8: a profile saved as JSON is read back and gives the same result', () => {
    const profile = messyProfile();
    const restored = parseProfile(serializeProfile(profile));
    expect(restored).toEqual({ ok: true, value: profile });
    expect(load(MESSY_XLSX, restored.ok ? restored.value : profile)).toEqual(load(MESSY_XLSX, profile));
  });

  it('AC-8: a profile is rejected on a file whose header differs', () => {
    const result = importExcel(LEDGER_XLSX, { fileName: 'x.xlsx', profile: { ...messyProfile(), sheet: 'Zapisy' } });
    expect(result).toMatchObject({ ok: false, error: { code: 'header-mismatch' } });
  });

  it.each([
    ['nie json', 'To nie jest JSON.'],
    ['{"version":2}', 'Nieznana wersja profilu.'],
    ['{"version":1,"name":"a","sheet":"b","headerRow":0,"columns":{}}', 'Zły numer wiersza nagłówków.'],
    ['{"version":1,"name":"a","sheet":"b","headerRow":1,"columns":{"x":{}}}', 'Nieznane pole x.'],
    ['{"version":1,"name":"a","sheet":"b","headerRow":1,"columns":{"account":{"column":"c","header":""}}}', 'Zła kolumna pola account.'],
    [
      '{"version":1,"name":"a","sheet":"b","headerRow":1,"columns":{"account":{"column":"C","header":"","part":{"separator":"","index":0}}}}',
      'Zły separator pola account.',
    ],
  ])('AC-8: rejects an invalid profile %s', (json, detail) => {
    expect(parseProfile(json)).toEqual({ ok: false, error: { code: 'invalid-profile', detail } });
  });
});

describe('Excel import: errors', () => {
  it('rejects a file that is not .xlsx', () => {
    expect(readWorkbook(strToU8('<?xml version="1.0"?><JPK/>'))).toMatchObject({ ok: false, error: { code: 'wrong-format' } });
    expect(readWorkbook(new Uint8Array([0x50, 0x4b, 1, 2]))).toMatchObject({ ok: false, error: { code: 'malformed-file' } });
  });

  it('reports an unreadable amount with its row and column instead of reading zero', () => {
    const bytes = workbook([HEADER, ['1/SP/01/2026', 'FS/1', '2026-01-05', '700-1', '12,3,4']]);
    expect(importExcel(bytes, { fileName: 'x.xlsx', profile: smallProfile() })).toEqual({
      ok: false,
      error: { code: 'invalid-value', row: 2, column: 'E', field: 'credit', value: '12,3,4' },
    });
  });

  it('does not skip a data row without a number unless it is a total', () => {
    const bytes = workbook([HEADER, [null, null, '2026-01-05', '700-1', 10]]);
    expect(importExcel(bytes, { fileName: 'x.xlsx', profile: smallProfile() })).toMatchObject({
      ok: false,
      error: { code: 'invalid-value', row: 2, field: 'documentNo' },
    });
  });

  it('rejects rows of one entry with different entry data', () => {
    const bytes = workbook([HEADER, ['1/SP', 'FS/1', '2026-01-05', '700-1', 10], ['1/SP', 'FS/2', '2026-01-05', '730-1', 5]]);
    expect(importExcel(bytes, { fileName: 'x.xlsx', profile: smallProfile() })).toEqual({
      ok: false,
      error: { code: 'inconsistent-entry', row: 3, journalNo: '1/SP', field: 'documentNo' },
    });
  });

  it('requires the user to map the account and at least one amount side', () => {
    const profile = proposeMapping(sheet(workbook([['Nr zapisu', 'Nr dowodu', 'Data księg.']]), 'Arkusz1'), 'x');
    expect(profile?.missing).toEqual(['account', 'credit']);
    expect(importExcel(workbook([[]]), { fileName: 'x.xlsx', profile: profile!.profile })).toMatchObject({
      ok: false,
      error: { code: 'missing-field', field: 'account' },
    });
  });
});
