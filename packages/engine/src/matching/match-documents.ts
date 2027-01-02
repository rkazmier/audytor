/**
 * Dopasowanie zapisów przychodów do faktur (SPEC-001, AC-22, AC-25).
 * Kolejność: ręczne przypisanie biegłego, numer KSeF, klucz wyszukiwania numeru dokumentu (AC-2).
 * Kwota, data i kontrahent rozstrzygają tylko niejednoznaczność kilku faktur znalezionych po numerze;
 * samo ich podobieństwo daje najwyżej podpowiedź. Niejednoznaczności nie zgadujemy.
 * Porównanie pól i propozycja statusu należą do następnego kroku (AC-23, AC-24, AC-26 do AC-28).
 */
import { addGr, toGr, type Gr } from '../core/money';
import { documentNumberKey, sameDocumentNumber, taxIdKey } from '../core/identifiers';
import { err, ok, type Result } from '../core/result';
import type { DocumentField, JournalEntry, SourceFile } from '../core/types';
import { createFinding, type Evidence, type Finding, type FindingInput, type Proposer } from '../findings/finding';
import type { InvoiceRecord } from '../ksef/link-documents';

/** Wersja reguł dopasowania; zmiana reguł wymaga jej podbicia (ADR-0002). */
export const MATCHING_VERSION = '1.0.0';

export type MatchRule = 'manual' | 'ksef-number' | 'document-number-key';
/** Cecha zgodna między zapisem a fakturą: kwota netto, data (dowodu lub operacji), NIP kontrahenta. */
export type Agreement = 'amount' | 'date' | 'counterparty';

/** Ręczne przypisanie faktury (po SHA-256 pliku) do zapisu. Cofnięcie = uruchomienie bez tego przypisania. */
export interface ManualAssignment {
  readonly journalNo: string;
  readonly documentSha256: string;
}

export interface MatchInput {
  /** Plik ksiąg: dowód zapisu w ustaleniach. */
  readonly ledger: Pick<SourceFile, 'name' | 'sha256'>;
  readonly entries: readonly JournalEntry[];
  /** Konta przychodów; dopasowujemy zapisy z co najmniej jednym wierszem na tych kontach. */
  readonly accounts: readonly string[];
  /** Faktury do porównania (`linkDocuments`), także skany. */
  readonly documents: readonly InvoiceRecord[];
  readonly manualAssignments?: readonly ManualAssignment[];
}

export interface DocumentRef {
  readonly documentSha256: string;
  readonly fileName: string;
  readonly number: string | null;
}

export interface Hint extends DocumentRef {
  readonly agreements: readonly Agreement[];
}

export interface EntryMatch {
  readonly journalNo: string;
  readonly documentNo: string;
  /** Suma wierszy zapisu na kontach przychodów (Ma minus Wn). */
  readonly revenueAmount: Gr;
  readonly document: DocumentRef | null;
  readonly rule: MatchRule | null;
  /** Cechy, które rozstrzygnęły wybór spośród kilku faktur z tym samym numerem; puste bez niejednoznaczności. */
  readonly resolvedBy: readonly Agreement[];
  /** Faktury, między którymi nie dało się rozstrzygnąć; wtedy `document` jest `null`. */
  readonly ambiguous: readonly DocumentRef[];
  /** Podpowiedzi dla zapisu bez faktury: faktury bez zapisu zgodne w co najmniej dwóch cechach. Nie są dopasowaniem. */
  readonly hints: readonly Hint[];
  /** `sameDocumentNumber` zapisu i faktury; `null` bez faktury albo bez numeru na fakturze. */
  readonly sameNumber: boolean | null;
  /** Numer wcześniejszego zapisu tej samej faktury (AC-25). */
  readonly duplicateOf: string | null;
}

export interface MatchResult {
  readonly matches: readonly EntryMatch[];
  /** Czytelne faktury bez zapisu. Test od ksiąg do dokumentów nie bada kompletności (T19). */
  readonly documentsWithoutEntry: readonly (DocumentRef & { readonly note: 'completeness-out-of-scope' })[];
  /** Skany (bez tekstu), których biegły nie przypisał do zapisu. */
  readonly unassignedScans: readonly DocumentRef[];
  /** Wyjątki „numer dokumentu” i „zapis podwójny” (SPEC-002). */
  readonly findings: readonly Finding[];
}

export interface MatchError {
  readonly code: 'unknown-entry' | 'unknown-document' | 'repeated-assignment';
  readonly journalNo: string;
  readonly documentSha256: string;
}

const PROPOSER: Proposer = { kind: 'rule', name: 'match-documents', version: MATCHING_VERSION };
const HINT_MIN_AGREEMENTS = 2;

