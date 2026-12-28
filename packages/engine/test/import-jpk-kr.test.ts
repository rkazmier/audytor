import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { importJpkKr, type ImportOptions, type ImportProgress } from '../src/index';

const testData = (path: string): URL => new URL(`../../../test-data/${path}`, import.meta.url);
const JPK_KR = testData('1_Ksiegi/JPK_KR_2026.xml');
const expectedOk = (JSON.parse(readFileSync(testData('expected/control.json'), 'utf8')) as { ok: ExpectedLedger }).ok;

interface ExpectedLedger {
  readonly journalEntries: number;
  readonly lines: number;
  readonly debitGr: number;
  readonly creditGr: number;
  readonly entryAmountSumGr: number;
  readonly accounts: number;
}

const options: ImportOptions = { fileName: 'JPK_KR_2026.xml' };

function fileChunks(url: URL, chunkSize = 16 * 1024): AsyncIterable<Uint8Array> {
  return createReadStream(url, { highWaterMark: chunkSize });
}

async function* textChunks(xml: string, chunkSize = 7): AsyncIterable<Uint8Array> {
  const bytes = new TextEncoder().encode(xml);
  for (let i = 0; i < bytes.length; i += chunkSize) yield bytes.subarray(i, i + chunkSize);
}

const original = readFileSync(JPK_KR, 'utf8');
/** Plik testowy po jednej podmianie tekstu. */
function variant(search: string, replacement: string): string {
  expect(original).toContain(search);
  return original.replace(search, replacement);
}

describe('JPK_KR import', () => {
  it('AC-3: JPK_KR_2026.xml gives 226 entries and 585 lines, 16 426 347,12 zł on both sides', async () => {
    const result = await importJpkKr(fileChunks(JPK_KR), options);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    const ledger = result.value;
    const lines = ledger.entries.flatMap((entry) => entry.lines);

    expect(ledger.entries).toHaveLength(expectedOk.journalEntries);
    expect(lines).toHaveLength(expectedOk.lines);
    expect(ledger.lineRecords).toBe(expectedOk.lines);
    expect(ledger.unassignedLines).toEqual([]);
    expect(lines.reduce((sum, line) => sum + line.debit, 0)).toBe(expectedOk.debitGr);
    expect(lines.reduce((sum, line) => sum + line.credit, 0)).toBe(expectedOk.creditGr);
    expect(ledger.entries.reduce((sum, entry) => sum + (entry.amount ?? 0), 0)).toBe(expectedOk.entryAmountSumGr);
    expect(ledger.accounts).toHaveLength(expectedOk.accounts);
    expect(ledger.control).toEqual({
      journalCount: expectedOk.journalEntries,
      journalAmountSum: expectedOk.entryAmountSumGr,
      lineCount: expectedOk.lines,
      debitSum: expectedOk.debitGr,
      creditSum: expectedOk.creditGr,
    });
  });

  it('AC-3: maps header, entries, foreign-currency lines and the file SHA-256 into the common model', async () => {
    const result = await importJpkKr(fileChunks(JPK_KR), options);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    const { source, header, entries } = result.value;

    expect(source).toEqual({
      name: 'JPK_KR_2026.xml',
      kind: 'jpk-kr',
      sha256: createHash('sha256').update(readFileSync(JPK_KR)).digest('hex'),
    });
    expect(header).toMatchObject({ periodStart: '2026-01-01', periodEnd: '2026-12-31', currency: 'PLN' });
    expect(header.entityName).toContain('Firma Testowa');
    expect(entries[0]).toMatchObject({
      journalNo: '1/SP/01/2026',
      documentNo: 'FS/1/01/2026',
      documentNoKey: 'FS/1/1/2026',
      documentKind: 'Faktura sprzedaży',
      bookingDate: '2026-01-04',
      counterparty: null,
      ksefNumber: null,
      amount: 8385227,
    });
    const foreign = entries.flatMap((entry) => entry.lines).filter((line) => line.currency !== null);
    // 5 wierszy z walutą po stronie Winien i 5 po stronie Ma.
    expect(foreign).toHaveLength(10);
    expect(foreign).toContainEqual({ account: '730-1', debit: 0, credit: 3632070, currency: 'EUR', foreignAmount: 871000 });
  });

  it('AC-3: the result does not depend on chunk size, also when a chunk splits a Polish character', async () => {
    const small = await importJpkKr(fileChunks(JPK_KR, 7), options);
    const large = await importJpkKr(fileChunks(JPK_KR, 1024 * 1024), options);
    expect(small).toEqual(large);
  });
});

