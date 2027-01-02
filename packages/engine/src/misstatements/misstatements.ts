/**
 * Decyzje biegłego, zniekształcenia i progi (SPEC-001, AC-29 – AC-31).
 * Reguły są jak w formułach `Arkusz_roboczy_przychody_propozycja.xlsx` (zakładki „Test” i „Zniekształcenia”):
 * - pozycja bez decyzji nie wchodzi do sum (AC-29), z wyjątkiem pozycji bez dowodu: ta jest w kwocie niewyjaśnionej
 *   od chwili porównania do zamknięcia, także bez decyzji (AC-66, #49 odpowiedź A biegłego);
 * - decyzja zatwierdzona daje zniekształcenie w kwocie wpisanej przez biegłego;
 * - decyzja „do wyjaśnienia” albo „odrzucona” daje kwotę niewyjaśnioną w pełnej kwocie zapisu;
 * - pozycja bez dowodu zostaje w kwocie niewyjaśnionej do rozstrzygnięcia przy zamknięciu (AC-66);
 * - suma „od progu” to zniekształcenia co najmniej równe progowi co do wartości bezwzględnej;
 * - porównanie z istotnością jest tylko sygnałem; wniosek wpisuje biegły (AC-31).
 */
import { addGr, toGr, type Gr } from '../core/money';
import { err, ok, type Result } from '../core/result';
import type { Comparison, Decision, DecisionKind, Engagement } from '../core/types';

/** Wersja reguł sum i sygnałów; zmiana reguł wymaga jej podbicia (ADR-0002). */
export const MISSTATEMENTS_VERSION = '1.1.0';

/** Pozycja testu: zapis z porównania (`EntryComparison`) z sumą wierszy na kontach przychodów. */
export type TestedItem = Pick<Comparison, 'journalNo' | 'proposedStatus'> & { readonly revenueAmount: Gr };

export type Thresholds = Pick<Engagement, 'overallMateriality' | 'performanceMateriality' | 'clearlyTrivialThreshold'>;

export interface MisstatementInput {
  readonly items: readonly TestedItem[];
  readonly decisions: readonly Decision[];
  readonly thresholds: Thresholds;
}

export interface ItemResult {
  readonly journalNo: string;
  readonly decision: DecisionKind | null;
  readonly misstatement: Gr;
  readonly unexplained: Gr;
  /** Zniekształcenie różne od zera, ale mniejsze od progu błędów jawnie nieistotnych: pokazane, poza sumą „od progu”. */
  readonly belowThreshold: boolean;
}

/** Sygnał względem istotności (AC-31): czy porównywana kwota przekracza próg. Nie jest wnioskiem. */
export interface MaterialitySignal {
  readonly threshold: Gr;
  readonly compared: Gr;
  readonly exceeded: boolean;
}

export interface MisstatementSummary {
  readonly version: string;
  readonly items: readonly ItemResult[];
  /** Pozycje bez decyzji; nie wchodzą do sum (AC-29), poza kwotą niewyjaśnioną pozycji bez dowodu (AC-66). */
  readonly undecided: readonly string[];
  /** Pozycje bez dowodu, które czekają na rozstrzygnięcie przy zamknięciu testu (AC-66). */
  readonly awaitingClosure: readonly string[];
  /** Zatwierdzone zniekształcenia razem; plus = zawyżenie przychodów. */
  readonly misstatements: Gr;
  /** Zniekształcenia od progu błędów jawnie nieistotnych. */
  readonly fromThreshold: Gr;
  readonly belowThreshold: { readonly sum: Gr; readonly count: number };
  readonly unexplained: Gr;
  /** |od progu| > istotność wykonawcza. */
  readonly performanceMateriality: MaterialitySignal;
  /** |od progu| + niewyjaśnione > istotność ogólna. */
  readonly overallMateriality: MaterialitySignal;
}

export interface MisstatementError {
  readonly code:
    | 'invalid-threshold'
    | 'invalid-amount'
    | 'unknown-item'
    | 'duplicate-decision'
    | 'comment-required'
    | 'misstatement-required'
    | 'misstatement-not-allowed'
    | 'closure-not-allowed'
    | 'closure-incomplete';
  /** Numer zapisu albo nazwa progu. */
  readonly subject: string;
}

const NO_EVIDENCE = new Set(['missing', 'unreadable']);

