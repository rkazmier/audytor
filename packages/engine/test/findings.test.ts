import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CUTOFF_SIGNALS,
  createFinding,
  extractInvoiceFields,
  findingId,
  readPdfText,
  toGr,
  type Decision,
  type Evidence,
  type ExceptionKind,
  type Finding,
  type FindingInput,
} from '../src/index';

const testData = (path: string): URL => new URL(`../../../test-data/${path}`, import.meta.url);
const sha256 = (url: URL): string => createHash('sha256').update(readFileSync(url)).digest('hex');
const LEDGER = { name: 'JPK_KR_PD_2026.xml', sha256: sha256(testData('1_Ksiegi/JPK_KR_PD_2026.xml')) };
const RULE = { kind: 'rule', name: 'cases-fixture', version: '1.0.0' } as const;

interface Case {
  id: string;
  journalNo: string | null;
  ledgerDocNo: string;
  pdf: string | null;
  ledgerNetGr: number | null;
  documentNetGr: number | null;
  exception: string | null;
  effectGr: number;
  unexplainedGr: number;
}

const cases = JSON.parse(readFileSync(testData('expected/cases.json'), 'utf8')) as Case[];

/** Etykiety rodzajów wyjątku z `cases.json`. */
const KIND_OF_LABEL: Readonly<Record<string, ExceptionKind>> = {
  Kwota: 'amount',
  'Inny miesiąc': 'other-month',
  'Inny rok': 'other-year',
  'Brak dokumentu': 'missing-document',
  Nieczytelny: 'unreadable',
  'Zapis podwójny': 'duplicate-entry',
  Kontrahent: 'counterparty',
  'Numer dokumentu': 'document-number',
  'Numer KSeF': 'ksef-number',
  'Brak zapisu': 'missing-entry',
};

const ledgerEvidence = (journalNo: string): Evidence => ({ kind: 'ledger-entry', file: LEDGER, journalNo, account: null });

/** Dowód z pola faktury odczytanego z prawdziwego PDF (strona i położenie). */
async function documentEvidence(pdf: string): Promise<Evidence> {
  const url = testData(`2_Faktury_PDF/${pdf}`);
  const field = extractInvoiceFields(await readPdfText(readFileSync(url), { fileName: pdf })).fields.number;
  if (field.page === null || field.position === null) throw new Error(`${pdf}: brak położenia numeru`);
  return { kind: 'document-field', file: { name: pdf, sha256: sha256(url) }, field: 'number', location: { kind: 'pdf', page: field.page, position: field.position } };
}

/** Zapis przypadków z `cases.json` jako ustaleń i przykładowych decyzji biegłego (AC-44). */
async function fromCases(): Promise<{ findings: Finding[]; decisions: Decision[] }> {
  const findings: Finding[] = [];
  const decisions: Decision[] = [];
  for (const item of cases.filter((c) => c.exception !== null)) {
    const kind = KIND_OF_LABEL[item.exception as string] as ExceptionKind;
    const cutoff = CUTOFF_SIGNALS.includes(kind);
    const created = createFinding({
      area: 'revenue',
      subject: item.journalNo ?? `document:${item.ledgerDocNo}`,
      exceptionKind: kind,
      explanation: { code: 'test-case', params: { case: item.id, ledgerNetGr: item.ledgerNetGr, documentNetGr: item.documentNetGr } },
      effect: cutoff ? null : toGr(item.effectGr),
      unexplained: toGr(item.unexplainedGr),
      evidence: [item.journalNo === null ? await documentEvidence(item.pdf as string) : ledgerEvidence(item.journalNo)],
      proposedBy: RULE,
    });
    if (!created.ok) throw new Error(`${item.id}: ${JSON.stringify(created.error)}`);
    findings.push(created.value);
    if (cutoff) {
      decisions.push({
        revenueLineKey: created.value.subject,
        findingId: created.value.id,
        kind: 'approved',
        misstatement: toGr(item.effectGr),
        by: 'Biegły A',
        at: '2027-01-02T10:00:00',
        comment: 'Przykładowa decyzja z cases.json',
      });
    }
  }
  return { findings, decisions };
}