describe('JPK_KR streaming, progress and abort', () => {
  it('AC-5: reads the file in chunks and reports growing progress up to the file size', async () => {
    const totalBytes = statSync(JPK_KR).size;
    const progress: ImportProgress[] = [];
    const result = await importJpkKr(fileChunks(JPK_KR), { ...options, totalBytes, onProgress: (p) => progress.push(p) });

    expect(result.ok).toBe(true);
    expect(progress.length).toBeGreaterThan(10);
    expect(progress.map((p) => p.bytesRead)).toEqual([...progress.map((p) => p.bytesRead)].sort((a, b) => a - b));
    expect(progress.at(-1)).toEqual({ bytesRead: totalBytes, totalBytes });
  });

  it('AC-5: stops reading when aborted', async () => {
    const controller = new AbortController();
    let calls = 0;
    const result = await importJpkKr(fileChunks(JPK_KR), {
      ...options,
      signal: controller.signal,
      onProgress: () => {
        calls += 1;
        if (calls === 2) controller.abort();
      },
    });
    expect(result).toEqual({ ok: false, error: { code: 'aborted' } });
    expect(calls).toBe(2);
  });
});

describe('JPK_KR error messages', () => {
  it('AC-5: a file that is not JPK_KR is a wrong format', async () => {
    const pdf = await importJpkKr(fileChunks(testData('2_Faktury_PDF/dok_001.pdf')), options);
    const otherXml = await importJpkKr(textChunks('<?xml version="1.0"?><Faktura><Nr>1</Nr></Faktura>'), options);
    const otherForm = await importJpkKr(textChunks(variant('>JPK_KR</KodFormularza>', '>JPK_VAT</KodFormularza>')), options);

    for (const result of [pdf, otherXml, otherForm]) {
      expect(result.ok ? null : result.error.code).toBe('wrong-format');
    }
  });

  it('AC-5: another JPK_KR variant or schema version is an unsupported version', async () => {
    const pd = await importJpkKr(fileChunks(testData('1_Ksiegi/JPK_KR_PD_2026.xml')), options);
    const version = await importJpkKr(textChunks(variant('wersjaSchemy="1-0"', 'wersjaSchemy="2-0"')), options);

    expect(pd).toEqual({ ok: false, error: { code: 'unsupported-version', found: 'JPK_KR_PD (1) 1-1' } });
    expect(version).toEqual({ ok: false, error: { code: 'unsupported-version', found: 'JPK_KR (1) 2-0' } });
  });

  it('AC-5: damaged XML is reported with its position', async () => {
    const truncated = await importJpkKr(textChunks(original.slice(0, original.length / 2), 4096), options);
    const mismatched = await importJpkKr(textChunks(variant('</NrZapisu>', '</NrZapisuX>'), 4096), options);
    const badBytes = new TextEncoder().encode(original);
    badBytes[badBytes.length - 20] = 0xff;
    const invalidUtf8 = await importJpkKr([badBytes] as unknown as AsyncIterable<Uint8Array>, options);

    for (const result of [truncated, mismatched, invalidUtf8]) {
      expect(result.ok ? null : result.error).toMatchObject({ code: 'malformed-xml', line: expect.any(Number) });
    }
  });

  it('AC-5: an unreadable amount or date is an error, never zero', async () => {
    const amount = await importJpkKr(textChunks(variant('<KwotaWinien>75941.00<', '<KwotaWinien>75 941,00<'), 4096), options);
    const date = await importJpkKr(textChunks(variant('<DataKsiegowania>2026-01-04<', '<DataKsiegowania>2026-02-30<'), 4096), options);

    expect(amount).toMatchObject({ ok: false, error: { code: 'invalid-value', element: 'KwotaWinien', value: '75 941,00' } });
    expect(date).toMatchObject({ ok: false, error: { code: 'invalid-value', element: 'DataKsiegowania' } });
  });
});
