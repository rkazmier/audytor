import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createEngineRegistry,
  RunLog,
  summarizeMisstatements,
  toGr,
  validate,
  type Decision,
  type MisstatementInput,
  type MisstatementSummary,
  type ProposedStatus,
  type TestedItem,
  type Thresholds,
} from '../src/index';

const testData = (path: string): URL => new URL(`../../../test-data/${path}`, import.meta.url);

interface Case {
  id: string;
  journalNo: string | null;
  ledgerNetGr: number | null;
  status: string;
  effectGr: number;
}
const cases = (JSON.parse(readFileSync(testData('expected/cases.json'), 'utf8')) as Case[]).filter((item) => item.journalNo !== null);
const journalOf = (id: string): string => cases.find((item) => item.id === id)!.journalNo!;
const STATUS: Record<string, ProposedStatus> = { Zgodna: 'match', Różnica: 'difference', 'Brak dokumentu': 'missing', Nieczytelna: 'unreadable' };

/** Progi z zakładki „Zlecenie” przykładowego arkusza (wartości testowe, nie zalecenie). */
const THRESHOLDS: Thresholds = {
  overallMateriality: toGr(40_000_000),
  performanceMateriality: toGr(30_000_000),
  clearlyTrivialThreshold: toGr(500_000),
};
const ITEMS: TestedItem[] = cases.map((item) => ({ journalNo: item.journalNo!, revenueAmount: toGr(item.ledgerNetGr!), proposedStatus: STATUS[item.status]! }));
const NO_EVIDENCE = ['T05', 'T07', 'T16'];

const decision = (journalNo: string, overrides: Partial<Decision> = {}): Decision => ({
  journalNo,
  kind: 'approved',
  misstatement: toGr(0),
  closure: null,
  by: 'Biegły A',
  at: '2027-01-02T10:00:00',
  comment: '',
  ...overrides,
});

/** Decyzje z zakładki „Test” przykładowego arkusza: T05, T07 i T16 „do wyjaśnienia”, reszta zatwierdzona z kwotą `effectGr`. */
const SHEET_DECISIONS: Decision[] = cases.map((item) =>
  NO_EVIDENCE.includes(item.id)
    ? decision(item.journalNo!, { kind: 'to-clarify', misstatement: null })
    : decision(item.journalNo!, { misstatement: toGr(item.effectGr) }),
);

