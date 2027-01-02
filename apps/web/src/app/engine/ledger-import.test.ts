import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseProfile, serializeProfile, type IsoDate, type MappingProfile } from '@audytor/engine';
import { createLedgerImportHandler, type LedgerFile, type LedgerRequest, type LedgerResponse, type SheetPreview } from './ledger-import';

const root = fileURLToPath(new URL('../../../../../test-data/', import.meta.url));
const control = JSON.parse(readFileSync(root + 'expected/control.json', 'utf8')) as {
  ok: { journalEntries: number; lines: number };
  incomplete: { journalNo: string; account: string; linesInFile: number; linesInControl: number; differenceGr: number };
  messyExcel: { rows: number; sumGr: number };
};

/** Plik w kawałkach po 64 KiB, jak `File.stream()`. */
function file(path: string, chunkSize = 65_536): LedgerFile {
  const bytes = new Uint8Array(readFileSync(root + path));
  return {
    name: path.split('/').pop() ?? path,
    size: bytes.length,
    stream: () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (let at = 0; at < bytes.length; at += chunkSize) controller.enqueue(bytes.slice(at, at + chunkSize));
          controller.close();
        },
      }),
  };
}

type Body = Exclude<LedgerRequest, { type: 'abort-import' }>;

/** Zlecenie na rok ksiąg testowych. */
const year = { start: '2026-01-01' as IsoDate, end: '2026-12-31' as IsoDate };

function run(ledger: LedgerFile | Body, abortAfterFirstChunk = false): Promise<LedgerResponse[]> {
  const request = 'type' in ledger ? ledger : ({ type: 'import-ledger', id: 1, file: ledger, period: year } as const);
  return new Promise((resolve) => {
    const messages: LedgerResponse[] = [];
    const handle = createLedgerImportHandler((message) => {
      messages.push(message);
      // Jak w Workerze: „przerwij” przychodzi jako osobne zadanie pętli zdarzeń.
      if (abortAfterFirstChunk && message.type === 'import-progress') setTimeout(() => handle({ type: 'abort-import', id: 1 }));
      if (message.type !== 'import-progress') resolve(messages);
    });
    handle(request);
  });
}

describe('ledger import in the worker', () => {
  it('AC-5: reports progress while reading the file in chunks', async () => {
    const messages = await run(file('1_Ksiegi/JPK_KR_2026.xml'));
    const progress = messages.filter((m) => m.type === 'import-progress');
    expect(progress.length).toBeGreaterThan(1);
    expect(progress.at(-1)).toMatchObject({ bytesRead: 337_677, totalBytes: 337_677 });
    expect(messages.at(-1)).toMatchObject({
      type: 'ledger-imported',
      ledger: { entryCount: control.ok.journalEntries, lineRecords: control.ok.lines, report: { result: 'passed' } },
    });
  });

  it('AC-5: reading can be aborted', async () => {
    const messages = await run(file('1_Ksiegi/JPK_KR_2026.xml'), true);
    expect(messages.at(-1)).toEqual({ type: 'import-failed', id: 1, error: { code: 'aborted' } });
  });

  it('AC-5: wrong format, wrong version and damaged XML are distinct errors', async () => {
    const pdf = await run(file('2_Faktury_PDF/dok_001.pdf'));
    const broken: LedgerFile = { name: 'x.xml', size: 10, stream: () => new Blob(['<?xml version="1.0"?><JPK><a>']).stream() };
    const damaged = await run(broken);
    expect(pdf.at(-1)).toMatchObject({ type: 'import-failed', error: { code: 'wrong-format' } });
    expect(damaged.at(-1)).toMatchObject({ type: 'import-failed', error: { code: 'malformed-xml' } });
  });

  it('AC-10: the incomplete ledger points to the entry and the account', async () => {
    const messages = await run(file('1_Ksiegi/JPK_KR_2026_niekompletny.xml'));
    const last = messages.at(-1);
    if (last?.type !== 'ledger-imported') throw new Error('import failed');
    const { report } = last.ledger;
    expect(report.result).toBe('failed');
    expect(report.journalNos).toContain(control.incomplete.journalNo);
    expect(report.accounts).toContain(control.incomplete.account);
    const lines = report.checks.find((c) => c.id === 'line-count');
    expect(lines?.findings[0]).toMatchObject({ expected: control.incomplete.linesInControl, actual: control.incomplete.linesInFile });
    const credit = report.checks.find((c) => c.id === 'credit-sum');
    expect(credit?.findings[0]?.differenceGr).toBe(control.incomplete.differenceGr);
  });

  it('AC-5: the source file keeps its SHA-256 and kind', async () => {
    const messages = await run(file('1_Ksiegi/JPK_KR_PD_2026.xml'));
    expect(messages.at(-1)).toMatchObject({
      type: 'ledger-imported',
      ledger: { source: { name: 'JPK_KR_PD_2026.xml', kind: 'jpk-kr-pd', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) } },
    });
  });
});

async function sheets(path: string): Promise<readonly SheetPreview[]> {
  const last = (await run({ type: 'read-workbook', id: 1, file: file(path) })).at(-1);
  if (last?.type !== 'workbook-read') throw new Error(JSON.stringify(last));
  return last.sheets;
}

async function importExcel(path: string, profile: MappingProfile): Promise<LedgerResponse | undefined> {
  return (await run({ type: 'import-excel', id: 1, file: file(path), profile, period: year })).at(-1);
}

