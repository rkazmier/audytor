import { createReadStream, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  controlLedger,
  importJpkKr,
  importJpkKrPd,
  proceedAfterControl,
  toGr,
  type ControlInput,
  type DatePeriod,
  type IsoDate,
  type JournalEntry,
  type Ledger,
  type LedgerCheckId,
  type LedgerControlReport,
} from '../src/index';

const testData = (path: string): URL => new URL(`../../../test-data/${path}`, import.meta.url);

interface ExpectedIncomplete {
  readonly linesInFile: number;
  readonly linesInControl: number;
  readonly debitGr: number;
  readonly creditGr: number;
  readonly differenceGr: number;
  readonly journalNo: string;
  readonly account: string;
  readonly passed: boolean;
}
const expected = JSON.parse(readFileSync(testData('expected/control.json'), 'utf8')) as {
  ok: { passed: boolean };
  incomplete: ExpectedIncomplete;
  filePeriod: { start: string; end: string };
};
/** Zlecenie na rok pliku (AC-73); oczekiwany okres pliku z `control.json`. */
const YEAR = expected.filePeriod as DatePeriod;
const period = (start: string, end: string): DatePeriod => ({ start, end }) as DatePeriod;

async function loadPd(name: string): Promise<Ledger> {
  const result = await importJpkKrPd(createReadStream(testData(`1_Ksiegi/${name}`)), { fileName: name });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

async function load(name: string): Promise<Ledger> {
  const result = await importJpkKr(createReadStream(testData(`1_Ksiegi/${name}`)), { fileName: name });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

const check = (report: LedgerControlReport, id: LedgerCheckId) => report.checks.find((c) => c.id === id)!;

const ALL_CHECKS: LedgerCheckId[] = [
  'line-count',
  'journal-count',
  'debit-sum',
  'credit-sum',
  'amount-sum',
  'ledger-balance',
  'entry-balance',
  'account-turnover',
  'duplicate-numbers',
  'number-gaps',
  'booking-period',
  'file-period',
];

function entry(journalNo: string, bookingDate: string, debit: number, credit: number): JournalEntry {
  const line = (account: string, d: number, c: number) => ({
    account,
    debit: toGr(d),
    credit: toGr(c),
    currency: null,
    foreignAmount: null,
  });
  return {
    journalNo,
    documentNo: journalNo,
    documentNoKey: null,
    documentKind: null,
    operationDate: null,
    documentDate: null,
    bookingDate: bookingDate as IsoDate,
    counterparty: null,
    counterpartyNip: null,
    counterpartyTaxId: null,
    ksefNumber: null,
    description: '',
    amount: null,
    lines: [line('200-1', debit, 0), line('700-1', 0, credit)],
  };
}

function input(entries: JournalEntry[]): ControlInput {
  return {
    source: { name: 'test.xml', sha256: 'a'.repeat(64) },
    header: { periodStart: '2026-01-01' as IsoDate, periodEnd: '2026-12-31' as IsoDate },
    entries,
    unassignedLines: [],
    lineRecords: entries.length * 2,
    accounts: null,
    control: null,
  };
}

describe('ledger control', () => {
  it('AC-9: the complete JPK_KR passes every check', async () => {
    const report = controlLedger(await load('JPK_KR_2026.xml'), YEAR);

    expect(report.checks.map((c) => c.id)).toEqual(ALL_CHECKS);
    for (const c of report.checks) expect({ id: c.id, result: c.result, findings: c.findings }).toEqual({
      id: c.id,
      result: 'passed',
      findings: [],
    });
    expect(report.result === 'passed').toBe(expected.ok.passed);
    expect(proceedAfterControl(report, null)).toEqual({ ok: true, value: { override: null } });
  });

  it('AC-9: finds unbalanced entries, duplicates, gaps and bookings outside the period', () => {
    const report = controlLedger(
      input([
        entry('1/SP/01/2026', '2026-01-02', 100, 100),
        entry('1/SP/01/2026', '2026-01-03', 50, 50),
        entry('3/SP/01/2026', '2027-01-02', 70, 60),
        entry('1/WB/01/2026', '2025-12-31', 10, 10),
      ]),
      YEAR,
    );

    expect(check(report, 'ledger-balance')).toMatchObject({ result: 'failed', findings: [{ differenceGr: 10 }] });
    expect(check(report, 'entry-balance').findings).toEqual([
      { code: 'unbalanced', journalNo: '3/SP/01/2026', account: null, expected: 70, actual: 60, differenceGr: 10 },
    ]);
    expect(check(report, 'duplicate-numbers').findings).toMatchObject([
      { code: 'duplicate-number', journalNo: '1/SP/01/2026', actual: 2 },
    ]);
    expect(check(report, 'number-gaps').findings).toMatchObject([
      { code: 'number-gap', journalNo: '2/SP/01/2026', expected: 2, actual: 2 },
    ]);
    expect(check(report, 'booking-period').findings.map((f) => f.journalNo)).toEqual(['3/SP/01/2026', '1/WB/01/2026']);
    expect(report.result).toBe('failed');
  });

  it('AC-9: compares account turnover with the lines and flags accounts missing from ZOiS', () => {
    const zero = toGr(0);
    const report = controlLedger({
      ...input([entry('1/SP/01/2026', '2026-01-02', 100, 100)]),
      accounts: [
        {
          account: '200-1',
          openingDebit: zero,
          openingCredit: zero,
          turnoverDebit: toGr(90),
          turnoverCredit: zero,
          closingDebit: toGr(90),
          closingCredit: zero,
        },
      ],
    }, YEAR);

    expect(check(report, 'account-turnover').findings).toEqual([
      { code: 'turnover-debit', journalNo: null, account: '200-1', expected: 90, actual: 100, differenceGr: -10 },
      { code: 'account-not-in-balances', journalNo: null, account: '700-1', expected: null, actual: null, differenceGr: null },
    ]);
  });

  it('AC-10: JPK_KR_2026_niekompletny.xml has 584 lines instead of 585 and points to 1/SP/07/2026 and 730-1', async () => {
    const report = controlLedger(await load('JPK_KR_2026_niekompletny.xml'), YEAR);
    const exp = expected.incomplete;

    expect(report.result === 'passed').toBe(exp.passed);
    expect(check(report, 'line-count').findings).toEqual([
      { code: 'count-mismatch', journalNo: null, account: null, expected: exp.linesInControl, actual: exp.linesInFile, differenceGr: null },
    ]);
    expect(check(report, 'credit-sum').findings[0]).toMatchObject({ actual: exp.creditGr, differenceGr: exp.differenceGr });
    expect(check(report, 'debit-sum').result).toBe('passed');
    expect(check(report, 'ledger-balance').findings).toMatchObject([
      { expected: exp.debitGr, actual: exp.creditGr, differenceGr: exp.differenceGr },
    ]);
    expect(check(report, 'entry-balance').findings).toMatchObject([
      { code: 'unbalanced', journalNo: exp.journalNo, differenceGr: exp.differenceGr },
    ]);
    expect(check(report, 'account-turnover').findings).toMatchObject([
      { code: 'turnover-credit', account: exp.account, differenceGr: exp.differenceGr },
    ]);
    expect(report.journalNos).toEqual([exp.journalNo]);
    expect(report.accounts).toEqual([exp.account]);
  });

  it('AC-10: further work needs the auditor decision with a justification', async () => {
    const report = controlLedger(await load('JPK_KR_2026_niekompletny.xml'), YEAR);
    const override = { by: 'Biegły', at: '2026-12-28T10:00', justification: 'Brakujący wiersz potwierdzony z klientem.' };

    expect(proceedAfterControl(report, null)).toEqual({ ok: false, error: 'decision-required' });
    expect(proceedAfterControl(report, { ...override, justification: '  ' })).toEqual({
      ok: false,
      error: 'justification-required',
    });
    expect(proceedAfterControl(report, override)).toEqual({ ok: true, value: { override } });
  });

  it('AC-11: a check the format cannot support is "not-checked", never "passed"', () => {
    const report = controlLedger(input([entry('A', '2026-01-02', 100, 100)]), YEAR);
    const reasons = Object.fromEntries(
      report.checks.filter((c) => c.result === 'not-checked').map((c) => [c.id, c.notCheckedReason]),
    );

    expect(reasons).toEqual({
      'line-count': 'not-in-format',
      'journal-count': 'not-in-format',
      'debit-sum': 'not-in-format',
      'credit-sum': 'not-in-format',
      'amount-sum': 'missing-entry-amounts',
      'account-turnover': 'no-account-balances',
      'number-gaps': 'unknown-numbering',
    });
    expect(report.result).toBe('not-checked');
    expect(check(report, 'entry-balance').result).toBe('passed');
  });

  it('AC-11: further work after a "not-checked" control needs the auditor decision with a justification', () => {
    const report = controlLedger(input([entry('A', '2026-01-02', 100, 100)]), YEAR);
    const override = { by: 'Biegły', at: '2026-12-28T10:00', justification: 'Księgi z Excela bez sum kontrolnych.' };

    expect(proceedAfterControl(report, null)).toEqual({ ok: false, error: 'decision-required' });
    expect(proceedAfterControl(report, { ...override, justification: '' })).toEqual({
      ok: false,
      error: 'justification-required',
    });
    expect(proceedAfterControl(report, override)).toEqual({ ok: true, value: { override } });
  });

  it('AC-9: reports a gap before a huge entry number as one range', () => {
    const report = controlLedger(
      input([entry('1/SP/01/2026', '2026-01-02', 10, 10), entry('999999999/SP/01/2026', '2026-01-03', 10, 10)]),
      YEAR,
    );

    expect(check(report, 'number-gaps').findings).toEqual([
      { code: 'number-gap', journalNo: '2/SP/01/2026', account: null, expected: 2, actual: 999999998, differenceGr: null },
    ]);
  });

  it.each(['01/SP/01/2026', '0/SP/01/2026'])('AC-11: number %s is "not-checked", not hidden in the series', (no) => {
    const report = controlLedger(input([entry('1/SP/01/2026', '2026-01-02', 10, 10), entry(no, '2026-01-03', 10, 10)]), YEAR);

    expect(check(report, 'number-gaps')).toMatchObject({ result: 'not-checked', notCheckedReason: 'unknown-numbering' });
  });

  it('AC-9: lines without an entry header fail entry balance and count in sums and turnover', () => {
    const base = input([entry('1/SP/01/2026', '2026-01-02', 100, 100)]);
    const line = { account: '700-1', debit: toGr(0), credit: toGr(5), currency: null, foreignAmount: null };
    const report = controlLedger({ ...base, unassignedLines: [{ journalNo: '9/SP/01/2026', line }] }, YEAR);

    expect(check(report, 'entry-balance').findings).toEqual([
      { code: 'unassigned-line', journalNo: '9/SP/01/2026', account: '700-1', expected: null, actual: null, differenceGr: null },
    ]);
    expect(check(report, 'ledger-balance').findings).toMatchObject([{ expected: 100, actual: 105, differenceGr: -5 }]);
    expect(report.journalNos).toEqual(['9/SP/01/2026']);
  });

  it('AC-9: control totals that differ from the file fail with the difference', () => {
    const entries = [entry('1/SP/01/2026', '2026-01-02', 100, 100), entry('2/SP/01/2026', '2026-01-03', 70, 60)];
    const report = controlLedger({
      ...input(entries.map((e) => ({ ...e, amount: toGr(100) }))),
      control: { journalCount: 3, journalAmountSum: toGr(250), lineCount: 4, debitSum: toGr(170), creditSum: toGr(170) },
    }, YEAR);

    expect(check(report, 'line-count').result).toBe('passed');
    expect(check(report, 'debit-sum').result).toBe('passed');
    expect(check(report, 'journal-count').findings).toMatchObject([{ code: 'count-mismatch', expected: 3, actual: 2 }]);
    expect(check(report, 'amount-sum').findings).toMatchObject([{ code: 'sum-mismatch', differenceGr: 50 }]);
    expect(check(report, 'credit-sum').findings).toEqual([
      { code: 'sum-mismatch', journalNo: null, account: null, expected: 170, actual: 160, differenceGr: 10 },
      { code: 'unbalanced', journalNo: '2/SP/01/2026', account: null, expected: 70, actual: 60, differenceGr: 10 },
    ]);
  });

  it.each(['JPK_KR_2026.xml', 'JPK_KR_PD_2026.xml', 'JPK_KR_2026_niekompletny.xml'])(
    'AC-73: %s passes the engagement period check for the engagement of the file year',
    async (name) => {
      const ledger = name.startsWith('JPK_KR_PD') ? await loadPd(name) : await load(name);
      const report = controlLedger(ledger, YEAR);

      expect({
        start: ledger.header.periodStart,
        end: ledger.header.periodEnd,
      }).toEqual(expected.filePeriod);
      expect(check(report, 'file-period')).toEqual({
        id: 'file-period',
        result: 'passed',
        notCheckedReason: null,
        findings: [],
      });
    },
  );

  it.each([
    ['another year', period('2025-01-01', '2025-12-31'), ['start', 'end']],
    ['part of the file year', period('2026-01-01', '2026-06-30'), ['end']],
  ])(
    'AC-73: an engagement for %s fails with both periods and evidence from the file header',
    async (_, engagement, differing) => {
      const ledger = await load('JPK_KR_2026.xml');
      const report = controlLedger(ledger, engagement);

      expect(report.result).toBe('failed');
      expect(check(report, 'booking-period').result).toBe('passed');
      const field = (name: string) => ({
        kind: 'document-field',
        file: { name: 'JPK_KR_2026.xml', sha256: ledger.source.sha256 },
        field: name,
        location: { kind: 'xml', path: `Naglowek/${name}` },
      });
      expect(check(report, 'file-period')).toEqual({
        id: 'file-period',
        result: 'failed',
        notCheckedReason: null,
        findings: [
          {
            code: 'period-mismatch',
            journalNo: null,
            account: null,
            expected: null,
            actual: null,
            differenceGr: null,
            period: {
              engagement,
              file: expected.filePeriod,
              differing,
              evidence: [field('DataOd'), field('DataDo')],
            },
          },
        ],
      });
      expect(proceedAfterControl(report, null)).toEqual({
        ok: false,
        error: 'decision-required',
      });
    },
  );

  it('AC-74: without a file period the check is not checked and booking dates use the engagement period', () => {
    const report = controlLedger(
      {
        ...input([entry('1/SP/01/2026', '2026-01-02', 10, 10), entry('2/SP/01/2026', '2026-07-01', 10, 10)]),
        header: null,
      },
      period('2026-01-01', '2026-06-30'),
    );

    expect(check(report, 'file-period')).toMatchObject({
      result: 'not-checked',
      notCheckedReason: 'no-file-period',
    });
    expect(check(report, 'booking-period').findings.map((f) => f.journalNo)).toEqual(['2/SP/01/2026']);
  });

  it('AC-75: the same ledger with another engagement period gives a new result', async () => {
    const ledger = await load('JPK_KR_2026.xml');
    expect(controlLedger(ledger, YEAR).result).toBe('passed');
    expect(controlLedger(ledger, period('2025-01-01', '2025-12-31')).result).toBe('failed');
    expect(controlLedger(ledger, YEAR)).toEqual(controlLedger(ledger, YEAR));
  });
});
