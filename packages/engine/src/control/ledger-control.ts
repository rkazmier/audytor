/**
 * Kontrola kompletności ksiąg (SPEC-001, AC-9 – AC-11, AC-73 – AC-75).
 * Każda kontrola ma wynik: zaliczona, błąd albo niesprawdzona. Kontrola, której danych format
 * nie zawiera, jest niesprawdzona, a nie zaliczona. Błąd wskazuje konkretne zapisy i konta.
 */
import type { IsoDate } from '../core/date';
import { addGr, toGr, type Gr } from '../core/money';
import { err, ok, type Result } from '../core/result';
import type { AccountBalance, CheckResult, EntryLine, JournalEntry } from '../core/types';
import type { DocumentFieldEvidence, FileRef } from '../findings/finding';

export type LedgerCheckId =
  | 'line-count'
  | 'journal-count'
  | 'debit-sum'
  | 'credit-sum'
  | 'amount-sum'
  | 'ledger-balance'
  | 'entry-balance'
  | 'account-turnover'
  | 'duplicate-numbers'
  | 'number-gaps'
  | 'booking-period'
  | 'file-period';

/** Okres zlecenia albo okres z pliku: daty `RRRR-MM-DD` włącznie. */
export interface DatePeriod {
  readonly start: IsoDate;
  readonly end: IsoDate;
}

/**
 * Powód wyniku „niesprawdzone”:
 * - `not-in-format`: format nie podaje wartości kontrolnej,
 * - `missing-entry-amounts`: format nie podaje kwot operacji wszystkich zapisów,
 * - `no-account-balances`: brak obrotów kont (ZOiS),
 * - `unknown-numbering`: numery zapisów nie mają postaci `liczba/seria`,
 * - `no-file-period`: format nie podaje okresu ksiąg (Excel, AC-74).
 */
export type NotCheckedReason =
  | 'not-in-format'
  | 'missing-entry-amounts'
  | 'no-account-balances'
  | 'unknown-numbering'
  | 'no-file-period';

/**
 * Pojedyncza niezgodność. `expected` i `actual` to liczba wierszy lub kwota w groszach;
 * `differenceGr` = `expected - actual` dla kwot. Dla `number-gap` `journalNo` to pierwszy brakujący
 * numer, a `expected` i `actual` to pierwszy i ostatni brakujący numer w serii (zakres luki).
 * `period-mismatch` (AC-73) ma też `period`: okres zlecenia, okres z pliku, różniące się daty i dowód.
 */
export interface ControlFinding {
  readonly code:
    | 'count-mismatch'
    | 'sum-mismatch'
    | 'unbalanced'
    | 'unassigned-line'
    | 'entry-without-lines'
    | 'turnover-debit'
    | 'turnover-credit'
    | 'account-not-in-balances'
    | 'duplicate-number'
    | 'number-gap'
    | 'booking-outside-period'
    | 'period-mismatch';
  readonly journalNo: string | null;
  readonly account: string | null;
  readonly expected: number | null;
  readonly actual: number | null;
  readonly differenceGr: Gr | null;
  readonly period?: PeriodMismatch;
}

/** Niezgodność okresu pliku z okresem zlecenia (AC-73). Okres zlecenia pochodzi z danych zlecenia. */
export interface PeriodMismatch {
  readonly engagement: DatePeriod;
  readonly file: DatePeriod;
  /** Które daty się różnią: początek, koniec albo obie. */
  readonly differing: readonly ('start' | 'end')[];
  /** Pola `Naglowek/DataOd` i `Naglowek/DataDo` pliku (SPEC-002, AC-42). */
  readonly evidence: readonly DocumentFieldEvidence[];
}

export interface LedgerCheck {
  readonly id: LedgerCheckId;
  readonly result: CheckResult;
  readonly notCheckedReason: NotCheckedReason | null;
  readonly findings: readonly ControlFinding[];
}

