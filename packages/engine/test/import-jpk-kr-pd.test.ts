import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  controlLedger,
  importJpk,
  importJpkKr,
  importJpkKrPd,
  type ImportOptions,
  type JournalEntry,
  type Ledger,
} from '../src/index';

const testData = (path: string): URL => new URL(`../../../test-data/${path}`, import.meta.url);
const JPK_KR = testData('1_Ksiegi/JPK_KR_2026.xml');
const JPK_KR_PD = testData('1_Ksiegi/JPK_KR_PD_2026.xml');
const expectedOk = (JSON.parse(readFileSync(testData('expected/control.json'), 'utf8')) as { ok: ExpectedLedger }).ok;

interface ExpectedLedger {
  readonly journalEntries: number;
  readonly lines: number;
  readonly debitGr: number;
  readonly creditGr: number;
  readonly entryAmountSumGr: number;
  readonly accounts: number;
}

const options: ImportOptions = { fileName: 'JPK_KR_PD_2026.xml' };
const original = readFileSync(JPK_KR_PD, 'utf8');

function fileChunks(url: URL, chunkSize = 16 * 1024): AsyncIterable<Uint8Array> {
  return createReadStream(url, { highWaterMark: chunkSize });
}

async function* textChunks(xml: string, chunkSize = 4096): AsyncIterable<Uint8Array> {
  const bytes = new TextEncoder().encode(xml);
  for (let i = 0; i < bytes.length; i += chunkSize) yield bytes.subarray(i, i + chunkSize);
}

function variant(search: string | RegExp, replacement: string): string {
  expect(original).toMatch(search);
  return original.replace(search, replacement);
}

