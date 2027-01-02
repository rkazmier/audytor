import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseProfile, serializeProfile, toGr, type Gr, type IsoDate, type MappingProfile, type SampleMethod } from '@audytor/engine';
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

const samples = JSON.parse(readFileSync(root + 'expected/samples.json', 'utf8')) as {
  population: { count: number; sumGr: number };
  mus: { intervalGr: number; startGr: number; items: { key: string; hits: number }[] };
  threshold: { thresholdGr: number; items: string[] };
  systematic: { step: number; start: number; items: string[] };
};

/** Kwoty kont przychodów z AC-57 (SPEC-001); sprawozdanie równe zbiorowi z `samples.json`. */
const account700 = 362_179_680;
const account730 = 361_484_954;

/** Jedna obsługa jak w Workerze: księgi wczytane raz, potem zbiór z wybranych kont. */
function session(): (request: Body | Extract<LedgerRequest, { type: 'reconcile-revenue' | 'select-sample' }>) => Promise<LedgerResponse> {
  let resolve: (message: LedgerResponse) => void = () => undefined;
  const handle = createLedgerImportHandler((message) => {
    if (message.type !== 'import-progress') resolve(message);
  });
  return (request) =>
    new Promise((done) => {
      resolve = done;
      handle(request);
    });
}

describe('revenue accounts and statement reconciliation in the worker', () => {
  async function reconcile(path: string, accounts: readonly string[], statementAmount: number | null, profile?: MappingProfile) {
    const send = session();
    const request = profile
      ? ({ type: 'import-excel', id: 1, file: file(path), profile, period: year } as const)
      : ({ type: 'import-ledger', id: 1, file: file(path), period: year } as const);
    const imported = await send(request);
    if (imported.type !== 'ledger-imported') throw new Error(JSON.stringify(imported));
    const response = await send({ type: 'reconcile-revenue', id: 2, accounts, statementAmount: statementAmount as Gr | null });
    if (response.type !== 'revenue-reconciled') throw new Error(JSON.stringify(response));
    return { ledger: imported.ledger, revenue: response.revenue };
  }

  it('AC-12: accounts 700-1 and 730-1 give 127 items in 126 entries', async () => {
    const { ledger, revenue } = await reconcile('1_Ksiegi/JPK_KR_PD_2026.xml', ['700-1', '730-1'], null);
    expect(ledger.accountsSource).toBe('zois');
    expect(ledger.accounts.map((a) => a.account)).toEqual(expect.arrayContaining(['700-1', '730-1']));
    expect(revenue).toMatchObject({ itemCount: samples.population.count, entryCount: 126, sum: samples.population.sumGr });
  });

  it('AC-56: shows the sum of every account, the total and the difference; AC-57 passes for JPK and Excel', async () => {
    const jpk = await reconcile('1_Ksiegi/JPK_KR_PD_2026.xml', ['700-1', '730-1'], samples.population.sumGr);
    expect(jpk.revenue.reconciliation).toMatchObject({
      accounts: [
        { account: '700-1', sum: account700 },
        { account: '730-1', sum: account730 },
      ],
      accountsSum: samples.population.sumGr,
      difference: 0,
      result: 'passed',
    });
    const [sheet] = await sheets('1_Ksiegi/Ksiegi_2026.xlsx');
    const excel = await reconcile('1_Ksiegi/Ksiegi_2026.xlsx', ['700-1', '730-1'], samples.population.sumGr, sheet!.proposal!.profile);
    expect(excel.ledger.accountsSource).toBe('entries');
    expect(excel.revenue.reconciliation).toEqual(jpk.revenue.reconciliation);
  });

  it('AC-58: only 700-1 leaves the 730-1 amount as a difference and fails', async () => {
    const { revenue } = await reconcile('1_Ksiegi/JPK_KR_2026.xml', ['700-1'], samples.population.sumGr);
    expect(revenue.reconciliation).toMatchObject({ difference: account730, result: 'failed' });
  });

  it('AC-59: without the statement amount the result is not checked', async () => {
    const { revenue } = await reconcile('1_Ksiegi/JPK_KR_2026.xml', ['700-1', '730-1'], null);
    expect(revenue.reconciliation).toMatchObject({ statementAmount: null, difference: null, result: 'not-checked' });
  });

  it('answers no-ledger before any ledger is read', async () => {
    expect(await session()({ type: 'reconcile-revenue', id: 3, accounts: ['700-1'], statementAmount: null })).toEqual({ type: 'no-ledger', id: 3 });
  });
});

describe('sample selection in the worker', () => {
  async function select(methods: readonly SampleMethod[]) {
    const send = session();
    await send({ type: 'import-ledger', id: 1, file: file('1_Ksiegi/JPK_KR_PD_2026.xml'), period: year });
    return send({ type: 'select-sample', id: 2, accounts: ['700-1', '730-1'], methods });
  }
  const mus = { method: 'mus', intervalGr: toGr(samples.mus.intervalGr), startGr: toGr(samples.mus.startGr) } as const;
  const threshold = { method: 'threshold', thresholdGr: toGr(samples.threshold.thresholdGr) } as const;

  it('AC-17: combined methods test every item once, keep all reasons, parameters and algorithm versions', async () => {
    const response = await select([mus, threshold]);
    if (response.type !== 'sample-selected') throw new Error(JSON.stringify(response));
    const { sample } = response;
    expect(sample.items.map((i) => i.key).sort()).toEqual(samples.mus.items.map((i) => i.key).sort());
    const key = samples.threshold.items[0]!;
    expect(sample.items.find((i) => i.key === key)?.reasons.map((r) => r.method)).toEqual(['mus', 'threshold']);
    expect(sample.items.find((i) => i.key === key)).toMatchObject({ journalNo: '4/SP/02/2026', account: '730-1' });
    expect(sample.methods.map((m) => [m.algorithmVersion, m.parameters])).toEqual([
      ['mus/1', { intervalGr: samples.mus.intervalGr, startGr: samples.mus.startGr }],
      ['threshold/1', { thresholdGr: samples.threshold.thresholdGr }],
    ]);
    expect(sample.sum).toBe(sample.items.reduce((sum, i) => sum + i.amount, 0));
  });

  it('AC-16: a custom method with a pasted list needs a name and a justification; AC-18: it is not projectable', async () => {
    const custom = { method: 'custom', name: 'Korekty', justification: 'Ryzyko korekt na koniec roku.', list: ['1/PK/12/2026'] } as const;
    const response = await select([{ method: 'systematic', step: samples.systematic.step, start: samples.systematic.start }, custom]);
    if (response.type !== 'sample-selected') throw new Error(JSON.stringify(response));
    expect(response.sample.items).toHaveLength(samples.systematic.items.length + 1);
    expect(response.sample.projectable).toBe(false);
    expect(await select([{ ...custom, justification: ' ' }])).toMatchObject({
      type: 'sample-failed',
      error: { code: 'invalid-parameter', field: 'justification', methodIndex: 0 },
    });
  });
});
