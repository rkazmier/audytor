import { createReadStream, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  addManualAssignment,
  compareDocuments,
  createEngineRegistry,
  extractInvoiceFields,
  importJpkKr,
  importJpkKrPd,
  linkDocuments,
  readPdfText,
  RunLog,
  validate,
  type ComparisonResult,
  type EntryComparison,
  type ExceptionKind,
  type InvoiceRecord,
  type JournalEntry,
  type MatchInput,
  type ProposedStatus,
  type SourceFile,
} from '../src/index';

const testData = (path: string): URL => new URL(`../../../test-data/${path}`, import.meta.url);
const ACCOUNTS = ['700-1', '730-1'];

interface Case {
  id: string;
  journalNo: string | null;
  pdf: string | null;
  ledgerNetGr: number | null;
  exception: string | null;
  status: string;
  effectGr: number;
  unexplainedGr: number;
}
const cases = JSON.parse(readFileSync(testData('expected/cases.json'), 'utf8')) as Case[];
const documentsJson = JSON.parse(readFileSync(testData('expected/documents.json'), 'utf8')) as { pdf: string }[];
const caseOf = (id: string): Case => cases.find((item) => item.id === id)!;

/** Etykiety z `cases.json` i `docs/glossary.md`. */
const KIND: Record<string, ExceptionKind> = {
  Kwota: 'amount',
  'Inny miesiąc': 'other-month',
  'Inny rok': 'other-year',
  'Brak dokumentu': 'missing-document',
  Nieczytelny: 'unreadable',
  'Zapis podwójny': 'duplicate-entry',
  Kontrahent: 'counterparty',
  'Numer dokumentu': 'document-number',
  'Numer KSeF': 'ksef-number',
};
const STATUS: Record<string, ProposedStatus> = { Zgodna: 'match', Różnica: 'difference', 'Brak dokumentu': 'missing', Nieczytelna: 'unreadable' };

async function ledger(name: string, read: typeof importJpkKr): Promise<{ source: SourceFile; entries: readonly JournalEntry[] }> {
  const result = await read(createReadStream(testData(`1_Ksiegi/${name}`)), { fileName: name });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}
const jpkPd = await ledger('JPK_KR_PD_2026.xml', importJpkKrPd);
const jpk = await ledger('JPK_KR_2026.xml', importJpkKr);
const pdfs = await Promise.all(
  documentsJson.map(async ({ pdf }) => extractInvoiceFields(await readPdfText(readFileSync(testData(`2_Faktury_PDF/${pdf}`)), { fileName: pdf }))),
);
const documents = linkDocuments([], pdfs).records;
const shaOf = (fileName: string): string => documents.find((document) => document.file.name === fileName)!.file.sha256;
const scanAssigned = addManualAssignment([], { journalNo: caseOf('T16').journalNo!, documentSha256: shaOf('dok_071.pdf') });

function compare(overrides: Partial<MatchInput> = {}, book = jpkPd): ComparisonResult {
  const result = compareDocuments({ ledger: book.source, entries: book.entries, accounts: ACCOUNTS, documents, ...overrides });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}
const of = (result: ComparisonResult, id: string): EntryComparison => result.comparisons.find((item) => item.journalNo === caseOf(id).journalNo)!;
const findingOf = (result: ComparisonResult, id: string, kind: ExceptionKind) =>
  result.findings.find((finding) => finding.subject === caseOf(id).journalNo && finding.exceptionKind === kind)!;