interface Candidate {
  readonly entry: JournalEntry;
  readonly index: number;
  readonly revenueAmount: Gr;
}

export function matchDocuments(input: MatchInput): Result<MatchResult, MatchError> {
  const selected = new Set(input.accounts);
  const candidates: Candidate[] = [];
  input.entries.forEach((entry, index) => {
    const lines = entry.lines.filter((line) => selected.has(line.account));
    if (lines.length > 0) candidates.push({ entry, index, revenueAmount: addGr(...lines.map((line) => toGr(line.credit - line.debit))) });
  });

  const bySha = new Map(input.documents.map((document) => [document.file.sha256, document]));
  const manual = new Map<string, InvoiceRecord>();
  for (const assignment of input.manualAssignments ?? []) {
    const problem: MatchError['code'] | null = !candidates.some((c) => c.entry.journalNo === assignment.journalNo)
      ? 'unknown-entry'
      : !bySha.has(assignment.documentSha256)
        ? 'unknown-document'
        : manual.has(assignment.journalNo)
          ? 'repeated-assignment'
          : null;
    if (problem !== null) return err({ code: problem, ...assignment });
    manual.set(assignment.journalNo, bySha.get(assignment.documentSha256)!);
  }

  const readable = input.documents.filter((document) => document.readable);
  type Found = Pick<EntryMatch, 'rule' | 'resolvedBy' | 'ambiguous'> & { readonly document: InvoiceRecord | null };
  const found: Found[] = candidates.map((candidate) => {
    const assigned = manual.get(candidate.entry.journalNo);
    if (assigned !== undefined) return { document: assigned, rule: 'manual', resolvedBy: [], ambiguous: [] };
    const { ksefNumber, documentNo, documentNoKey } = candidate.entry;
    const rules: [MatchRule, (document: InvoiceRecord) => boolean][] = [];
    if (ksefNumber !== null) rules.push(['ksef-number', (document) => document.fields.ksefNumber.value === ksefNumber]);
    const key = documentNoKey ?? documentNumberKey(documentNo);
    if (key !== null) rules.push(['document-number-key', (document) => keyOf(document) === key]);
    for (const [rule, same] of rules) {
      const options = readable.filter(same);
      if (options.length === 1) return { document: options[0]!, rule, resolvedBy: [], ambiguous: [] };
      if (options.length > 1) return resolve(candidate, options, rule);
    }
    return { document: null, rule: null, resolvedBy: [], ambiguous: [] };
  });

  const firstOf = new Map<InvoiceRecord, Candidate>();
  const order = candidates
    .map((candidate, i) => ({ candidate, document: found[i]!.document }))
    .filter((item) => item.document !== null)
    .sort((a, b) => a.candidate.entry.bookingDate.localeCompare(b.candidate.entry.bookingDate) || a.candidate.index - b.candidate.index);
  const duplicateOf = new Map<Candidate, Candidate>();
  for (const { candidate, document } of order) {
    const first = firstOf.get(document!);
    if (first === undefined) firstOf.set(document!, candidate);
    else duplicateOf.set(candidate, first);
  }

  const used = new Set(firstOf.keys());
  const free = readable.filter((document) => !used.has(document));
  const findings: Finding[] = [];
  const matches = candidates.map((candidate, i): EntryMatch => {
    const { document, rule, resolvedBy, ambiguous } = found[i]!;
    const documentNumber = document?.fields.number.value ?? null;
    const sameNumber = documentNumber === null ? null : sameDocumentNumber(candidate.entry.documentNo, documentNumber);
    const first = duplicateOf.get(candidate) ?? null;
    if (document !== null && sameNumber === false) {
      findings.push(
        finding({
          subject: candidate.entry.journalNo,
          exceptionKind: 'document-number',
          explanation: { code: 'document-number', params: { ledgerNumber: candidate.entry.documentNo, documentNumber, rule } },
          effect: toGr(0),
          evidence: [ledgerEvidence(input, candidate.entry.journalNo), ...fieldEvidence(document, 'number')],
        }),
      );
    }
    if (document !== null && first !== null) {
      findings.push(
        finding({
          subject: candidate.entry.journalNo,
          exceptionKind: 'duplicate-entry',
          explanation: { code: 'duplicate-entry', params: { firstJournalNo: first.entry.journalNo, fileName: document.file.name } },
          effect: candidate.revenueAmount,
          evidence: [
            ledgerEvidence(input, candidate.entry.journalNo),
            ledgerEvidence(input, first.entry.journalNo),
            ...fieldEvidence(document, 'number'),
          ],
        }),
      );
    }
    const hints =
      document === null && ambiguous.length === 0
        ? free
            .map((option) => ({ ...refOf(option), agreements: agreementsOf(candidate, option) }))
            .filter((hint) => hint.agreements.length >= HINT_MIN_AGREEMENTS)
            .sort((a, b) => b.agreements.length - a.agreements.length)
        : [];
    return {
      journalNo: candidate.entry.journalNo,
      documentNo: candidate.entry.documentNo,
      revenueAmount: candidate.revenueAmount,
      document: document === null ? null : refOf(document),
      rule,
      resolvedBy,
      ambiguous,
      hints,
      sameNumber,
      duplicateOf: first?.entry.journalNo ?? null,
    };
  });

  return ok({
    matches,
    documentsWithoutEntry: free.map((document) => ({ ...refOf(document), note: 'completeness-out-of-scope' as const })),
    unassignedScans: input.documents.filter((document) => !document.readable && !used.has(document)).map(refOf),
    findings,
  });
}