async function load(source: URL | string, read = importJpkKrPd): Promise<Ledger> {
  const chunks = typeof source === 'string' ? textChunks(source) : fileChunks(source);
  const result = await read(chunks, options);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

const byJournalNo = (ledger: Ledger, journalNo: string): JournalEntry | undefined =>
  ledger.entries.find((entry) => entry.journalNo === journalNo);

/** Dane, których JPK_KR nie zawiera. */
const withoutCounterparty = (entry: JournalEntry): JournalEntry => ({
  ...entry,
  counterparty: null,
  counterpartyNip: null,
  counterpartyTaxId: null,
  ksefNumber: null,
});

describe('JPK_KR_PD import', () => {
  it('AC-4: JPK_KR_PD_2026.xml gives the same entries, lines, amounts and accounts as JPK_KR', async () => {
    const pd = await load(JPK_KR_PD);
    const kr = await load(JPK_KR, importJpkKr);
    const lines = pd.entries.flatMap((entry) => entry.lines);

    expect(pd.entries).toHaveLength(expectedOk.journalEntries);
    expect(lines).toHaveLength(expectedOk.lines);
    expect(pd.lineRecords).toBe(expectedOk.lines);
    expect(lines.reduce((sum, line) => sum + line.debit, 0)).toBe(expectedOk.debitGr);
    expect(lines.reduce((sum, line) => sum + line.credit, 0)).toBe(expectedOk.creditGr);
    expect(pd.entries.reduce((sum, entry) => sum + (entry.amount ?? 0), 0)).toBe(expectedOk.entryAmountSumGr);
    expect(pd.accounts).toHaveLength(expectedOk.accounts);

    expect(pd.entries.map(withoutCounterparty)).toEqual(kr.entries.map(withoutCounterparty));
    expect(pd.accounts).toEqual(kr.accounts);
    expect(pd.control).toEqual(kr.control);
    expect(pd.unassignedLines).toEqual([]);
    expect(pd.header).toMatchObject({ ...kr.header, systemCode: 'JPK_KR_PD (1)', schemaVersion: '1-1' });
    expect(pd.source).toEqual({
      name: 'JPK_KR_PD_2026.xml',
      kind: 'jpk-kr-pd',
      sha256: createHash('sha256').update(readFileSync(JPK_KR_PD)).digest('hex'),
    });
    const year = { start: kr.header.periodStart, end: kr.header.periodEnd };
    expect(controlLedger(pd, year)).toEqual(controlLedger(kr, year));
  });

  it('AC-4: adds the counterparty NIP and the KSeF number; both are optional', async () => {
    const pd = await load(JPK_KR_PD);

    expect(pd.entries[0]).toMatchObject({
      journalNo: '1/SP/01/2026',
      counterparty: 'K003',
      counterpartyNip: '9033334442',
      counterpartyTaxId: '9033334442',
      ksefNumber: null,
    });
    const withKsef = pd.entries.filter((entry) => entry.ksefNumber !== null);
    expect(withKsef).toHaveLength(95);
    expect(withKsef[0]?.ksefNumber).toBe('1112223335-20260402-B9A79E760826-CD');
    // Zapis bez D_3 nie ma kontrahenta.
    expect(byJournalNo(pd, '2/PK/12/2026')).toMatchObject({ counterparty: null, counterpartyNip: null, counterpartyTaxId: null });
  });

  it('AC-4: a foreign tax number is kept as written but is not a NIP', async () => {
    const pd = await load(JPK_KR_PD);
    const foreign = pd.entries.filter((entry) => entry.counterparty === 'K011');

    expect(foreign.length).toBeGreaterThan(0);
    for (const entry of foreign) expect(entry).toMatchObject({ counterpartyNip: null, counterpartyTaxId: '999000111' });
  });

  it('AC-4: an unknown or ambiguous counterparty code gives no NIP', async () => {
    const unknown = await load(variant('<D_3>K003</D_3>', '<D_3>K999</D_3>'));
    const twice = variant('<Kontrahent>', '<Kontrahent><T_1>K003</T_1><T_2>PL</T_2><T_3>9013334449</T_3></Kontrahent><Kontrahent>');
    const ambiguous = await load(twice);

    expect(unknown.entries[0]).toMatchObject({ counterparty: 'K999', counterpartyNip: null, counterpartyTaxId: null });
    expect(ambiguous.entries[0]).toMatchObject({ counterparty: 'K003', counterpartyNip: null, counterpartyTaxId: null });
  });

  it('AC-4: every ZOiS variant gives the same account balances', async () => {
    const zois7 = await load(JPK_KR_PD);
    for (const name of ['ZOiS1', 'ZOiS2', 'ZOiS8']) {
      const other = await load(original.replaceAll('ZOiS7>', `${name}>`));
      expect(other.accounts).toEqual(zois7.accounts);
    }
  });

  it('AC-4: the result does not depend on chunk size', async () => {
    const small = await importJpkKrPd(fileChunks(JPK_KR_PD, 7), options);
    const large = await importJpkKrPd(fileChunks(JPK_KR_PD, 1024 * 1024), options);
    expect(small).toEqual(large);
  });
});

describe('JPK kind and version detection', () => {
  it('AC-5: importJpk recognises JPK_KR and JPK_KR_PD by namespace', async () => {
    expect((await load(JPK_KR, importJpk)).source.kind).toBe('jpk-kr');
    expect((await load(JPK_KR_PD, importJpk)).source.kind).toBe('jpk-kr-pd');
  });

  it('AC-5: another namespace, schema version or the other format is an unsupported version', async () => {
    const otherNamespace = variant('wzor/2024/09/04/09041/', 'wzor/2099/01/01/00001/');
    const otherVersion = variant('wersjaSchemy="1-1"', 'wersjaSchemy="1-0"');
    const krNamespace = variant('wzor/2024/09/04/09041/', 'wzor/2016/03/09/03091/');

    const results = [
      await importJpk(textChunks(otherNamespace), options),
      await importJpk(textChunks(otherVersion), options),
      await importJpk(textChunks(krNamespace), options),
      await importJpkKrPd(fileChunks(JPK_KR), options),
    ];
    expect(results.map((result) => (result.ok ? null : result.error))).toEqual([
      { code: 'unsupported-version', found: 'JPK_KR_PD (1) 1-1' },
      { code: 'unsupported-version', found: 'JPK_KR_PD (1) 1-0' },
      { code: 'unsupported-version', found: 'JPK_KR_PD (1) 1-1' },
      { code: 'unsupported-version', found: 'JPK_KR (1) 1-0' },
    ]);
  });

  it('AC-5: an unreadable value names the JPK_KR_PD element', async () => {
    const amount = await importJpkKrPd(textChunks(variant('<D_11>83852.27</D_11>', '<D_11>83 852,27</D_11>')), options);
    const noSide = await importJpkKrPd(textChunks(variant('<Z_4>83852.27</Z_4>', '')), options);

    expect(amount.ok ? null : amount.error).toMatchObject({ code: 'invalid-value', element: 'D_11', value: '83 852,27' });
    expect(noSide.ok ? null : noSide.error).toMatchObject({ code: 'invalid-value', element: 'Z_4' });
  });
});