export interface LedgerControlReport {
  readonly checks: readonly LedgerCheck[];
  /** Błąd, gdy choć jedna kontrola ma błąd; niesprawdzone, gdy choć jedna nie została wykonana. */
  readonly result: CheckResult;
  /** Zapisy i konta wskazane w niezgodnościach, bez powtórzeń, w kolejności wystąpienia. */
  readonly journalNos: readonly string[];
  readonly accounts: readonly string[];
}

/**
 * Dane wejściowe kontroli; `Ledger` z importu JPK spełnia ten typ. `null` = format nie podaje
 * (`header: null` dla Excela: daty księgowania porównujemy wtedy z okresem zlecenia, AC-74).
 */
export interface ControlInput {
  readonly source: FileRef;
  readonly header: { readonly periodStart: IsoDate; readonly periodEnd: IsoDate } | null;
  readonly entries: readonly JournalEntry[];
  readonly unassignedLines: readonly { readonly journalNo: string; readonly line: EntryLine }[];
  readonly lineRecords: number;
  readonly accounts: readonly AccountBalance[] | null;
  readonly control: {
    readonly journalCount: number | null;
    readonly journalAmountSum: Gr | null;
    readonly lineCount: number | null;
    readonly debitSum: Gr | null;
    readonly creditSum: Gr | null;
  } | null;
}

/** `engagement` to okres zlecenia; jego zmiana wymaga ponownej kontroli i nowej decyzji (AC-75). */
export function controlLedger(input: ControlInput, engagement: DatePeriod): LedgerControlReport {
  const filePeriod = input.header && { start: input.header.periodStart, end: input.header.periodEnd };
  const bookingPeriod = filePeriod ?? engagement;
  const allLines = [...input.entries.flatMap((entry) => entry.lines), ...input.unassignedLines.map((u) => u.line)];
  const debit = addGr(...allLines.map((line) => line.debit));
  const credit = addGr(...allLines.map((line) => line.credit));
  const control = input.control;
  const amounts = input.entries.map((entry) => entry.amount);

  const checks: LedgerCheck[] = [
    countCheck('line-count', control?.lineCount ?? null, input.lineRecords),
    countCheck('journal-count', control?.journalCount ?? null, input.entries.length),
    sumCheck('debit-sum', control?.debitSum ?? null, debit, imbalanceSide(input, 'debit')),
    sumCheck('credit-sum', control?.creditSum ?? null, credit, imbalanceSide(input, 'credit')),
    amounts.every((amount) => amount !== null)
      ? sumCheck('amount-sum', control?.journalAmountSum ?? null, addGr(...amounts), [])
      : notChecked('amount-sum', 'missing-entry-amounts'),
    checked('ledger-balance', debit === credit ? [] : [amountFinding('unbalanced', null, null, debit, credit)]),
    checked('entry-balance', entryBalanceFindings(input)),
    accountTurnoverCheck(input.accounts, linesByAccount(input)),
    checked('duplicate-numbers', duplicateFindings(input.entries)),
    numberGapCheck(input.entries),
    checked(
      'booking-period',
      input.entries
        .filter((e) => e.bookingDate < bookingPeriod.start || e.bookingDate > bookingPeriod.end)
        .map((e) => finding('booking-outside-period', e.journalNo, null, null, null)),
    ),
    filePeriod === null
      ? notChecked('file-period', 'no-file-period')
      : engagementPeriodCheck(input.source, filePeriod, engagement),
  ];

  const findings = checks.flatMap((check) => check.findings);
  return {
    checks,
    result: checks.some((c) => c.result === 'failed')
      ? 'failed'
      : checks.some((c) => c.result === 'not-checked')
        ? 'not-checked'
        : 'passed',
    journalNos: unique(findings.map((f) => f.journalNo)),
    accounts: unique(findings.map((f) => f.account)),
  };
}

/**
 * Decyzja biegłego o dalszej pracy mimo błędu albo niewykonanej kontroli.
 * Osobę i czas przekazuje interfejs.
 */
export interface ControlOverride {
  readonly by: string;
  readonly at: string;
  readonly justification: string;
}

export type ProceedError = 'decision-required' | 'justification-required';

