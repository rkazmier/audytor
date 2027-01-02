import { createReadStream, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildPopulation,
  createEngineRegistry,
  currentReconciliation,
  EMPTY_RECONCILIATION_HISTORY,
  importExcel,
  importJpkKr,
  importJpkKrPd,
  proceedAfterReconciliation,
  proposeMapping,
  readWorkbook,
  recordReconciliation,
  recordReconciliationDecision,
  reconcileStatement,
  RunLog,
  toGr,
  validate,
  type JournalEntry,
  type ReconciliationHistory,
  type StatementReconciliation,
} from '../src/index';

const testData = (path: string): URL => new URL(`../../../test-data/${path}`, import.meta.url);
const population = (
  JSON.parse(readFileSync(testData('expected/samples.json'), 'utf8')) as { population: { sumGr: number } }
).population;
const STATEMENT = toGr(population.sumGr);
const ACCOUNTS = ['700-1', '730-1'];
const who = { by: 'Biegły A', at: '2027-01-02T10:00:00' };

const ledgers = new Map<string, readonly JournalEntry[]>();
beforeAll(async () => {
  for (const [name, read] of [
    ['JPK_KR_2026.xml', importJpkKr],
    ['JPK_KR_PD_2026.xml', importJpkKrPd],
  ] as const) {
    const ledger = await read(createReadStream(testData(`1_Ksiegi/${name}`)), { fileName: name });
    if (!ledger.ok) throw new Error(JSON.stringify(ledger.error));
    ledgers.set(name, ledger.value.entries);
  }
  const bytes = readFileSync(testData('1_Ksiegi/Ksiegi_2026.xlsx'));
  const book = readWorkbook(bytes);
  if (!book.ok) throw new Error('workbook');
  const profile = proposeMapping(book.value.find((sheet) => sheet.name === 'Zapisy')!, 'Księgi FK')!.profile;
  const excel = importExcel(bytes, { fileName: 'Ksiegi_2026.xlsx', profile });
  if (!excel.ok) throw new Error(JSON.stringify(excel.error));
  ledgers.set('Ksiegi_2026.xlsx', excel.value.entries);
});

const reconcile = (accounts: readonly string[], amount: number | null, file = 'JPK_KR_PD_2026.xml'): StatementReconciliation =>
  reconcileStatement(buildPopulation(ledgers.get(file)!, accounts), amount === null ? null : toGr(amount));

