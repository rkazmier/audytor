import type { Gr } from '../core/money';
import { err, ok, type Result } from '../core/result';
import type { FieldPosition } from '../core/types';

/** Obszar badania. W etapie 1 tylko przychody. */
export type FindingArea = 'revenue';

/**
 * Rodzaj wyjątku (AC-22 do AC-28, AC-44). Etykiety jak w `cases.json`: Kwota, Inny miesiąc, Inny rok,
 * Brak dokumentu, Nieczytelny, Zapis podwójny, Kontrahent, Numer dokumentu, Numer KSeF, Brak zapisu.
 */
export type ExceptionKind =
  | 'amount'
  | 'other-month'
  | 'other-year'
  | 'missing-document'
  | 'unreadable'
  | 'duplicate-entry'
  | 'counterparty'
  | 'document-number'
  | 'ksef-number'
  | 'missing-entry';

export const EXCEPTION_KINDS: readonly ExceptionKind[] = Object.freeze([
  'amount',
  'other-month',
  'other-year',
  'missing-document',
  'unreadable',
  'duplicate-entry',
  'counterparty',
  'document-number',
  'ksef-number',
  'missing-entry',
]);

/** Sygnały rozgraniczenia (AC-23): ustalenie nie ma proponowanej kwoty wpływu (AC-71). */
export const CUTOFF_SIGNALS: readonly ExceptionKind[] = Object.freeze(['other-month', 'other-year']);

export type ExplanationParam = string | number | boolean | null;

/** Kod wyjaśnienia z parametrami, np. `exchange-rate` z kursem z faktury i z księgi (AC-71). Tekst tworzy interfejs. */
export interface Explanation {
  readonly code: string;
  readonly params: Readonly<Record<string, ExplanationParam>>;
}

/** Autor propozycji (AC-41). Propozycja biegłego też nie jest decyzją (AC-43). */
export interface Proposer {
  readonly kind: 'rule' | 'agent' | 'auditor';
  readonly name: string;
  readonly version: string;
}

/** Plik źródłowy wskazany w dowodzie; nazwa do odczytu, SHA-256 do sprawdzenia. */
export interface FileRef {
  readonly name: string;
  readonly sha256: string;
}

/** Zapis księgi; `account` jest `null`, gdy dowód dotyczy całego zapisu. */
export interface LedgerEvidence {
  readonly kind: 'ledger-entry';
  readonly file: FileRef;
  readonly journalNo: string;
  readonly account: string | null;
}

export type FieldLocation =
  | { readonly kind: 'pdf'; readonly page: number; readonly position: FieldPosition }
  | { readonly kind: 'xml'; readonly path: string };

/** Pole dokumentu: strona i położenie w PDF albo ścieżka w XML. */
export interface DocumentFieldEvidence {
  readonly kind: 'document-field';
  readonly file: FileRef;
  readonly field: string;
  readonly location: FieldLocation;
}

/** Wpis dziennika wykonań (`RunRecord`). */
export interface RunEvidence {
  readonly kind: 'run';
  readonly seq: number;
  readonly tool: string;
  readonly toolVersion: string;
}

/** Dowód (AC-42). */
export type Evidence = LedgerEvidence | DocumentFieldEvidence | RunEvidence;

/**
 * Ustalenie: propozycja wyjątku z dowodem (AC-41). Celowo nie ma pola „zatwierdzone” ani statusu:
 * zatwierdza wyłącznie `Decision` biegłego, a do tego czasu kwoty nie wchodzą do sum (AC-43).
 */
export interface Finding {
  /** Stały identyfikator: `obszar:rodzaj:przedmiot` (`findingId`). */
  readonly id: string;
  readonly area: FindingArea;
  /** Stały klucz badanej pozycji, np. numer zapisu albo numer faktury bez zapisu. */
  readonly subject: string;
  readonly exceptionKind: ExceptionKind;
  readonly explanation: Explanation;
  /** Proponowana kwota wpływu; `null`, gdy system jej nie proponuje (sygnał rozgraniczenia, AC-71). */
  readonly effect: Gr | null;
  readonly unexplained: Gr;
  readonly evidence: readonly Evidence[];
  readonly proposedBy: Proposer;
}

export type FindingInput = Omit<Finding, 'id'>;

export interface FindingError {
  readonly code: 'no-evidence' | 'invalid-evidence' | 'invalid-amount' | 'cutoff-effect' | 'invalid-field';
  readonly field: string;
  readonly detail: string;
}

/** Stały identyfikator ustalenia: ten sam obszar, rodzaj i przedmiot dają ten sam identyfikator (AC-44). */
export function findingId(area: FindingArea, exceptionKind: ExceptionKind, subject: string): string {
  return `${area}:${exceptionKind}:${subject}`;
}

/**
 * Tworzy ustalenie po sprawdzeniu pól i dowodów (AC-42). Bez dowodu albo z dowodem bez pliku, zapisu,
 * pola lub położenia ustalenie nie powstaje. Wynik to zamrożona kopia wyłącznie znanych pól (AC-43).
 */
export function createFinding(input: FindingInput): Result<Finding, FindingError> {
  const problem = checkInput(input);
  if (problem !== null) return err(problem);
  const finding: Finding = {
    id: findingId(input.area, input.exceptionKind, input.subject),
    area: input.area,
    subject: input.subject,
    exceptionKind: input.exceptionKind,
    explanation: { code: input.explanation.code, params: { ...input.explanation.params } },
    effect: input.effect,
    unexplained: input.unexplained,
    evidence: input.evidence.map(copyEvidence),
    proposedBy: { kind: input.proposedBy.kind, name: input.proposedBy.name, version: input.proposedBy.version },
  };
  return ok(deepFreeze(finding));
}