/** Dodaje ręczne przypisanie; wcześniejsze przypisanie tego samego zapisu zastępuje. */
export function addManualAssignment(list: readonly ManualAssignment[], assignment: ManualAssignment): ManualAssignment[] {
  return [...removeManualAssignment(list, assignment.journalNo), { ...assignment }];
}

/** Cofa ręczne przypisanie zapisu; zapis wraca do dopasowania regułami. */
export function removeManualAssignment(list: readonly ManualAssignment[], journalNo: string): ManualAssignment[] {
  return list.filter((assignment) => assignment.journalNo !== journalNo);
}

/** Kilka faktur z tym samym numerem: wygrywa jedyna z największą liczbą zgodnych cech (co najmniej jedną). */
function resolve(candidate: Candidate, options: readonly InvoiceRecord[], rule: MatchRule) {
  const scored = options.map((document) => ({ document, agreements: agreementsOf(candidate, document) }));
  const best = Math.max(...scored.map((item) => item.agreements.length));
  const top = scored.filter((item) => item.agreements.length === best);
  if (best > 0 && top.length === 1) return { document: top[0]!.document, rule, resolvedBy: top[0]!.agreements, ambiguous: [] };
  return { document: null, rule: null, resolvedBy: [], ambiguous: options.map(refOf) };
}

function agreementsOf({ entry, revenueAmount }: Candidate, document: InvoiceRecord): Agreement[] {
  const { fields } = document;
  const agreements: Agreement[] = [];
  if (fields.netAmountPln.value !== null && fields.netAmountPln.value === revenueAmount) agreements.push('amount');
  const sameDate =
    (entry.documentDate !== null && entry.documentDate === fields.issueDate.value) ||
    (entry.operationDate !== null && entry.operationDate === fields.saleDate.value);
  if (sameDate) agreements.push('date');
  const ledgerTaxId = entry.counterpartyNip ?? entry.counterpartyTaxId;
  const buyer = fields.buyerTaxId.value;
  if (ledgerTaxId !== null && buyer !== null && withoutCountry(ledgerTaxId) === withoutCountry(buyer)) agreements.push('counterparty');
  return agreements;
}

function withoutCountry(raw: string): string | null {
  return taxIdKey(raw)?.replace(/^[A-Z]{2}(?=\d)/, '') ?? null;
}

function keyOf(document: InvoiceRecord): string | null {
  const number = document.fields.number.value;
  return number === null ? null : documentNumberKey(number);
}

function refOf(document: InvoiceRecord): DocumentRef {
  return { documentSha256: document.file.sha256, fileName: document.file.name, number: document.fields.number.value };
}

function ledgerEvidence(input: MatchInput, journalNo: string): Evidence {
  return { kind: 'ledger-entry', file: { name: input.ledger.name, sha256: input.ledger.sha256 }, journalNo, account: null };
}

function fieldEvidence(document: InvoiceRecord, field: 'number'): Evidence[] {
  const value: DocumentField<unknown> = document.fields[field];
  const file = { name: document.file.name, sha256: document.file.sha256 };
  if (value.xmlPath !== null) return [{ kind: 'document-field', file, field, location: { kind: 'xml', path: value.xmlPath } }];
  if (value.page !== null && value.position !== null) {
    return [{ kind: 'document-field', file, field, location: { kind: 'pdf', page: value.page, position: value.position } }];
  }
  return [];
}

function finding(input: Omit<FindingInput, 'area' | 'unexplained' | 'proposedBy'>): Finding {
  const result = createFinding({ ...input, area: 'revenue', unexplained: toGr(0), proposedBy: PROPOSER });
  if (!result.ok) throw new Error(`Błąd silnika: ustalenie ${input.exceptionKind} (${result.error.detail})`);
  return result.value;
}