describe('comparing entries with invoices and proposing a status (SPEC-001)', () => {
  const full = compare();
  const assigned = compare({ manualAssignments: scanAssigned });
  const plain = compare({}, jpk);
  const caseJournalNos = new Set(cases.map((item) => item.journalNo));

  it('AC-26: whole JPK_KR_PD set: 112 matching, 11 differences, 3 without a document, 1 unassigned scan', () => {
    expect(full.comparisons).toHaveLength(126);
    expect(full.statusCounts).toEqual({ match: 112, difference: 11, missing: 3, unreadable: 0 });
    expect(full.unassignedScans.map((ref) => ref.fileName)).toEqual(['dok_071.pdf']);
  });

  it('AC-26: after assigning dok_071.pdf to FS/3/11/2026: 2 without a document and 1 unreadable', () => {
    expect(assigned.statusCounts).toEqual({ match: 112, difference: 11, missing: 2, unreadable: 1 });
    expect(assigned.unassignedScans).toEqual([]);
    expect(of(assigned, 'T16')).toMatchObject({ documentNo: 'FS/3/11/2026', proposedStatus: 'unreadable', exceptionKinds: ['unreadable'] });
  });

  it('AC-27: whole JPK_KR set: 114 matching, 9 differences, 3 without a document; counterparty and KSeF number are not checked', () => {
    expect(plain.statusCounts).toEqual({ match: 114, difference: 9, missing: 3, unreadable: 0 });
    expect(plain.comparisons.every((item) => item.checks.counterparty === 'not-checked' && item.checks.ksefNumber === 'not-checked')).toBe(true);
    expect(of(plain, 'T08').proposedStatus).toBe('match');
    expect(of(plain, 'T18').proposedStatus).toBe('match');
  });

  it('AC-28: T01–T18 have the status and exception kind from cases.json; T19 is listed as an invoice without an entry', () => {
    for (const item of cases.filter((c) => c.journalNo !== null)) {
      const comparison = of(assigned, item.id);
      expect(comparison.proposedStatus, item.id).toBe(STATUS[item.status]);
      expect(comparison.exceptionKinds, item.id).toEqual(item.exception === null ? [] : [KIND[item.exception]]);
      expect(comparison.revenueAmount, item.id).toBe(item.ledgerNetGr);
    }
    const t19 = caseOf('T19');
    expect(assigned.documentsWithoutEntry).toEqual([expect.objectContaining({ fileName: t19.pdf, note: 'completeness-out-of-scope' })]);
    expect(assigned.findings.some((finding) => finding.exceptionKind === 'missing-entry')).toBe(false);
  });

  it('AC-28: amounts of the findings: effect and unexplained amount as in cases.json (cut-off signals have no effect)', () => {
    for (const item of cases.filter((c) => c.journalNo !== null && c.exception !== null)) {
      const finding = findingOf(assigned, item.id, KIND[item.exception!]!);
      expect(finding.unexplained, item.id).toBe(item.unexplainedGr);
      expect(finding.effect, item.id).toBe(['Inny miesiąc', 'Inny rok'].includes(item.exception!) ? null : item.effectGr);
      expect(finding.evidence[0], item.id).toMatchObject({ kind: 'ledger-entry', journalNo: item.journalNo });
    }
    expect(assigned.findings).toHaveLength(15 - 1);
  });

  it('AC-28: every other entry of the whole set matches, with all checks passed (KSeF number not checked when the ledger has none)', () => {
    const others = full.comparisons.filter((item) => !caseJournalNos.has(item.journalNo));
    expect(others).toHaveLength(126 - 18);
    for (const item of others) {
      expect(item, item.journalNo).toMatchObject({ proposedStatus: 'match', findingIds: [] });
      const { ksefNumber, ...rest } = item.checks;
      expect(Object.values(rest).every((result) => result === 'passed'), item.journalNo).toBe(true);
      const ledgerKsef = jpkPd.entries.find((entry) => entry.journalNo === item.journalNo)!.ksefNumber;
      expect(ksefNumber, item.journalNo).toBe(ledgerKsef === null || item.document === null ? 'not-checked' : 'passed');
    }
  });

  it('AC-23: sale date first, issue date without it; other month and other year are separate cut-off signals', () => {
    expect(findingOf(full, 'T02', 'other-year').explanation).toEqual({
      code: 'other-year',
      params: { bookingDate: '2026-12-31', documentDate: expect.stringMatching(/^2027-01-/), dateField: 'saleDate' },
    });
    expect(of(full, 'T02').checks).toMatchObject({ year: 'failed', month: 'failed' });
    expect(findingOf(full, 'T03', 'other-month').explanation.params).toMatchObject({ dateField: 'saleDate', documentDate: expect.stringMatching(/^2026-05-/) });
    expect(of(full, 'T03').checks).toMatchObject({ year: 'passed', month: 'failed' });
    expect(of(full, 'T04').checks).toMatchObject({ year: 'passed', month: 'passed' });
    expect(of(full, 'T17').checks).toMatchObject({ year: 'passed', month: 'passed' });
    expect(findingOf(full, 'T03', 'other-month').evidence[1]).toMatchObject({ kind: 'document-field', field: 'saleDate', file: { name: 'dok_022.pdf' } });
  });

  it('AC-24: lines of one entry on different revenue accounts are summed before comparing with the net amount (T12)', () => {
    const entry = jpkPd.entries.find((e) => e.journalNo === caseOf('T12').journalNo)!;
    expect(entry.lines.filter((line) => ACCOUNTS.includes(line.account)).length).toBeGreaterThan(1);
    expect(of(full, 'T12')).toMatchObject({ revenueAmount: 9600000, documentAmount: 9600000, proposedStatus: 'match' });
    expect(of(full, 'T12').checks.amount).toBe('passed');
  });

  it('AC-28: an understandable explanation: amount with both values, exchange rate for T09, counterparty and KSeF number', () => {
    expect(findingOf(full, 'T01', 'amount').explanation).toEqual({
      code: 'amount',
      params: { ledgerAmount: 15460000, documentAmount: 14560000, ledgerCurrency: 'PLN', documentCurrency: 'PLN' },
    });
    expect(findingOf(full, 'T09', 'amount').explanation).toEqual({
      code: 'exchange-rate',
      params: {
        ledgerAmount: 6032160,
        documentAmount: 5466645,
        ledgerCurrency: 'EUR',
        documentCurrency: 'EUR',
        ledgerForeignAmount: 1256700,
        documentForeignAmount: 1256700,
        invoiceRate: '4.3500',
        ledgerRate: '4.8000',
      },
    });
    expect(of(full, 'T09').checks).toMatchObject({ amount: 'failed', currency: 'passed' });
    expect(findingOf(full, 'T08', 'counterparty').explanation.params).toMatchObject({ ledgerTaxId: expect.any(String), documentTaxId: expect.any(String) });
    const { ledgerKsefNumber, documentKsefNumber } = findingOf(full, 'T18', 'ksef-number').explanation.params as Record<string, string>;
    expect(ledgerKsefNumber).not.toBe(documentKsefNumber);
    expect(ledgerKsefNumber!.slice(0, -1)).toBe(documentKsefNumber!.slice(0, -1));
  });

  it('AC-27: a document without the net amount is not a match: the entry is unreadable, with the amount unexplained', () => {
    const t01 = caseOf('T01');
    const base = documents.find((document) => document.file.name === t01.pdf)!;
    const emptyAmount: InvoiceRecord = { ...base, fields: { ...base.fields, netAmountPln: { ...base.fields.netAmountPln, value: null } } };
    const result = compare({ documents: documents.map((document) => (document === base ? emptyAmount : document)) });
    expect(of(result, 'T01')).toMatchObject({ proposedStatus: 'unreadable', exceptionKinds: ['unreadable'] });
    expect(of(result, 'T01').checks.amount).toBe('not-checked');
    expect(findingOf(result, 'T01', 'unreadable')).toMatchObject({ explanation: { code: 'missing-field', params: { fields: 'netAmountPln' } }, unexplained: t01.ledgerNetGr });
  });

  it('AC-26: the same input gives the same result; the compare-documents tool records a run and matches its schema', async () => {
    expect(compare()).toEqual(full);
    const registry = createEngineRegistry();
    const result = await RunLog.empty().run(registry, 'compare-documents', {
      parameters: { accounts: ACCOUNTS, manualAssignments: scanAssigned },
      inputs: [
        { kind: 'data', name: 'ledger', value: jpkPd },
        { kind: 'data', name: 'documents', value: { records: documents } },
      ],
      by: 'Biegły A',
      at: '2027-01-02T12:00:00',
    });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(result.value.record).toMatchObject({ tool: 'compare-documents', outcome: 'success' });
    expect(validate(registry.get('compare-documents')!.result, result.value.value)).toBeNull();
    expect((result.value.value as ComparisonResult).statusCounts).toEqual(assigned.statusCounts);
  });
});