function checkInput(input: FindingInput): FindingError | null {
  if (input.area !== 'revenue') return invalid('area', 'Nieznany obszar.');
  if (!EXCEPTION_KINDS.includes(input.exceptionKind)) return invalid('exceptionKind', 'Nieznany rodzaj wyjątku.');
  if (!isText(input.subject)) return invalid('subject', 'Brak przedmiotu ustalenia.');
  if (!isText(input.explanation?.code)) return invalid('explanation.code', 'Brak kodu wyjaśnienia.');
  for (const [key, value] of Object.entries(input.explanation.params ?? {})) {
    const json = value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value);
    if (!json) return invalid(`explanation.params.${key}`, 'Parametr musi być tekstem, liczbą, wartością logiczną albo null.');
  }
  if (input.effect !== null && !Number.isSafeInteger(input.effect)) {
    return { code: 'invalid-amount', field: 'effect', detail: 'Kwota wpływu to całkowita liczba groszy albo brak.' };
  }
  if (input.effect !== null && CUTOFF_SIGNALS.includes(input.exceptionKind)) {
    return { code: 'cutoff-effect', field: 'effect', detail: 'Sygnał rozgraniczenia nie ma proponowanej kwoty wpływu (AC-71).' };
  }
  if (!Number.isSafeInteger(input.unexplained)) {
    return { code: 'invalid-amount', field: 'unexplained', detail: 'Kwota niewyjaśniona to całkowita liczba groszy.' };
  }
  const proposer = input.proposedBy;
  if (!['rule', 'agent', 'auditor'].includes(proposer?.kind)) return invalid('proposedBy.kind', 'Nieznany autor propozycji.');
  if (!isText(proposer.name)) return invalid('proposedBy.name', 'Brak nazwy autora propozycji.');
  if (!isText(proposer.version)) return invalid('proposedBy.version', 'Brak wersji autora propozycji.');
  if (!Array.isArray(input.evidence) || input.evidence.length === 0) {
    return { code: 'no-evidence', field: 'evidence', detail: 'Ustalenie musi mieć co najmniej jeden dowód.' };
  }
  for (const [index, evidence] of input.evidence.entries()) {
    const detail = checkEvidence(evidence);
    if (detail !== null) return { code: 'invalid-evidence', field: `evidence[${index}].${detail.field}`, detail: detail.detail };
  }
  return null;
}

type EvidenceProblem = { field: string; detail: string } | null;

function checkEvidence(evidence: Evidence): EvidenceProblem {
  switch (evidence?.kind) {
    case 'ledger-entry':
      return checkFile(evidence.file) ?? (isText(evidence.journalNo) ? null : { field: 'journalNo', detail: 'Brak numeru zapisu.' }) ?? checkAccount(evidence.account);
    case 'document-field':
      return checkFile(evidence.file) ?? (isText(evidence.field) ? null : { field: 'field', detail: 'Brak nazwy pola.' }) ?? checkLocation(evidence.location);
    case 'run':
      if (!Number.isSafeInteger(evidence.seq) || evidence.seq < 1) return { field: 'seq', detail: 'Numer wpisu dziennika od 1.' };
      if (!isText(evidence.tool) || !isText(evidence.toolVersion)) return { field: 'tool', detail: 'Brak nazwy lub wersji narzędzia.' };
      return null;
    default:
      return { field: 'kind', detail: 'Dowód to zapis księgi, pole dokumentu albo wpis dziennika wykonań.' };
  }
}

function checkFile(file: FileRef): EvidenceProblem {
  if (!isText(file?.name)) return { field: 'file.name', detail: 'Brak nazwy pliku.' };
  if (!/^[0-9a-f]{64}$/.test(file.sha256)) return { field: 'file.sha256', detail: 'SHA-256 to 64 małe znaki szesnastkowe.' };
  return null;
}

function checkAccount(account: string | null): EvidenceProblem {
  return account === null || isText(account) ? null : { field: 'account', detail: 'Konto to tekst albo null.' };
}

function checkLocation(location: FieldLocation): EvidenceProblem {
  if (location?.kind === 'xml') return isText(location.path) ? null : { field: 'location.path', detail: 'Brak ścieżki XML.' };
  if (location?.kind !== 'pdf') return { field: 'location', detail: 'Położenie to strona PDF albo ścieżka XML.' };
  if (!Number.isSafeInteger(location.page) || location.page < 1) return { field: 'location.page', detail: 'Numer strony od 1.' };
  const { x, y, width, height } = location.position ?? {};
  if (![x, y, width, height].every(Number.isFinite)) return { field: 'location.position', detail: 'Brak położenia na stronie.' };
  return null;
}

function copyEvidence(evidence: Evidence): Evidence {
  switch (evidence.kind) {
    case 'ledger-entry':
      return { kind: evidence.kind, file: copyFile(evidence.file), journalNo: evidence.journalNo, account: evidence.account };
    case 'document-field': {
      const { location } = evidence;
      const copied: FieldLocation =
        location.kind === 'xml'
          ? { kind: 'xml', path: location.path }
          : { kind: 'pdf', page: location.page, position: { x: location.position.x, y: location.position.y, width: location.position.width, height: location.position.height } };
      return { kind: evidence.kind, file: copyFile(evidence.file), field: evidence.field, location: copied };
    }
    case 'run':
      return { kind: evidence.kind, seq: evidence.seq, tool: evidence.tool, toolVersion: evidence.toolVersion };
  }
}

function copyFile(file: FileRef): FileRef {
  return { name: file.name, sha256: file.sha256 };
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function invalid(field: string, detail: string): FindingError {
  return { code: 'invalid-field', field, detail };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}