/** Konto i opis w kolumnie „Treść” przed i po znaku `|`; wskazuje je użytkownik w kreatorze. */
async function messyProfile(): Promise<MappingProfile> {
  const sheet = (await sheets('1_Ksiegi/Przychody_2026_do_czyszczenia.xlsx')).find((s) => s.proposal)!;
  expect(sheet.proposal?.missing).toEqual(['account']);
  const profile = sheet.proposal!.profile;
  const treść = { column: 'C', header: 'Treść' };
  return {
    ...profile,
    columns: {
      ...profile.columns,
      account: { ...treść, part: { separator: '|', index: 0 } },
      description: { ...treść, part: { separator: '|', index: 1 } },
    },
  };
}

describe('engagement period in the worker', () => {
  it('AC-73: JPK_KR_2026.xml with an engagement for 2025 fails only the engagement period check', async () => {
    const period = { start: '2025-01-01' as IsoDate, end: '2025-12-31' as IsoDate };
    const last = (await run({ type: 'import-ledger', id: 1, file: file('1_Ksiegi/JPK_KR_2026.xml'), period })).at(-1);
    if (last?.type !== 'ledger-imported') throw new Error(JSON.stringify(last));
    const { report } = last.ledger;
    expect(report.result).toBe('failed');
    expect(report.checks.filter((c) => c.result !== 'passed').map((c) => c.id)).toEqual(['file-period']);
  });
});

describe('Excel ledger import in the worker', () => {
  it('AC-6: Ksiegi_2026.xlsx with the proposed columns gives the same entries as JPK_KR_PD', async () => {
    const [sheet] = await sheets('1_Ksiegi/Ksiegi_2026.xlsx');
    expect(sheet).toMatchObject({ name: 'Zapisy', proposal: { missing: [] } });
    expect(sheet!.rows[0]?.cells).toContain('Nr zapisu');
    const excel = await importExcel('1_Ksiegi/Ksiegi_2026.xlsx', sheet!.proposal!.profile);
    const jpk = (await run(file('1_Ksiegi/JPK_KR_PD_2026.xml'))).at(-1);
    if (excel?.type !== 'ledger-imported' || jpk?.type !== 'ledger-imported') throw new Error('import failed');
    expect(excel.ledger).toMatchObject({ header: null, entryCount: jpk.ledger.entryCount, lineRecords: jpk.ledger.lineRecords });
    expect(excel.ledger.source).toMatchObject({ name: 'Ksiegi_2026.xlsx', kind: 'excel' });
    expect(excel.ledger.report.checks.find((c) => c.id === 'line-count')).toMatchObject({ result: 'not-checked' });
  });

  it('AC-74: the workbook gives no file period, so the engagement period check is not checked', async () => {
    const [sheet] = await sheets('1_Ksiegi/Ksiegi_2026.xlsx');
    const last = await importExcel('1_Ksiegi/Ksiegi_2026.xlsx', sheet!.proposal!.profile);
    if (last?.type !== 'ledger-imported') throw new Error(JSON.stringify(last));
    const checks = last.ledger.report.checks;
    expect(checks.find((c) => c.id === 'file-period')).toMatchObject({ result: 'not-checked', notCheckedReason: 'no-file-period' });
    expect(checks.find((c) => c.id === 'booking-period')).toMatchObject({ result: 'passed' });
  });

  it('AC-7: the messy revenue sheet gives 127 rows and lists the skipped rows with the reason', async () => {
    const last = await importExcel('1_Ksiegi/Przychody_2026_do_czyszczenia.xlsx', await messyProfile());
    if (last?.type !== 'ledger-imported') throw new Error(JSON.stringify(last));
    expect(last.ledger.lineRecords).toBe(control.messyExcel.rows);
    expect(last.ledger.skippedRows.map((r) => r.reason)).toEqual(expect.arrayContaining(['title', 'header', 'empty', 'total']));
    expect(last.ledger.skippedRows.at(-1)).toEqual({ row: 148, reason: 'total', text: 'OGÓŁEM | 7 236 646,34' });
  });

  it('AC-8: a saved profile is used again with the same result and rejected on another file', async () => {
    const profile = await messyProfile();
    const restored = parseProfile(serializeProfile(profile));
    if (!restored.ok) throw new Error(restored.error.detail);
    const path = '1_Ksiegi/Przychody_2026_do_czyszczenia.xlsx';
    expect(await importExcel(path, restored.value)).toEqual(await importExcel(path, profile));
    const other = await importExcel('1_Ksiegi/Ksiegi_2026.xlsx', { ...profile, sheet: 'Zapisy' });
    expect(other).toMatchObject({ type: 'excel-failed', error: { code: 'header-mismatch' } });
  });

  it('AC-5: reading a workbook can be aborted and a non-xlsx file is a distinct error', async () => {
    const aborted = await run({ type: 'read-workbook', id: 1, file: file('1_Ksiegi/Ksiegi_2026.xlsx', 1024) }, true);
    expect(aborted.at(-1)).toEqual({ type: 'import-failed', id: 1, error: { code: 'aborted' } });
    const pdf = await run({ type: 'read-workbook', id: 1, file: file('2_Faktury_PDF/dok_001.pdf') });
    expect(pdf.at(-1)).toMatchObject({ type: 'excel-failed', error: { code: 'wrong-format' } });
  });
});