function summarize(overrides: Partial<MisstatementInput> = {}): MisstatementSummary {
  const result = summarizeMisstatements({ items: ITEMS, decisions: SHEET_DECISIONS, thresholds: THRESHOLDS, ...overrides });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

const replace = (id: string, overrides: Partial<Decision>): Decision[] =>
  SHEET_DECISIONS.map((item) => (item.journalNo === journalOf(id) ? { ...item, ...overrides } : item));

describe('misstatements (SPEC-001)', () => {
  it('AC-30: decisions as in the example sheet give 230 568,15 zł, 230 565,15 zł from the 5 000 zł threshold and 411 900,00 zł unexplained', () => {
    const summary = summarize();
    expect(summary.misstatements).toBe(23_056_815);
    expect(summary.fromThreshold).toBe(23_056_515);
    expect(summary.unexplained).toBe(41_190_000);
    expect(summary.belowThreshold).toEqual({ sum: 300, count: 1 });
    expect(summary.items.filter((item) => item.belowThreshold).map((item) => item.journalNo)).toEqual([journalOf('T10')]);
    expect(summary.awaitingClosure).toEqual(NO_EVIDENCE.map(journalOf));
    expect(summary.undecided).toEqual([]);
  });

  it('AC-30: closing T05, T07 and T16 as full misstatements gives 642 468,15 zł and 0,00 zł unexplained (AC-66)', () => {
    const decisions = SHEET_DECISIONS.map((item) =>
      NO_EVIDENCE.map(journalOf).includes(item.journalNo) ? { ...item, kind: 'approved' as const, closure: { kind: 'full-misstatement' as const } } : item,
    );
    const summary = summarize({ decisions });
    expect(summary.misstatements).toBe(64_246_815);
    expect(summary.unexplained).toBe(0);
    expect(summary.awaitingClosure).toEqual([]);
    expect(summary.items.find((item) => item.journalNo === journalOf('T07'))!.misstatement).toBe(25_000_000);
  });

  it('AC-30: an alternative procedure clears the unexplained amount; an approved item without evidence stays unexplained until closure', () => {
    const t05 = journalOf('T05');
    const approved = summarize({ decisions: replace('T05', { kind: 'approved', misstatement: toGr(0) }) });
    expect(approved.unexplained).toBe(41_190_000);
    expect(approved.awaitingClosure).toContain(t05);
    const evidence = { kind: 'file' as const, name: 'potwierdzenie.pdf', sha256: 'a'.repeat(64) };
    const closed = summarize({
      decisions: replace('T05', { kind: 'approved', misstatement: toGr(0), closure: { kind: 'alternative-procedure', description: 'Potwierdzenie salda', evidence } }),
    });
    expect(closed.unexplained).toBe(41_190_000 - 8_840_000);
    expect(closed.misstatements).toBe(23_056_815);
    expect(closed.awaitingClosure).not.toContain(t05);
  });

  it('AC-29: an item without a decision is not in the sums and is listed as undecided', () => {
    const t01 = journalOf('T01');
    const summary = summarize({ decisions: SHEET_DECISIONS.filter((item) => item.journalNo !== t01) });
    expect(summary.undecided).toEqual([t01]);
    expect(summary.misstatements).toBe(23_056_815 - 900_000);
    expect(summary.unexplained).toBe(41_190_000);
    expect(summary.items.map((item) => item.journalNo)).not.toContain(t01);
  });

  it('AC-66: an item without evidence is unexplained from the comparison until closure, also without a decision (answer A in #49)', () => {
    const t05 = journalOf('T05');
    const summary = summarize({ decisions: SHEET_DECISIONS.filter((item) => item.journalNo !== t05) });
    expect(summary.undecided).toEqual([t05]);
    expect(summary.awaitingClosure).toEqual(NO_EVIDENCE.map(journalOf));
    expect(summary.unexplained).toBe(41_190_000);
    expect(summary.items.find((item) => item.journalNo === t05)).toEqual({ journalNo: t05, decision: null, misstatement: 0, unexplained: 8_840_000, belowThreshold: false });
    const none = summarize({ decisions: [] });
    expect(none).toMatchObject({ misstatements: 0, fromThreshold: 0, unexplained: 41_190_000, undecided: ITEMS.map((item) => item.journalNo) });
    expect(none.awaitingClosure).toEqual(NO_EVIDENCE.map(journalOf));
    expect(none.overallMateriality).toEqual({ threshold: 40_000_000, compared: 41_190_000, exceeded: true });
  });

  it('AC-29: "to clarify" and "rejected" put the full entry amount in unexplained, not in misstatements', () => {
    const toClarify = summarize({ decisions: replace('T01', { kind: 'to-clarify', misstatement: null }) });
    expect(toClarify.misstatements).toBe(23_056_815 - 900_000);
    expect(toClarify.unexplained).toBe(41_190_000 + 15_460_000);
    const rejected = summarize({ decisions: replace('T01', { kind: 'rejected', misstatement: null, comment: 'Faktura nie potwierdza sprzedaży' }) });
    expect(rejected.items.find((item) => item.journalNo === journalOf('T01'))).toMatchObject({ decision: 'rejected', misstatement: 0, unexplained: 15_460_000 });
  });

  it('AC-29: a rejected decision needs a comment; the amount is entered only with an approved decision', () => {
    const t01 = journalOf('T01');
    const run = (decisions: Decision[]) => summarizeMisstatements({ items: ITEMS, decisions, thresholds: THRESHOLDS });
    expect(run(replace('T01', { kind: 'rejected', misstatement: null, comment: '  ' }))).toEqual({ ok: false, error: { code: 'comment-required', subject: t01 } });
    expect(run(replace('T01', { kind: 'to-clarify' }))).toEqual({ ok: false, error: { code: 'misstatement-not-allowed', subject: t01 } });
    expect(run(replace('T01', { misstatement: null }))).toEqual({ ok: false, error: { code: 'misstatement-required', subject: t01 } });
    expect(run(replace('T01', { misstatement: 1.5 as never }))).toEqual({ ok: false, error: { code: 'invalid-amount', subject: t01 } });
    expect(run([...SHEET_DECISIONS, decision(t01)])).toEqual({ ok: false, error: { code: 'duplicate-decision', subject: t01 } });
    expect(run([decision('99/XX/01/2026')])).toEqual({ ok: false, error: { code: 'unknown-item', subject: '99/XX/01/2026' } });
  });

  it('AC-30: closure is only for an approved item without evidence and needs a description and evidence (AC-66)', () => {
    const run = (decisions: Decision[]) => summarizeMisstatements({ items: ITEMS, decisions, thresholds: THRESHOLDS });
    const full = { kind: 'full-misstatement' as const };
    expect(run(replace('T01', { closure: full }))).toMatchObject({ ok: false, error: { code: 'closure-not-allowed' } });
    expect(run(replace('T05', { kind: 'to-clarify', misstatement: null, closure: full }))).toMatchObject({ ok: false, error: { code: 'closure-not-allowed' } });
    expect(run(replace('T05', { kind: 'approved', misstatement: toGr(1), closure: full }))).toMatchObject({ ok: false, error: { code: 'misstatement-not-allowed' } });
    const alternative = (description: string, text: string): Decision[] =>
      replace('T05', { kind: 'approved', misstatement: toGr(0), closure: { kind: 'alternative-procedure', description, evidence: { kind: 'description', text } } });
    expect(run(alternative('', 'Umowa nr 5'))).toMatchObject({ ok: false, error: { code: 'closure-incomplete' } });
    expect(run(alternative('Potwierdzenie', ' '))).toMatchObject({ ok: false, error: { code: 'closure-incomplete' } });
    expect(run(alternative('Potwierdzenie', 'Umowa nr 5')).ok).toBe(true);
  });

  it('AC-30: the threshold compares the absolute value; an amount equal to the threshold is counted', () => {
    const summary = summarize({ decisions: replace('T10', { misstatement: toGr(-500_000) }) });
    expect(summary.fromThreshold).toBe(23_056_515 - 500_000);
    expect(summary.belowThreshold).toEqual({ sum: 0, count: 0 });
    const understated = summarize({ decisions: replace('T10', { misstatement: toGr(-300) }) });
    expect(understated.belowThreshold).toEqual({ sum: -300, count: 1 });
  });

  it('AC-31: materiality comparisons are signals as in the example sheet, without a conclusion', () => {
    const summary = summarize();
    expect(summary.performanceMateriality).toEqual({ threshold: 30_000_000, compared: 23_056_515, exceeded: false });
    expect(summary.overallMateriality).toEqual({ threshold: 40_000_000, compared: 23_056_515 + 41_190_000, exceeded: true });
    expect(Object.keys(summary)).not.toContain('conclusion');
    const atThreshold = summarize({ thresholds: { ...THRESHOLDS, performanceMateriality: toGr(23_056_515) } });
    expect(atThreshold.performanceMateriality.exceeded).toBe(false);
  });

  it('AC-31: thresholds must be non-negative amounts in grosze', () => {
    const result = summarizeMisstatements({ items: ITEMS, decisions: [], thresholds: { ...THRESHOLDS, overallMateriality: toGr(-1) } });
    expect(result).toEqual({ ok: false, error: { code: 'invalid-threshold', subject: 'overallMateriality' } });
  });

  it('AC-29: the misstatements tool runs through the run log and its result matches the schema', async () => {
    const registry = createEngineRegistry();
    const result = await RunLog.empty().run(registry, 'misstatements', {
      parameters: { decisions: SHEET_DECISIONS, thresholds: THRESHOLDS },
      inputs: [{ kind: 'data', name: 'comparison', value: { comparisons: ITEMS } }],
      by: 'Biegły A',
      at: '2027-01-02T10:00:00',
    });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(result.value.record).toMatchObject({ seq: 1, tool: 'misstatements', outcome: 'success' });
    expect(validate(registry.get('misstatements')!.result, result.value.value)).toBeNull();
    expect(result.value.value).toEqual(summarize());
  });
});
