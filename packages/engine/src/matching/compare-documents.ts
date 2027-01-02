/**
 * Porównanie zapisu przychodu z fakturą i propozycja statusu (SPEC-001, AC-23, AC-24, AC-26 do AC-28).
 * Porównujemy kwotę netto w PLN, walutę (z kwotą w walucie), miesiąc i rok, kontrahenta i numer KSeF.
 * Cecha, której księgi albo faktura nie podają, ma wynik „niesprawdzone”, nigdy „zaliczone” (AC-27).
 * System tylko proponuje status; każda różnica jest ustaleniem z dowodem (SPEC-002).
 */
import { yearMonth } from '../core/date';
import { addGr, negateGr, toGr, type Gr } from '../core/money';
import { ok, type Result } from '../core/result';
import type { CheckResult, Comparison, ComparisonCheck, EntryLine, JournalEntry, ProposedStatus } from '../core/types';
import { createFinding, type Evidence, type ExceptionKind, type ExplanationParam, type Finding, type Proposer } from '../findings/finding';
import type { InvoiceRecord } from '../ksef/link-documents';
import { fieldEvidence, ledgerEvidence, withoutCountry } from './evidence';
import { matchDocuments, type DocumentRef, type MatchError, type MatchInput, type MatchResult, type MatchRule } from './match-documents';

/** Wersja reguł porównania; zmiana reguł wymaga jej podbicia (ADR-0002). */
export const COMPARISON_VERSION = '1.0.0';

/** Wiersz księgi bez kodu waluty jest w walucie ksiąg. */
const BOOK_CURRENCY = 'PLN';
const RATE_SCALE = 10_000n;
const PROPOSER: Proposer = { kind: 'rule', name: 'compare-documents', version: COMPARISON_VERSION };

export interface EntryComparison extends Comparison {
  readonly documentNo: string;
  /** Suma wierszy zapisu na kontach przychodów (AC-24). */
  readonly revenueAmount: Gr;
  /** Kwota netto w PLN z faktury; `null` bez faktury, przy skanie albo bez tej kwoty. */
  readonly documentAmount: Gr | null;
  readonly document: DocumentRef | null;
  readonly rule: MatchRule | null;
  readonly exceptionKinds: readonly ExceptionKind[];
}

export interface ComparisonResult {
  readonly comparisons: readonly EntryComparison[];
  readonly statusCounts: Readonly<Record<ProposedStatus, number>>;
  /** Faktury bez zapisu z informacją, że test kompletności jest poza zakresem (T19, AC-28). */
  readonly documentsWithoutEntry: MatchResult['documentsWithoutEntry'];
  readonly unassignedScans: MatchResult['unassignedScans'];
  /** Ustalenia dopasowania i porównania, w kolejności zapisów. */
  readonly findings: readonly Finding[];
}

type Checks = Record<ComparisonCheck, CheckResult>;
interface Proposal {
  readonly exceptionKind: ExceptionKind;
  readonly code: string;
  readonly params: Record<string, ExplanationParam>;
  readonly effect: Gr | null;
  readonly unexplained: Gr;
  readonly evidence: readonly Evidence[];
}

const NOT_CHECKED: Checks = {
  amount: 'not-checked',
  currency: 'not-checked',
  month: 'not-checked',
  year: 'not-checked',
  counterparty: 'not-checked',
  ksefNumber: 'not-checked',
};

