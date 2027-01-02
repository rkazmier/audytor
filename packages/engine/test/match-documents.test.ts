import { createReadStream, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  addManualAssignment,
  createEngineRegistry,
  extractInvoiceFields,
  importJpkKr,
  importJpkKrPd,
  linkDocuments,
  matchDocuments,
  readPdfText,
  removeManualAssignment,
  RunLog,
  validate,
  type InvoiceRecord,
  type JournalEntry,
  type MatchInput,
  type MatchResult,
  type SourceFile,
} from '../src/index';

const testData = (path: string): URL => new URL(`../../../test-data/${path}`, import.meta.url);
const ACCOUNTS = ['700-1', '730-1'];

interface Case {
  id: string;
  journalNo: string | null;
  ledgerDocNo: string;
  pdf: string | null;
  ledgerNetGr: number | null;
  exception: string | null;
}
const cases = JSON.parse(readFileSync(testData('expected/cases.json'), 'utf8')) as Case[];
const documentsJson = JSON.parse(readFileSync(testData('expected/documents.json'), 'utf8')) as { pdf: string }[];
const caseOf = (id: string): Case => cases.find((item) => item.id === id)!;

async function ledger(name: string, read: typeof importJpkKr): Promise<{ source: SourceFile; entries: readonly JournalEntry[] }> {
  const result = await read(createReadStream(testData(`1_Ksiegi/${name}`)), { fileName: name });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}
const jpkPd = await ledger('JPK_KR_PD_2026.xml', importJpkKrPd);
const jpk = await ledger('JPK_KR_2026.xml', importJpkKr);
const pdfs = await Promise.all(
  documentsJson.map(async ({ pdf }) =>
    extractInvoiceFields(await readPdfText(readFileSync(testData(`2_Faktury_PDF/${pdf}`)), { fileName: pdf })),
  ),
);
const documents = linkDocuments([], pdfs).records;
const shaOf = (fileName: string): string => documents.find((document) => document.file.name === fileName)!.file.sha256;

function match(overrides: Partial<MatchInput> = {}, book = jpkPd): MatchResult {
  const result = matchDocuments({ ledger: book.source, entries: book.entries, accounts: ACCOUNTS, documents, ...overrides });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}
const entryMatch = (result: MatchResult, journalNo: string) => result.matches.find((item) => item.journalNo === journalNo)!;

/** Kopia faktury z innym plikiem i polami, do przypadków, których nie ma w zestawie testowym. */
function invoiceLike(base: InvoiceRecord, name: string, values: Record<string, unknown>): InvoiceRecord {
  const fields = { ...base.fields } as Record<string, unknown>;
  for (const [field, value] of Object.entries(values)) fields[field] = { ...base.fields[field as keyof typeof base.fields], value };
  const file = { name, sha256: name.padEnd(64, '0'), kind: 'pdf' as const };
  return { ...base, file, files: [file], fields: fields as unknown as InvoiceRecord['fields'] };
}