export function summarizeMisstatements(input: MisstatementInput): Result<MisstatementSummary, MisstatementError> {
  const { thresholds } = input;
  for (const [name, value] of Object.entries(thresholds)) {
    if (!Number.isSafeInteger(value) || value < 0) return err({ code: 'invalid-threshold', subject: name });
  }
  const itemOf = new Map(input.items.map((item) => [item.journalNo, item]));
  const decisionOf = new Map<string, Decision>();
  for (const decision of input.decisions) {
    const item = itemOf.get(decision.journalNo);
    if (item === undefined) return err({ code: 'unknown-item', subject: decision.journalNo });
    if (decisionOf.has(decision.journalNo)) return err({ code: 'duplicate-decision', subject: decision.journalNo });
    const problem = checkDecision(decision, item);
    if (problem !== null) return err({ code: problem, subject: decision.journalNo });
    decisionOf.set(decision.journalNo, decision);
  }

  const trivial = thresholds.clearlyTrivialThreshold;
  const undecided: string[] = [];
  const awaitingClosure: string[] = [];
  const items: ItemResult[] = [];
  for (const item of input.items) {
    const decision = decisionOf.get(item.journalNo);
    const noEvidence = NO_EVIDENCE.has(item.proposedStatus);
    if (decision === undefined) {
      undecided.push(item.journalNo);
      if (!noEvidence) continue;
      // Brak dowodu jest faktem od chwili porównania: kwota jest niewyjaśniona także bez decyzji (#49, odpowiedź A biegłego).
      awaitingClosure.push(item.journalNo);
      items.push({ journalNo: item.journalNo, decision: null, misstatement: toGr(0), unexplained: item.revenueAmount, belowThreshold: false });
      continue;
    }
    if (noEvidence && decision.closure === null) awaitingClosure.push(item.journalNo);
    const approved = decision.kind === 'approved';
    const misstatement = !approved ? toGr(0) : decision.closure?.kind === 'full-misstatement' ? item.revenueAmount : decision.misstatement!;
    const unexplained = !approved || (noEvidence && decision.closure === null) ? item.revenueAmount : toGr(0);
    const belowThreshold = misstatement !== 0 && Math.abs(misstatement) < trivial;
    items.push({ journalNo: item.journalNo, decision: decision.kind, misstatement, unexplained, belowThreshold });
  }

  const below = items.filter((item) => item.belowThreshold);
  const fromThreshold = addGr(...items.filter((item) => !item.belowThreshold).map((item) => item.misstatement));
  const unexplained = addGr(...items.map((item) => item.unexplained));
  const withUnexplained = addGr(toGr(Math.abs(fromThreshold)), unexplained);
  return ok({
    version: MISSTATEMENTS_VERSION,
    items,
    undecided,
    awaitingClosure,
    misstatements: addGr(...items.map((item) => item.misstatement)),
    fromThreshold,
    belowThreshold: { sum: addGr(...below.map((item) => item.misstatement)), count: below.length },
    unexplained,
    performanceMateriality: signal(thresholds.performanceMateriality, toGr(Math.abs(fromThreshold))),
    overallMateriality: signal(thresholds.overallMateriality, withUnexplained),
  });
}

function checkDecision(decision: Decision, item: TestedItem): MisstatementError['code'] | null {
  const { misstatement, closure } = decision;
  if (misstatement !== null && !Number.isSafeInteger(misstatement)) return 'invalid-amount';
  if (decision.kind === 'rejected' && decision.comment.trim() === '') return 'comment-required';
  if (closure !== null) {
    if (decision.kind !== 'approved' || !NO_EVIDENCE.has(item.proposedStatus)) return 'closure-not-allowed';
    if (closure.kind === 'full-misstatement') return misstatement === null ? null : 'misstatement-not-allowed';
    if (!isText(closure.description) || !closureEvidence(closure.evidence)) return 'closure-incomplete';
  }
  if (decision.kind !== 'approved') return misstatement === null ? null : 'misstatement-not-allowed';
  return misstatement === null ? 'misstatement-required' : null;
}

function closureEvidence(evidence: Extract<Decision['closure'], { kind: 'alternative-procedure' }>['evidence']): boolean {
  if (evidence?.kind === 'file') return isText(evidence.name) && /^[0-9a-f]{64}$/.test(evidence.sha256);
  return evidence?.kind === 'description' && isText(evidence.text);
}

function signal(threshold: Gr, compared: Gr): MaterialitySignal {
  return { threshold, compared, exceeded: compared > threshold };
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}