export function compareDocuments(input: MatchInput): Result<ComparisonResult, MatchError> {
  const matched = matchDocuments(input);
  if (!matched.ok) return matched;
  const selected = new Set(input.accounts);
  const candidates = input.entries.filter((entry) => entry.lines.some((line) => selected.has(line.account)));
  const bySha = new Map(input.documents.map((document) => [document.file.sha256, document]));
  const findings: Finding[] = [];
  const statusCounts: Record<ProposedStatus, number> = { match: 0, difference: 0, missing: 0, unreadable: 0 };

  const comparisons = matched.value.matches.map((match, i): EntryComparison => {
    const entry = candidates[i]!;
    if (entry.journalNo !== match.journalNo) throw new Error(`Błąd silnika: kolejność zapisów (${match.journalNo})`);
    const document = match.document === null ? null : bySha.get(match.document.documentSha256)!;
    const ledger = ledgerEvidence(input.ledger, entry.journalNo);
    const lines = entry.lines.filter((line) => selected.has(line.account));
    const { checks, proposals, status } = compareEntry(entry, lines, match.revenueAmount, document, ledger);
    const own = [
      ...matched.value.findings.filter((finding) => finding.subject === match.journalNo),
      ...proposals.map((proposal) => toFinding(entry.journalNo, proposal)),
    ];
    const proposedStatus: ProposedStatus = status === 'match' && own.length > 0 ? 'difference' : status;
    findings.push(...own);
    statusCounts[proposedStatus] += 1;
    return {
      journalNo: match.journalNo,
      documentNo: match.documentNo,
      revenueAmount: match.revenueAmount,
      documentAmount: document?.readable === true ? document.fields.netAmountPln.value : null,
      document: match.document,
      rule: match.rule,
      documentSha256: match.document?.documentSha256 ?? null,
      checks,
      findingIds: own.map((finding) => finding.id),
      exceptionKinds: own.map((finding) => finding.exceptionKind),
      proposedStatus,
    };
  });

  return ok({
    comparisons,
    statusCounts,
    documentsWithoutEntry: matched.value.documentsWithoutEntry,
    unassignedScans: matched.value.unassignedScans,
    findings,
  });
}

function compareEntry(
  entry: JournalEntry,
  lines: readonly EntryLine[],
  revenueAmount: Gr,
  document: InvoiceRecord | null,
  ledger: Evidence,
): { checks: Checks; proposals: Proposal[]; status: ProposedStatus } {
  const noEvidence = { effect: toGr(0), unexplained: revenueAmount, evidence: [ledger] };
  if (document === null) {
    return { checks: NOT_CHECKED, status: 'missing', proposals: [{ exceptionKind: 'missing-document', code: 'missing-document', params: {}, ...noEvidence }] };
  }
  if (!document.readable) {
    const params = { fileName: document.file.name };
    return { checks: NOT_CHECKED, status: 'unreadable', proposals: [{ exceptionKind: 'unreadable', code: 'scan', params, ...noEvidence }] };
  }

  const { fields } = document;
  const proposals: Proposal[] = [];
  const at = (...names: Parameters<typeof fieldEvidence>[1][]): Evidence[] => [ledger, ...names.flatMap((name) => fieldEvidence(document, name))];

  const documentAmount = fields.netAmountPln.value;
  const amount = compare(documentAmount, revenueAmount, (a, b) => a === b);
  const ledgerCurrencies = [...new Set(lines.map((line) => line.currency ?? BOOK_CURRENCY))];
  const ledgerCurrency = ledgerCurrencies.join(', ');
  const documentCurrency = fields.currency.value;
  const foreign = documentCurrency !== null && documentCurrency !== BOOK_CURRENCY;
  const ledgerForeign = foreign ? foreignAmount(lines) : null;
  const documentForeign = foreign ? fields.netAmountForeign.value : null;
  const sameCurrency = documentCurrency === null ? 'not-checked' : ledgerCurrency === documentCurrency ? 'passed' : 'failed';
  const currency: CheckResult = sameCurrency !== 'passed' || !foreign ? sameCurrency : compare(documentForeign, ledgerForeign, (a, b) => a === b);
  if (amount === 'failed' || currency === 'failed') {
    const code =
      sameCurrency === 'failed' ? 'currency' : currency === 'failed' ? 'foreign-amount' : foreign && currency === 'passed' ? 'exchange-rate' : 'amount';
    const params: Record<string, ExplanationParam> = { ledgerAmount: revenueAmount, documentAmount, ledgerCurrency, documentCurrency };
    if (foreign) Object.assign(params, { ledgerForeignAmount: ledgerForeign, documentForeignAmount: documentForeign });
    if (code === 'exchange-rate') {
      Object.assign(params, { invoiceRate: rate(documentAmount!, documentForeign!), ledgerRate: rate(revenueAmount, ledgerForeign!) });
    }
    proposals.push({
      exceptionKind: 'amount',
      code,
      params,
      effect: documentAmount === null ? null : addGr(revenueAmount, negateGr(documentAmount)),
      unexplained: toGr(0),
      evidence: foreign ? at('netAmountPln', 'currency', 'netAmountForeign') : at('netAmountPln', 'currency'),
    });
  }

  // AC-23: data sprzedaży, a bez niej data wystawienia; inny miesiąc lub rok to sygnał rozgraniczenia bez kwoty wpływu.
  const dateField = fields.saleDate.value !== null ? 'saleDate' : 'issueDate';
  const documentDate = fields[dateField].value;
  const year = compare(documentDate, entry.bookingDate, (a, b) => a.slice(0, 4) === b.slice(0, 4));
  const month = compare(documentDate, entry.bookingDate, (a, b) => yearMonth(a) === yearMonth(b));
  if (year === 'failed' || month === 'failed') {
    const kind = year === 'failed' ? 'other-year' : 'other-month';
    const params = { bookingDate: entry.bookingDate, documentDate, dateField };
    proposals.push({ exceptionKind: kind, code: kind, params, effect: null, unexplained: toGr(0), evidence: at(dateField) });
  }

  const ledgerTaxId = entry.counterpartyNip ?? entry.counterpartyTaxId;
  const buyerTaxId = fields.buyerTaxId.value;
  const counterparty = compare(buyerTaxId, ledgerTaxId, (a, b) => withoutCountry(a) === withoutCountry(b));
  if (counterparty === 'failed') {
    const params = { ledgerTaxId, documentTaxId: buyerTaxId, ledgerCounterparty: entry.counterparty };
    proposals.push({ exceptionKind: 'counterparty', code: 'counterparty', params, effect: toGr(0), unexplained: toGr(0), evidence: at('buyerTaxId') });
  }

  const documentKsef = fields.ksefNumber.value;
  const ksefNumber = compare(documentKsef, entry.ksefNumber, (a, b) => a === b);
  if (ksefNumber === 'failed') {
    const params = { ledgerKsefNumber: entry.ksefNumber, documentKsefNumber: documentKsef, fileName: document.file.name };
    proposals.push({ exceptionKind: 'ksef-number', code: 'ksef-number', params, effect: toGr(0), unexplained: toGr(0), evidence: at('ksefNumber') });
  }

  // Bez kwoty albo daty z faktury zgodności nie da się potwierdzić: pozycja bez dowodu, jak skan.
  const missing = [amount === 'not-checked' ? 'netAmountPln' : null, year === 'not-checked' ? 'saleDate, issueDate' : null].filter((name) => name !== null);
  if (missing.length > 0) {
    proposals.push({ exceptionKind: 'unreadable', code: 'missing-field', params: { fields: missing.join(', '), fileName: document.file.name }, ...noEvidence });
  }
  const checks: Checks = { amount, currency, month, year, counterparty, ksefNumber };
  const status: ProposedStatus = missing.length > 0 ? 'unreadable' : proposals.length > 0 ? 'difference' : 'match';
  return { checks, proposals, status };
}