describe('matching ledger entries to invoices (SPEC-001)', () => {
  const full = match();

  it('AC-22: every revenue entry of T01–T18 points to the invoice from cases.json; T05, T07 and the scan T16 have none', () => {
    expect(full.matches).toHaveLength(126);
    for (const item of cases.filter((c) => c.journalNo !== null)) {
      const found = entryMatch(full, item.journalNo!);
      const expected = item.exception === 'Nieczytelny' ? null : item.pdf;
      expect(found.document?.fileName ?? null, item.id).toBe(expected);
    }
    const withoutDocument = full.matches.filter((item) => item.document === null).map((item) => item.journalNo);
    expect(new Set(withoutDocument)).toEqual(new Set(['T05', 'T07', 'T16'].map((id) => caseOf(id).journalNo)));
  });

  it('AC-22: KSeF number first; a KSeF number that matches no invoice falls back to the document number key (T18)', () => {
    const withKsef = full.matches.filter((item) => jpkPd.entries.find((e) => e.journalNo === item.journalNo)!.ksefNumber !== null);
    expect(withKsef.filter((item) => item.rule !== 'ksef-number' && item.document !== null).map((item) => item.journalNo)).toEqual([
      caseOf('T18').journalNo,
    ]);
    expect(entryMatch(full, caseOf('T18').journalNo!)).toMatchObject({ rule: 'document-number-key', document: { fileName: 'dok_097.pdf' } });
  });

  it('AC-22: a differently written number (T13) points to the invoice and gets a „document number” finding with both numbers', () => {
    const t13 = entryMatch(full, caseOf('T13').journalNo!);
    expect(t13).toMatchObject({ document: { fileName: 'dok_021.pdf', number: 'FS/2/04/2026' }, sameNumber: false });
    const numberFindings = full.findings.filter((finding) => finding.exceptionKind === 'document-number');
    expect(numberFindings.map((finding) => finding.subject)).toEqual([caseOf('T13').journalNo]);
    const [finding] = numberFindings;
    expect(finding!.id).toBe(`revenue:document-number:${caseOf('T13').journalNo}`);
    expect(finding!.explanation.params).toMatchObject({ ledgerNumber: 'fs 2-04-2026', documentNumber: 'FS/2/04/2026' });
    expect(finding!.effect).toBe(0);
    expect(finding!.evidence.map((evidence) => evidence.kind)).toEqual(['ledger-entry', 'document-field']);
    expect(finding!.evidence[1]).toMatchObject({ file: { name: 'dok_021.pdf' }, field: 'number', location: { kind: 'pdf', page: 1 } });
  });

  it('AC-25: the second entry of the same invoice (T06) gets a „duplicate entry” finding; the first one does not', () => {
    const t06 = caseOf('T06');
    const second = entryMatch(full, t06.journalNo!);
    const first = full.matches.find((item) => item.document?.fileName === t06.pdf && item.journalNo !== t06.journalNo)!;
    expect(first.duplicateOf).toBeNull();
    expect(second.duplicateOf).toBe(first.journalNo);
    const duplicates = full.findings.filter((finding) => finding.exceptionKind === 'duplicate-entry');
    expect(duplicates.map((finding) => [finding.subject, finding.effect])).toEqual([[t06.journalNo, t06.ledgerNetGr]]);
    expect(duplicates[0]!.evidence.slice(0, 2)).toMatchObject([{ journalNo: t06.journalNo }, { journalNo: first.journalNo }]);
    expect(full.matches.filter((item) => item.duplicateOf !== null)).toHaveLength(1);
  });

  it('AC-22: lists the invoice without an entry (T19, completeness out of scope) and the unassigned scan', () => {
    expect(full.documentsWithoutEntry).toEqual([
      { documentSha256: shaOf('dok_042.pdf'), fileName: 'dok_042.pdf', number: 'FS/11/12/2026', note: 'completeness-out-of-scope' },
    ]);
    expect(full.unassignedScans).toEqual([{ documentSha256: shaOf('dok_071.pdf'), fileName: 'dok_071.pdf', number: null }]);
  });

  it('AC-22: JPK_KR without KSeF numbers matches the same invoices by the document number key', () => {
    const plain = match({}, jpk);
    expect(plain.matches.every((item) => item.rule !== 'ksef-number')).toBe(true);
    expect(plain.matches.map((item) => [item.journalNo, item.document?.fileName ?? null])).toEqual(
      full.matches.map((item) => [item.journalNo, item.document?.fileName ?? null]),
    );
  });

  it('AC-22: manual assignment of the scan to FS/3/11/2026 and its undo', () => {
    const t16 = caseOf('T16');
    const assignments = addManualAssignment([], { journalNo: t16.journalNo!, documentSha256: shaOf('dok_071.pdf') });
    const assigned = match({ manualAssignments: assignments });
    expect(entryMatch(assigned, t16.journalNo!)).toMatchObject({ rule: 'manual', document: { fileName: 'dok_071.pdf' }, sameNumber: null });
    expect(assigned.unassignedScans).toEqual([]);
    expect(match({ manualAssignments: removeManualAssignment(assignments, t16.journalNo!) })).toEqual(full);
    const unknown = matchDocuments({ ledger: jpkPd.source, entries: jpkPd.entries, accounts: ACCOUNTS, documents, manualAssignments: [{ journalNo: 'X', documentSha256: shaOf('dok_071.pdf') }] });
    expect(unknown).toMatchObject({ ok: false, error: { code: 'unknown-entry' } });
  });

  it('AC-22: amount, date and counterparty only resolve ambiguity; similarity alone gives a hint, not a match', () => {
    const t01 = caseOf('T01');
    const entry = jpkPd.entries.find((e) => e.journalNo === t01.journalNo)!;
    const base = documents.find((document) => document.file.name === t01.pdf)!;
    const single: JournalEntry = { ...entry, ksefNumber: null };
    const input = { ledger: jpkPd.source, entries: [single], accounts: ACCOUNTS };
    const sameNumber = invoiceLike(base, 'dok_x.pdf', { netAmountPln: t01.ledgerNetGr, buyerTaxId: '0000000000', issueDate: '2026-01-01', saleDate: null });
    const resolved = matchDocuments({ ...input, documents: [base, sameNumber] });
    expect(resolved.ok && resolved.value.matches[0]).toMatchObject({ document: { fileName: 'dok_105.pdf' }, resolvedBy: ['date', 'counterparty'], ambiguous: [] });
    const twin = invoiceLike(base, 'dok_y.pdf', {});
    const ambiguous = matchDocuments({ ...input, documents: [base, twin] });
    expect(ambiguous.ok && ambiguous.value.matches[0]).toMatchObject({ document: null, rule: null, hints: [] });
    expect(ambiguous.ok && ambiguous.value.matches[0]!.ambiguous.map((ref) => ref.fileName)).toEqual(['dok_105.pdf', 'dok_y.pdf']);
    const otherNumber = invoiceLike(base, 'dok_z.pdf', { number: 'FS/77/02/2026' });
    const hinted = matchDocuments({ ...input, documents: [otherNumber] });
    expect(hinted.ok && hinted.value.matches[0]).toMatchObject({ document: null, hints: [{ fileName: 'dok_z.pdf', agreements: ['date', 'counterparty'] }] });
    expect(hinted.ok && hinted.value.documentsWithoutEntry.map((ref) => ref.fileName)).toEqual(['dok_z.pdf']);
  });

  it('AC-22: the same input gives the same result; the match-documents tool records a run and matches its schema', async () => {
    expect(match()).toEqual(full);
    const registry = createEngineRegistry();
    const result = await RunLog.empty().run(registry, 'match-documents', {
      parameters: { accounts: ACCOUNTS, manualAssignments: [] },
      inputs: [
        { kind: 'data', name: 'ledger', value: jpkPd },
        { kind: 'data', name: 'documents', value: { records: documents } },
      ],
      by: 'Biegły A',
      at: '2027-01-02T10:00:00',
    });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(result.value.record).toMatchObject({ tool: 'match-documents', outcome: 'success' });
    expect(validate(registry.get('match-documents')!.result, result.value.value)).toBeNull();
  });
});