/**
 * Czy można przejść do zbioru przychodów (AC-10, AC-11). Gdy nie wszystkie kontrole są zaliczone
 * (błąd albo niesprawdzone), potrzebna jest decyzja biegłego z niepustym uzasadnieniem;
 * zwracamy ją, żeby trafiła do historii projektu.
 */
export function proceedAfterControl(
  report: LedgerControlReport,
  override: ControlOverride | null,
): Result<{ readonly override: ControlOverride | null }, ProceedError> {
  if (report.result === 'passed') return ok({ override: null });
  if (override === null) return err('decision-required');
  if (override.justification.trim() === '') return err('justification-required');
  return ok({ override });
}

function finding(
  code: ControlFinding['code'],
  journalNo: string | null,
  account: string | null,
  expected: number | null,
  actual: number | null,
): ControlFinding {
  return { code, journalNo, account, expected, actual, differenceGr: null };
}

function amountFinding(
  code: ControlFinding['code'],
  journalNo: string | null,
  account: string | null,
  expected: Gr,
  actual: Gr,
): ControlFinding {
  return { code, journalNo, account, expected, actual, differenceGr: toGr(expected - actual) };
}

function checked(id: LedgerCheckId, findings: readonly ControlFinding[]): LedgerCheck {
  return { id, result: findings.length === 0 ? 'passed' : 'failed', notCheckedReason: null, findings };
}

function notChecked(id: LedgerCheckId, reason: NotCheckedReason): LedgerCheck {
  return { id, result: 'not-checked', notCheckedReason: reason, findings: [] };
}

function countCheck(id: LedgerCheckId, expected: number | null, actual: number): LedgerCheck {
  if (expected === null) return notChecked(id, 'not-in-format');
  return checked(id, expected === actual ? [] : [finding('count-mismatch', null, null, expected, actual)]);
}

/** Przy niezgodnej sumie wskazujemy też niezbilansowane zapisy, które ją tłumaczą. */
function sumCheck(id: LedgerCheckId, expected: Gr | null, actual: Gr, hints: readonly ControlFinding[]): LedgerCheck {
  if (expected === null) return notChecked(id, 'not-in-format');
  if (expected === actual) return checked(id, []);
  return checked(id, [amountFinding('sum-mismatch', null, null, expected, actual), ...hints]);
}

function sides(lines: readonly EntryLine[]): { debit: Gr; credit: Gr } {
  return { debit: addGr(...lines.map((l) => l.debit)), credit: addGr(...lines.map((l) => l.credit)) };
}

/** Zapisy, w których dana strona jest mniejsza od przeciwnej; tłumaczą niezgodną sumę. */
function imbalanceSide(input: ControlInput, side: 'debit' | 'credit'): ControlFinding[] {
  return input.entries.flatMap((entry) => {
    const { debit, credit } = sides(entry.lines);
    const short = side === 'debit' ? debit < credit : credit < debit;
    return short ? [amountFinding('unbalanced', entry.journalNo, null, debit, credit)] : [];
  });
}

function entryBalanceFindings(input: ControlInput): ControlFinding[] {
  const findings: ControlFinding[] = [];
  for (const entry of input.entries) {
    if (entry.lines.length === 0) {
      findings.push(finding('entry-without-lines', entry.journalNo, null, null, null));
      continue;
    }
    const { debit, credit } = sides(entry.lines);
    if (debit !== credit) findings.push(amountFinding('unbalanced', entry.journalNo, null, debit, credit));
  }
  for (const { journalNo, line } of input.unassignedLines) {
    findings.push(finding('unassigned-line', journalNo, line.account, null, null));
  }
  return findings;
}

function linesByAccount(input: ControlInput): Map<string, { debit: Gr; credit: Gr }> {
  const totals = new Map<string, { debit: Gr; credit: Gr }>();
  const add = (line: EntryLine): void => {
    const sum = totals.get(line.account) ?? { debit: toGr(0), credit: toGr(0) };
    totals.set(line.account, { debit: addGr(sum.debit, line.debit), credit: addGr(sum.credit, line.credit) });
  };
  input.entries.forEach((entry) => entry.lines.forEach(add));
  input.unassignedLines.forEach((u) => add(u.line));
  return totals;
}