/** `null` po stronie księgi albo faktury daje „niesprawdzone” (AC-27, AC-50). */
function compare<T>(documentValue: T | null, ledgerValue: T | null, same: (document: T, ledger: T) => boolean): CheckResult {
  if (documentValue === null || ledgerValue === null) return 'not-checked';
  return same(documentValue, ledgerValue) ? 'passed' : 'failed';
}

/** Kwota w walucie z wierszy przychodów (Ma plus, Wn minus); `null`, gdy któryś wiersz jej nie ma. */
function foreignAmount(lines: readonly EntryLine[]): Gr | null {
  if (lines.some((line) => line.foreignAmount === null)) return null;
  return addGr(...lines.map((line) => (line.credit >= line.debit ? line.foreignAmount! : negateGr(line.foreignAmount!))));
}

/** Kurs PLN za jednostkę waluty, 4 miejsca po przecinku, połowa od zera; tekst, żeby uniknąć ułamków. */
function rate(pln: Gr, foreign: Gr): string | null {
  if (foreign === 0) return null;
  const numerator = BigInt(pln) * RATE_SCALE;
  const denominator = BigInt(foreign);
  const negative = numerator < 0n !== denominator < 0n;
  const a = numerator < 0n ? -numerator : numerator;
  const b = denominator < 0n ? -denominator : denominator;
  const scaled = ((a * 2n + b) / (2n * b)).toString().padStart(5, '0');
  return `${negative && scaled !== '00000' ? '-' : ''}${scaled.slice(0, -4)}.${scaled.slice(-4)}`;
}

function toFinding(subject: string, proposal: Proposal): Finding {
  const { exceptionKind, code, params, effect, unexplained, evidence } = proposal;
  const result = createFinding({ area: 'revenue', subject, exceptionKind, explanation: { code, params }, effect, unexplained, evidence, proposedBy: PROPOSER });
  if (!result.ok) throw new Error(`Błąd silnika: ustalenie ${exceptionKind} (${result.error.detail})`);
  return result.value;
}