function decide(history: ReconciliationHistory, justification: string): ReconciliationHistory {
  const result = recordReconciliationDecision(history, { ...who, justification });
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

describe('statement reconciliation (SPEC-001)', () => {
  it('AC-56: shows the sum of each selected account, the total and statement minus accounts to the grosz', () => {
    const result = reconcile(ACCOUNTS, STATEMENT + 1);
    expect(result.statementAmount).toBe(STATEMENT + 1);
    expect(result.accounts.map((total) => total.account)).toEqual(ACCOUNTS);
    expect(result.accountsSum).toBe(result.accounts[0]!.sum + result.accounts[1]!.sum);
    expect(result.difference).toBe(1);
    expect(result.accounts.map((total) => total.itemCount)).toEqual([expect.any(Number), expect.any(Number)]);
    expect(result.accounts[0]!.itemCount + result.accounts[1]!.itemCount).toBe(127);
  });

  it.each(['JPK_KR_2026.xml', 'JPK_KR_PD_2026.xml', 'Ksiegi_2026.xlsx'])(
    'AC-57: 7 236 646,34 zł gives 700-1 3 621 796,80 zł, 730-1 3 614 849,54 zł, difference 0,00 zł, passed (%s)',
    (file) => {
      expect(reconcile(ACCOUNTS, STATEMENT, file)).toEqual({
        statementAmount: 723_664_634,
        accounts: [
          { account: '700-1', itemCount: expect.any(Number), sum: 362_179_680 },
          { account: '730-1', itemCount: expect.any(Number), sum: 361_484_954 },
        ],
        accountsSum: 723_664_634,
        difference: 0,
        result: 'passed',
      });
      expect(reconcile(ACCOUNTS, STATEMENT, file)).toEqual(reconcile(ACCOUNTS, STATEMENT));
    },
  );

  it('AC-58: only 700-1 gives a difference of 3 614 849,54 zł and failed; accounts are not added to close it', () => {
    const result = reconcile(['700-1'], STATEMENT);
    expect(result.difference).toBe(361_484_954);
    expect(result.result).toBe('failed');
    expect(result.accounts.map((total) => total.account)).toEqual(['700-1']);
  });

  it.each([1, -1])('AC-58: a difference of %i grosz fails and is shown', (delta) => {
    const result = reconcile(ACCOUNTS, STATEMENT + delta);
    expect(result).toMatchObject({ difference: delta, result: 'failed' });
  });

  it('AC-58: a selected account without items is shown with 0,00 zł', () => {
    const result = reconcile([...ACCOUNTS, '799-9'], STATEMENT);
    expect(result.accounts[2]).toEqual({ account: '799-9', itemCount: 0, sum: 0 });
    expect(result.result).toBe('passed');
  });

  it('AC-59: without a statement amount the result is not-checked', () => {
    expect(reconcile(ACCOUNTS, null)).toMatchObject({ statementAmount: null, difference: null, result: 'not-checked' });
  });

  it.each([
    ['failed', ['700-1'], STATEMENT],
    ['not-checked', ACCOUNTS, null],
  ] as const)('AC-59: %s requires the auditor’s decision with justification (as AC-10, AC-11)', (_, accounts, amount) => {
    const history = recordReconciliation(EMPTY_RECONCILIATION_HISTORY, reconcile(accounts, amount));
    expect(proceedAfterReconciliation(history)).toEqual({ ok: false, error: 'decision-required' });
    expect(recordReconciliationDecision(history, { ...who, justification: '  ' })).toEqual({
      ok: false,
      error: 'justification-required',
    });
    const decided = decide(history, 'Różnica wyjaśniona z księgowym: konto 730-1 poza przychodami.');
    const proceed = proceedAfterReconciliation(decided);
    expect(proceed.ok && proceed.value.override).toEqual({ ...who, justification: 'Różnica wyjaśniona z księgowym: konto 730-1 poza przychodami.' });
  });

  it('AC-59: passed needs no decision; no reconciliation yet blocks further work', () => {
    const history = recordReconciliation(EMPTY_RECONCILIATION_HISTORY, reconcile(ACCOUNTS, STATEMENT));
    expect(proceedAfterReconciliation(history)).toMatchObject({ ok: true, value: { resultSeq: 1, override: null } });
    expect(recordReconciliationDecision(history, { ...who, justification: 'x' })).toEqual({ ok: false, error: 'decision-not-required' });
    expect(proceedAfterReconciliation(EMPTY_RECONCILIATION_HISTORY)).toEqual({ ok: false, error: 'no-result' });
    expect(recordReconciliationDecision(EMPTY_RECONCILIATION_HISTORY, { ...who, justification: 'x' })).toEqual({
      ok: false,
      error: 'no-result',
    });
  });

  it('AC-60: changing the accounts or the amount invalidates the previous result and decision; history keeps both', () => {
    let history = recordReconciliation(EMPTY_RECONCILIATION_HISTORY, reconcile(['700-1'], STATEMENT));
    history = decide(history, 'Uzasadnienie 1');
    history = recordReconciliation(history, reconcile(ACCOUNTS, STATEMENT - 100));
    expect(currentReconciliation(history)).toMatchObject({ resultSeq: 3, override: null, reconciliation: { difference: -100 } });
    expect(proceedAfterReconciliation(history)).toEqual({ ok: false, error: 'decision-required' });

    history = decide(history, 'Uzasadnienie 2');
    history = recordReconciliation(history, reconcile(ACCOUNTS, null));
    expect(proceedAfterReconciliation(history)).toEqual({ ok: false, error: 'decision-required' });

    expect(history.events.map((event) => [event.seq, event.kind])).toEqual([
      [1, 'result'],
      [2, 'decision'],
      [3, 'result'],
      [4, 'decision'],
      [5, 'result'],
    ]);
    expect(history.events[1]).toMatchObject({ resultSeq: 1, override: { justification: 'Uzasadnienie 1' } });
    expect(history.events[3]).toMatchObject({ resultSeq: 3, override: { justification: 'Uzasadnienie 2' } });
    expect(Object.isFrozen(history.events)).toBe(true);
    expect(Object.isFrozen(history.events[1])).toBe(true);
  });

  it('AC-60: the same accounts and amount again keep the current result and decision', () => {
    let history = recordReconciliation(EMPTY_RECONCILIATION_HISTORY, reconcile(['700-1'], STATEMENT));
    history = decide(history, 'Uzasadnienie');
    const again = recordReconciliation(history, reconcile(['700-1'], STATEMENT));
    expect(again).toBe(history);
    expect(proceedAfterReconciliation(again).ok).toBe(true);
  });

  it('AC-56: the statement-reconciliation tool is registered and its run is logged (SPEC-002)', async () => {
    const registry = createEngineRegistry();
    const tool = registry.get('statement-reconciliation')!;
    const log = RunLog.empty();
    const value = { entries: ledgers.get('JPK_KR_PD_2026.xml') };
    const parameters = { accounts: ACCOUNTS, statementAmountGr: population.sumGr };
    const run = await log.run(registry, 'statement-reconciliation', {
      parameters,
      inputs: [{ kind: 'data', name: 'księgi', value }],
      ...who,
    });
    if (!run.ok) throw new Error(JSON.stringify(run.error));
    expect(run.value.record).toMatchObject({ seq: 1, tool: 'statement-reconciliation', outcome: 'success', parameters });
    expect(run.value.value).toEqual(reconcile(ACCOUNTS, STATEMENT));
    expect(validate(tool.result, run.value.value)).toBeNull();

    const empty = await log.run(registry, 'statement-reconciliation', {
      parameters: { accounts: ACCOUNTS, statementAmountGr: null },
      inputs: [{ kind: 'data', name: 'księgi', value }],
      ...who,
    });
    expect(empty.ok && empty.value.value).toMatchObject({ result: 'not-checked' });
    const wrong = await log.run(registry, 'statement-reconciliation', {
      parameters: { accounts: ACCOUNTS, statementAmountGr: 1.5 },
      inputs: [{ kind: 'data', name: 'księgi', value }],
      ...who,
    });
    expect(wrong.ok && wrong.value.record.error).toMatchObject({ code: 'invalid-parameters', field: 'statementAmountGr' });
  });
});
