/**
 * Zgodność zbioru ze sprawozdaniem (`statementReconciliation`, SPEC-001, AC-56 – AC-60).
 * Sprawdza, czy wybrane konta składają się na kwotę przychodów ze sprawozdania. System pokazuje
 * każdą różnicę, także 0,01 zł, i nie dobiera kont, żeby ją usunąć.
 */
import { addGr, toGr, type Gr } from '../core/money';
import { err, ok, type Result } from '../core/result';
import type { CheckResult } from '../core/types';
import type { Population } from '../sampling/population';
import { canonicalJson } from '../tools/canonical';
import type { ControlOverride, ProceedError } from './ledger-control';

/** Suma jednego wybranego konta: Ma minus Wn wszystkich pozycji zbioru na tym koncie. */
export interface AccountTotal {
  readonly account: string;
  readonly itemCount: number;
  readonly sum: Gr;
}

export interface StatementReconciliation {
  /** Kwota przychodów ze sprawozdania wpisana przez biegłego (`statementAmount`); `null`, gdy jej nie wpisano. */
  readonly statementAmount: Gr | null;
  /** Każde wybrane konto w kolejności wyboru, także konto bez pozycji (suma 0,00 zł). */
  readonly accounts: readonly AccountTotal[];
  readonly accountsSum: Gr;
  /** Sprawozdanie minus konta; `null` bez kwoty ze sprawozdania. */
  readonly difference: Gr | null;
  /** Zaliczone tylko przy różnicy 0,00 zł; bez kwoty ze sprawozdania „niesprawdzone” (AC-59). */
  readonly result: CheckResult;
}

/** AC-56 – AC-59. Zbiór buduje `buildPopulation` z tych samych kont, które wybrał biegły. */
export function reconcileStatement(population: Population, statementAmount: Gr | null): StatementReconciliation {
  const amount = statementAmount === null ? null : toGr(statementAmount);
  const accounts = [...new Set(population.accounts)].map((account): AccountTotal => {
    const items = population.items.filter((item) => item.account === account);
    return { account, itemCount: items.length, sum: addGr(...items.map((item) => item.amount)) };
  });
  const accountsSum = addGr(...accounts.map((total) => total.sum));
  const difference = amount === null ? null : toGr(amount - accountsSum);
  return {
    statementAmount: amount,
    accounts,
    accountsSum,
    difference,
    result: difference === null ? 'not-checked' : difference === 0 ? 'passed' : 'failed',
  };
}

/**
 * Historia zgodności (AC-60): wyniki i decyzje tylko przybywają. Decyzja dotyczy wyniku o numerze
 * `resultSeq`; nowy wynik (inne konta, kwota albo sumy) unieważnia poprzedni wynik i decyzję,
 * ale oba zostają w historii.
 */
export type ReconciliationEvent =
  | { readonly kind: 'result'; readonly seq: number; readonly reconciliation: StatementReconciliation }
  | { readonly kind: 'decision'; readonly seq: number; readonly resultSeq: number; readonly override: ControlOverride };

export interface ReconciliationHistory {
  readonly events: readonly ReconciliationEvent[];
}

export const EMPTY_RECONCILIATION_HISTORY: ReconciliationHistory = Object.freeze({ events: Object.freeze([]) });

export interface CurrentReconciliation {
  readonly resultSeq: number;
  readonly reconciliation: StatementReconciliation;
  /** Decyzja do bieżącego wyniku; decyzje do wcześniejszych wyników są nieważne. */
  readonly override: ControlOverride | null;
}

export type ReconciliationDecisionError = 'no-result' | 'decision-not-required' | 'justification-required';

/** Bieżący wynik i jego decyzja; `null`, gdy zgodności jeszcze nie sprawdzono. */
export function currentReconciliation(history: ReconciliationHistory): CurrentReconciliation | null {
  let override: ControlOverride | null = null;
  for (let index = history.events.length - 1; index >= 0; index -= 1) {
    const event = history.events[index]!;
    if (event.kind === 'result') return { resultSeq: event.seq, reconciliation: event.reconciliation, override };
    override ??= event.override;
  }
  return null;
}

/**
 * Dopisuje wynik. Wynik taki sam jak bieżący (te same konta, kwota i sumy) niczego nie zmienia,
 * więc nie unieważnia decyzji; każdy inny unieważnia poprzedni wynik i decyzję (AC-60).
 */
export function recordReconciliation(
  history: ReconciliationHistory,
  reconciliation: StatementReconciliation,
): ReconciliationHistory {
  const current = currentReconciliation(history);
  if (current !== null && canonicalJson(current.reconciliation) === canonicalJson(reconciliation)) return history;
  return append(history, { kind: 'result', seq: history.events.length + 1, reconciliation: frozenCopy(reconciliation) });
}

/** Decyzja biegłego o dalszej pracy przy „niezaliczone” albo „niesprawdzone”, z uzasadnieniem (AC-59). */
export function recordReconciliationDecision(
  history: ReconciliationHistory,
  override: ControlOverride,
): Result<ReconciliationHistory, ReconciliationDecisionError> {
  const current = currentReconciliation(history);
  if (current === null) return err('no-result');
  if (current.reconciliation.result === 'passed') return err('decision-not-required');
  if (override.justification.trim() === '') return err('justification-required');
  const copy = { by: override.by, at: override.at, justification: override.justification };
  return ok(append(history, { kind: 'decision', seq: history.events.length + 1, resultSeq: current.resultSeq, override: copy }));
}

/**
 * Czy można oprzeć próbę na wybranych kontach (AC-59, jak AC-10 i AC-11). Przy „zaliczone” decyzja
 * nie jest potrzebna; przy „niezaliczone” i „niesprawdzone” potrzebna jest decyzja do bieżącego wyniku.
 */
export function proceedAfterReconciliation(
  history: ReconciliationHistory,
): Result<CurrentReconciliation, ProceedError | 'no-result'> {
  const current = currentReconciliation(history);
  if (current === null) return err('no-result');
  if (current.reconciliation.result === 'passed') return ok({ ...current, override: null });
  if (current.override === null) return err('decision-required');
  return ok(current);
}

function append(history: ReconciliationHistory, event: ReconciliationEvent): ReconciliationHistory {
  return Object.freeze({ events: Object.freeze([...history.events, frozenCopy(event)]) });
}

function frozenCopy<T>(value: T): T {
  return deepFreeze(JSON.parse(JSON.stringify(value)) as T);
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}