function validInput(overrides: Partial<FindingInput> = {}): FindingInput {
  return {
    area: 'revenue',
    subject: '4/SP/02/2026',
    exceptionKind: 'amount',
    explanation: { code: 'amount-difference', params: { ledgerNetGr: 15460000, documentNetGr: 14560000 } },
    effect: toGr(900000),
    unexplained: toGr(0),
    evidence: [ledgerEvidence('4/SP/02/2026')],
    proposedBy: RULE,
    ...overrides,
  };
}

describe('findings (SPEC-002)', () => {
  it('AC-41: a finding has id, area, exception kind, explanation with params, effect, unexplained, evidence and proposer', () => {
    const result = createFinding(validInput());
    expect(result.ok).toBe(true);
    const finding = (result as { value: Finding }).value;
    expect(Object.keys(finding).sort()).toEqual(
      ['area', 'effect', 'evidence', 'exceptionKind', 'explanation', 'id', 'proposedBy', 'subject', 'unexplained'].sort(),
    );
    expect(finding).toMatchObject({
      id: 'revenue:amount:4/SP/02/2026',
      area: 'revenue',
      exceptionKind: 'amount',
      explanation: { code: 'amount-difference', params: { ledgerNetGr: 15460000, documentNetGr: 14560000 } },
      effect: 900000,
      unexplained: 0,
      proposedBy: { kind: 'rule', name: 'cases-fixture', version: '1.0.0' },
    });
    expect(Object.isFrozen(finding.evidence[0])).toBe(true);
    for (const kind of ['agent', 'auditor'] as const) {
      expect(createFinding(validInput({ proposedBy: { kind, name: 'x', version: '1' } })).ok).toBe(true);
    }
  });

  it('AC-41: amounts are whole grosze; a fraction or an unsafe integer is an error', () => {
    const effect = createFinding(validInput({ effect: 0.5 as never }));
    expect(effect).toEqual({ ok: false, error: expect.objectContaining({ code: 'invalid-amount', field: 'effect' }) });
    const unexplained = createFinding(validInput({ unexplained: (Number.MAX_SAFE_INTEGER + 1) as never }));
    expect(unexplained).toEqual({ ok: false, error: expect.objectContaining({ code: 'invalid-amount', field: 'unexplained' }) });
  });

  it('AC-42: evidence points to a ledger entry, a PDF field, an XML field or a run record', async () => {
    const evidence: Evidence[] = [
      { kind: 'ledger-entry', file: LEDGER, journalNo: '4/SP/02/2026', account: '700' },
      await documentEvidence('dok_105.pdf'),
      { kind: 'document-field', file: { name: 'faktura.xml', sha256: 'a'.repeat(64) }, field: 'netAmountPln', location: { kind: 'xml', path: '/Faktura/Fa/P_13_1' } },
      { kind: 'run', seq: 1, tool: 'import-jpk-kr-pd', toolVersion: '1.0.0' },
    ];
    const result = createFinding(validInput({ evidence }));
    expect(result.ok && result.value.evidence).toEqual(evidence);
  });

  it('AC-42: a finding without evidence or with incomplete evidence cannot be created', () => {
    expect(createFinding(validInput({ evidence: [] }))).toEqual({ ok: false, error: expect.objectContaining({ code: 'no-evidence' }) });
    const broken: [unknown, string][] = [
      [{ kind: 'ledger-entry', file: { name: 'x.xml', sha256: '' }, journalNo: '1', account: null }, 'evidence[0].file.sha256'],
      [{ kind: 'ledger-entry', file: LEDGER, journalNo: ' ', account: null }, 'evidence[0].journalNo'],
      [{ kind: 'document-field', file: LEDGER, field: 'number', location: { kind: 'pdf', page: 0, position: { x: 0, y: 0, width: 1, height: 1 } } }, 'evidence[0].location.page'],
      [{ kind: 'document-field', file: LEDGER, field: 'number', location: { kind: 'pdf', page: 1 } }, 'evidence[0].location.position'],
      [{ kind: 'document-field', file: LEDGER, field: 'number', location: { kind: 'xml', path: '' } }, 'evidence[0].location.path'],
      [{ kind: 'run', seq: 0, tool: 't', toolVersion: '1' }, 'evidence[0].seq'],
      [{ kind: 'note', text: 'bez źródła' }, 'evidence[0].kind'],
    ];
    for (const [item, field] of broken) {
      const result = createFinding(validInput({ evidence: [item as Evidence] }));
      expect(result).toEqual({ ok: false, error: expect.objectContaining({ code: 'invalid-evidence', field }) });
    }
  });

  it('AC-43: a finding has no approval field, even when proposed by the auditor', () => {
    const input = { ...validInput({ proposedBy: { kind: 'auditor', name: 'Biegły A', version: '1' } }), approved: true, status: 'approved' };
    const result = createFinding(input);
    expect(result.ok).toBe(true);
    const finding = (result as { value: Finding }).value;
    expect(finding).not.toHaveProperty('approved');
    expect(finding).not.toHaveProperty('status');
    // @ts-expect-error `Finding` nie ma pola „zatwierdzone” — zatwierdza wyłącznie `Decision`.
    expect(finding.approved).toBeUndefined();
  });

  it('AC-44: cases.json maps to 15 findings without losing exception kind or amounts; T04, T12, T14, T17 have none', async () => {
    const { findings } = await fromCases();
    expect(findings).toHaveLength(15);
    const caseOf = (finding: Finding): string => finding.explanation.params['case'] as string;
    for (const id of ['T04', 'T12', 'T14', 'T17']) expect(findings.map(caseOf)).not.toContain(id);

    const saved = JSON.parse(JSON.stringify(findings)) as Finding[];
    expect(saved).toEqual(findings);
    const labelOf = Object.fromEntries(Object.entries(KIND_OF_LABEL).map(([label, kind]) => [kind, label]));
    for (const finding of saved) {
      const item = cases.find((c) => c.id === caseOf(finding)) as Case;
      expect(labelOf[finding.exceptionKind]).toBe(item.exception);
      expect(finding.unexplained).toBe(item.unexplainedGr);
      if (!CUTOFF_SIGNALS.includes(finding.exceptionKind)) expect(finding.effect).toBe(item.effectGr);
      expect(finding.explanation.params).toMatchObject({ ledgerNetGr: item.ledgerNetGr, documentNetGr: item.documentNetGr });
    }
  });

  it('AC-44: finding ids are the same on every run and unique', async () => {
    const first = await fromCases();
    const second = await fromCases();
    const ids = first.findings.map((finding) => finding.id);
    expect(second.findings.map((finding) => finding.id)).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain(findingId('revenue', 'missing-entry', 'document:FS/11/12/2026'));
  });

  it('AC-44: effectGr of T02 and T03 goes to Decision, not to the finding (AC-71)', async () => {
    const { findings, decisions } = await fromCases();
    const t02 = findings.find((finding) => finding.explanation.params['case'] === 'T02') as Finding;
    const t03 = findings.find((finding) => finding.explanation.params['case'] === 'T03') as Finding;
    expect(t02.effect).toBeNull();
    expect(t03.effect).toBeNull();
    expect(decisions.map((decision) => [decision.findingId, decision.misstatement])).toEqual([
      [t02.id, 11800000],
      [t03.id, 0],
    ]);
    const withEffect = createFinding(validInput({ exceptionKind: 'other-year', effect: toGr(11800000) }));
    expect(withEffect).toEqual({ ok: false, error: expect.objectContaining({ code: 'cutoff-effect' }) });
  });
});