/** Obroty z ZOiS porównujemy z sumą wierszy zapisów na każdym koncie. */
function accountTurnoverCheck(
  accounts: readonly AccountBalance[] | null,
  totals: Map<string, { debit: Gr; credit: Gr }>,
): LedgerCheck {
  if (accounts === null || accounts.length === 0) return notChecked('account-turnover', 'no-account-balances');
  const findings: ControlFinding[] = [];
  const known = new Set<string>();
  for (const balance of accounts) {
    known.add(balance.account);
    const sum = totals.get(balance.account) ?? { debit: toGr(0), credit: toGr(0) };
    if (balance.turnoverDebit !== sum.debit) {
      findings.push(amountFinding('turnover-debit', null, balance.account, balance.turnoverDebit, sum.debit));
    }
    if (balance.turnoverCredit !== sum.credit) {
      findings.push(amountFinding('turnover-credit', null, balance.account, balance.turnoverCredit, sum.credit));
    }
  }
  for (const account of totals.keys()) {
    if (!known.has(account)) findings.push(finding('account-not-in-balances', null, account, null, null));
  }
  return checked('account-turnover', findings);
}

function duplicateFindings(entries: readonly JournalEntry[]): ControlFinding[] {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.journalNo, (counts.get(entry.journalNo) ?? 0) + 1);
  return [...counts]
    .filter(([, count]) => count > 1)
    .map(([journalNo, count]) => finding('duplicate-number', journalNo, null, 1, count));
}

/**
 * Numer `liczba/seria` (np. `7/SP/03/2026`): w każdej serii numery od 1 bez przerw.
 * Liczba bez zer wiodących i różna od 0: `01/SP` albo `0/SP` daje „niesprawdzone”, bo `01/SP` i `1/SP`
 * byłyby tym samym numerem w serii, a kontrola duplikatów porównuje tekst i powtórzenia by nie wykryła.
 */
const NUMBERED = /^([1-9]\d*)\/(.+)$/;

function numberGapCheck(entries: readonly JournalEntry[]): LedgerCheck {
  const series = new Map<string, Set<number>>();
  for (const { journalNo } of entries) {
    const match = NUMBERED.exec(journalNo);
    const seq = match ? Number(match[1]) : NaN;
    if (!match || !Number.isSafeInteger(seq)) return notChecked('number-gaps', 'unknown-numbering');
    const numbers = series.get(match[2]!) ?? new Set<number>();
    numbers.add(seq);
    series.set(match[2]!, numbers);
  }
  // Kolejne brakujące numery to jedna uwaga (zakres), więc liczba uwag nie zależy od wartości numerów.
  const findings: ControlFinding[] = [];
  for (const [suffix, numbers] of series) {
    let previous = 0;
    for (const seq of [...numbers].sort((a, b) => a - b)) {
      if (seq > previous + 1) {
        findings.push(finding('number-gap', `${previous + 1}/${suffix}`, null, previous + 1, seq - 1));
      }
      previous = seq;
    }
  }
  return checked('number-gaps', findings);
}

/** Zgodność to równość obu dat (odpowiedź biegłego, PR #54). */
function engagementPeriodCheck(source: FileRef, file: DatePeriod, engagement: DatePeriod): LedgerCheck {
  const differing = (['start', 'end'] as const).filter((side) => file[side] !== engagement[side]);
  if (differing.length === 0) return checked('file-period', []);
  const field = (name: 'DataOd' | 'DataDo'): DocumentFieldEvidence => ({
    kind: 'document-field',
    file: { name: source.name, sha256: source.sha256 },
    field: name,
    location: { kind: 'xml', path: `Naglowek/${name}` },
  });
  const period: PeriodMismatch = {
    engagement: { start: engagement.start, end: engagement.end },
    file,
    differing,
    evidence: [field('DataOd'), field('DataDo')],
  };
  return checked('file-period', [{ ...finding('period-mismatch', null, null, null, null), period }]);
}

function unique(values: readonly (string | null)[]): string[] {
  return [...new Set(values.filter((v): v is string => v !== null))];
}
