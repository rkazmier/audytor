import { createReadStream, readFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  addManualAssignment,
  buildPopulation,
  combineSamples,
  compareDocuments,
  createEngineRegistry,
  exportWorkpaper,
  extractInvoiceFields,
  importJpkKrPd,
  linkDocuments,
  readPdfText,
  RunLog,
  sha256Hex,
  TEST_FORMULAS,
  toGr,
  validate,
  type Decision,
  type Engagement,
  type SourceFile,
  type WorkpaperInput,
  type WorkpaperItem,
} from '../src/index';

const testData = (path: string): URL => new URL(`../../../test-data/${path}`, import.meta.url);
const ACCOUNTS = ['700-1', '730-1'];
interface Case { id: string; journalNo: string | null; note: string; effectGr: number }
const cases = (JSON.parse(readFileSync(testData('expected/cases.json'), 'utf8')) as Case[]).filter((item) => item.journalNo !== null);
const documentsJson = JSON.parse(readFileSync(testData('expected/documents.json'), 'utf8')) as { pdf: string }[];
const NO_EVIDENCE = ['T05', 'T07', 'T16'];

const book = await importJpkKrPd(createReadStream(testData('1_Ksiegi/JPK_KR_PD_2026.xml')), { fileName: 'JPK_KR_PD_2026.xml' });
if (!book.ok) throw new Error(JSON.stringify(book.error));
const { source, entries } = book.value;
const pdfs = await Promise.all(
  documentsJson.map(async ({ pdf }) => extractInvoiceFields(await readPdfText(readFileSync(testData(`2_Faktury_PDF/${pdf}`)), { fileName: pdf }))),
);
const documents = linkDocuments([], pdfs).records;
const t16 = cases.find((item) => item.id === 'T16')!.journalNo!;
const manualAssignments = addManualAssignment([], { journalNo: t16, documentSha256: documents.find((d) => d.file.name === 'dok_071.pdf')!.file.sha256 });
const compared = compareDocuments({ ledger: source, entries, accounts: ACCOUNTS, documents, manualAssignments });
if (!compared.ok) throw new Error(JSON.stringify(compared.error));
const population = buildPopulation(entries, ACCOUNTS);
const combined = combineSamples(population, [
  { method: 'custom', name: 'Zestaw przypadków testowych', justification: 'Przykład ma pokazać każdy rodzaj wyniku', list: cases.map((item) => item.journalNo!) },
]);
if (!combined.ok) throw new Error(JSON.stringify(combined.error));

const sampled = new Set(combined.value.items.map((item) => item.key.split('|')[0]));
const items: WorkpaperItem[] = compared.value.comparisons
  .filter((comparison) => sampled.has(comparison.journalNo))
  .map((comparison) => {
    const entry = entries.find((item) => item.journalNo === comparison.journalNo)!;
    const record = documents.find((item) => item.file.sha256 === comparison.documentSha256);
    const fields = record?.readable ? record.fields : null;
    return {
      ...comparison,
      accounts: [...new Set(entry.lines.map((line) => line.account).filter((account) => ACCOUNTS.includes(account)))],
      bookingDate: entry.bookingDate,
      counterpartyTaxId: entry.counterpartyNip ?? entry.counterpartyTaxId,
      methods: ['custom'],
      document:
        record === undefined
          ? null
          : {
              fileName: record.file.name,
              page: fields?.netAmountPln.page ?? 1,
              number: fields?.number.value ?? null,
              saleDate: fields?.saleDate.value ?? null,
              issueDate: fields?.issueDate.value ?? null,
              buyerTaxId: fields?.buyerTaxId.value ?? null,
              netAmount: comparison.documentAmount,
            },
    };
  });

const decision = (item: Case): Decision => ({
  journalNo: item.journalNo!,
  kind: NO_EVIDENCE.includes(item.id) ? 'to-clarify' : 'approved',
  misstatement: NO_EVIDENCE.includes(item.id) ? null : toGr(item.effectGr),
  closure: null,
  by: 'Biegły A',
  at: '2027-01-02T10:00:00',
  comment: item.note,
});
const engagement: Engagement = {
  entityName: 'Firma Testowa Przykład Sp. z o.o.',
  periodStart: '2026-01-01' as Engagement['periodStart'],
  periodEnd: '2026-12-31' as Engagement['periodEnd'],
  ksbVersion: 'Dotychczasowe brzmienie (okres kończy się przed 31.12.2027)',
  revenueAccounts: ACCOUNTS,
  overallMateriality: toGr(40_000_000),
  performanceMateriality: toGr(30_000_000),
  clearlyTrivialThreshold: toGr(500_000),
};
const sourceFiles: SourceFile[] = [source, ...documents.map((document) => document.file)];
const INPUT: WorkpaperInput = {
  engagement, sourceFiles, ledgerControl: 'Zaliczona: sumy kontrolne, Winien = Ma, zgodność z ZOiS', population, sample: combined.value, items, decisions: cases.map(decision),
};

interface XCell { f?: string; v?: string }
type Book = Record<string, Record<string, XCell>>;
const unescape = (value: string) =>
  value.replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/** Wczytuje skoroszyt ponownie: nazwa zakładki → adres → formuła albo wartość. */
function load(bytes: Uint8Array): Book {
  const files = unzipSync(bytes);
  const workbook = strFromU8(files['xl/workbook.xml']!);
  const names = [...workbook.matchAll(/<sheet [^>]*name="([^"]+)"/g)].map((match) => unescape(match[1]!));
  return Object.fromEntries(
    names.map((name, i) => {
      const xml = strFromU8(files[`xl/worksheets/sheet${i + 1}.xml`]!);
      const cells: Record<string, XCell> = {};
      for (const [, ref, body = ''] of xml.matchAll(/<c r="([A-Z]+\d+)"[^>]*?(?:\/>|>(.*?)<\/c>)/g)) {
        const f = /<f>(.*?)<\/f>/.exec(body)?.[1];
        const v = /<t[^>]*>(.*?)<\/t>/.exec(body)?.[1] ?? /<v>(.*?)<\/v>/.exec(body)?.[1];
        cells[ref!] = { ...(f !== undefined && { f: unescape(f) }), ...(v !== undefined && { v: unescape(v) }) };
      }
      return [name, cells];
    }),
  );
}

const template = load(readFileSync(testData('Arkusz_roboczy_przychody_propozycja.xlsx')));
const result = exportWorkpaper(INPUT);
if (!result.ok) throw new Error(JSON.stringify(result.error));
const exported = load(result.value.bytes);
const rowOf = (book: Book, journalNo: string) => Object.entries(book['Test']!).find(([ref, cell]) => ref.startsWith('C') && cell.v === journalNo)![0].slice(1);
const num = (cell: XCell | undefined) => (cell?.v === undefined ? null : Math.round(Number(cell.v) * 100));

describe('workpaper export (SPEC-001)', () => {
  it('AC-32: the sheets of the template come first, followed by source files and the sample', () => {
    expect(Object.keys(exported)).toEqual([...Object.keys(template), 'Pliki źródłowe', 'Próba']);
  });

  it('AC-32: labels and headers are the same as in the template; the "Test" sheet adds column AA "Zamknięcie"', () => {
    for (const [sheet, refs] of [['Zlecenie', /^A(4|5|6|7|8|9|1[0-9])$/], ['Test', /^[A-Z]4$/], ['Zniekształcenia', /^A([3-9]|1[0-5]|18)$/]] as const) {
      const expected = Object.entries(template[sheet]!).filter(([ref]) => refs.test(ref));
      expect(expected.length).toBeGreaterThan(5);
      for (const [ref, cell] of expected) expect([sheet, ref, exported[sheet]![ref]?.v]).toEqual([sheet, ref, cell.v]);
    }
    expect(exported['Test']!['AA4']!.v).toBe('Zamknięcie');
  });

  it('AC-32: formulas O–R in every row and all formulas in "Zniekształcenia" are the same as in the template', () => {
    for (const sheet of ['Test', 'Zniekształcenia']) {
      const formulas = Object.entries(template[sheet]!).filter(([ref, cell]) => cell.f !== undefined && !/^[TWX]\d/.test(ref));
      expect(formulas.length).toBeGreaterThan(sheet === 'Test' ? 200 : 10);
      for (const [ref, cell] of formulas) expect([sheet, ref, exported[sheet]![ref]?.f]).toEqual([sheet, ref, cell.f]);
    }
  });

  it('AC-32: W is the amount from the decision and X follows AC-29 and AC-66 (answer 1A in #13)', () => {
    expect(exported['Test']!['X5']!.f).toBe('IF(H5="",0,IF(AND(OR(T5="Brak dokumentu",T5="Nieczytelna"),AA5=""),H5,IF(OR(V5="",V5="Zatwierdzona"),0,H5)))');
    expect(TEST_FORMULAS['X']).toContain('AA#=""');
    expect(exported['Test']!['W55']).toEqual({});
    for (const item of cases) {
      const [ours, theirs] = [rowOf(exported, item.journalNo!), rowOf(template, item.journalNo!)];
      for (const column of ['D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'S', 'V']) {
        const [a, b] = [exported['Test']![`${column}${ours}`], template['Test']![`${column}${theirs}`]];
        const value = (cell: XCell | undefined) => (column === 'H' || column === 'N' ? num(cell) : (cell?.v ?? ''));
        expect([item.id, column, value(a)]).toEqual([item.id, column, value(b)]);
      }
      const effect = NO_EVIDENCE.includes(item.id) ? null : item.effectGr;
      expect([item.id, num(exported['Test']![`W${ours}`])]).toEqual([item.id, effect]);
    }
  });

  it('AC-32: T is the status proposed by the engine, not a formula (answer B in #49)', () => {
    const label = { match: 'Zgodna', difference: 'Różnica', missing: 'Brak dokumentu', unreadable: 'Nieczytelna' } as const;
    for (const item of items) {
      const cell = exported['Test']![`T${rowOf(exported, item.journalNo)}`]!;
      expect([item.journalNo, cell.f, cell.v]).toEqual([item.journalNo, undefined, label[item.proposedStatus]]);
    }
    expect(exported['Test']!['T55']).toEqual({});
    expect(exported['Zniekształcenia']!['B6']!.f).toBe('COUNTIF(Test!$T$5:$T$55,"Zgodna")');
  });

  it('AC-32: a readable invoice with an amount but no dates stays "Nieczytelna", so X keeps the full amount until closure', () => {
    const base = items.find((item) => item.proposedStatus === 'match')!;
    const undated: WorkpaperItem = { ...base, proposedStatus: 'unreadable', document: { ...base.document!, saleDate: null, issueDate: null } };
    const approved: Decision = { ...cases.map(decision)[0]!, journalNo: base.journalNo, kind: 'approved', misstatement: toGr(0), closure: null };
    const out = exportWorkpaper({ ...INPUT, items: [undated], decisions: [approved] });
    if (!out.ok) throw new Error(JSON.stringify(out.error));
    const sheet = load(out.value.bytes)['Test']!;
    expect([sheet['K5'], sheet['L5'], sheet['N5']!.v !== undefined]).toEqual([{}, {}, true]);
    expect(sheet['T5']).toEqual({ v: 'Nieczytelna' });
    expect(sheet['X5']!.f).toContain('T5="Nieczytelna"),AA5=""),H5,');
  });

  it('AC-32: an item without evidence counts as unexplained before any decision and the sheet shows the test is not closed (answer A in #49)', () => {
    // X przed decyzją: pierwszy warunek po pustym H to brak dowodu bez zamknięcia, bez sprawdzania V.
    expect(TEST_FORMULAS['X']!.indexOf('AA#=""),H#')).toBeLessThan(TEST_FORMULAS['X']!.indexOf('V#'));
    const out = exportWorkpaper({ ...INPUT, decisions: [] });
    if (!out.ok) throw new Error(JSON.stringify(out.error));
    const sheet = load(out.value.bytes)['Zniekształcenia']!;
    expect(sheet['A16']!.v).toBe('Pozycje bez decyzji biegłego');
    expect(sheet['B16']!.f).toBe('COUNTIFS(Test!$H$5:$H$55,"<>",Test!$V$5:$V$55,"")');
    expect(sheet['C16']!.f).toBe('IF(B16+B17>0,"Test niezamknięty","")');
    expect(sheet['B17']!.f).toBe('COUNTIFS(Test!$T$5:$T$55,"Brak dokumentu",Test!$AA$5:$AA$55,"")+COUNTIFS(Test!$T$5:$T$55,"Nieczytelna",Test!$AA$5:$AA$55,"")');
    expect(sheet['A18']!.v).toBe('Wniosek biegłego');
  });

  it('AC-32: T has a list of statuses for rows added by hand and a note that it does not recalculate', () => {
    const xml = strFromU8(unzipSync(result.value.bytes)['xl/worksheets/sheet2.xml']!);
    expect(xml).toContain('<dataValidations count="5"><dataValidation type="list" allowBlank="1" sqref="T5:T55"><formula1>"Zgodna,Różnica,Brak dokumentu,Nieczytelna"</formula1>');
    expect(exported['Test']!['A2']!.v).toContain('nie przelicza się');
  });

  it('AC-32: the engagement sheet carries the engagement and thresholds; source files are listed with SHA-256', () => {
    const sheet = exported['Zlecenie']!;
    expect([sheet['B4']!.v, sheet['B5']!.v, sheet['B6']!.v]).toEqual(['Firma Testowa Przykład Sp. z o.o.', '2026-01-01 do 2026-12-31', 'Przychody: 700-1, 730-1']);
    expect(sheet['B9']!.v).toContain('JPK_KR_PD_2026.xml; 124 pliki PDF');
    expect([16, 17, 18, 19].map((row) => num(sheet[`B${row}`]))).toEqual([723_664_634, 40_000_000, 30_000_000, 500_000]);
    const files = exported['Pliki źródłowe']!;
    expect(files['B4']!.v).toBe('JPK_KR_PD_2026.xml');
    expect(files['D4']!.v).toBe(source.sha256);
    expect(files[`B${3 + sourceFiles.length}`]!.v).toBe(sourceFiles.at(-1)!.name);
  });

  it('AC-32: the sample sheet describes the method, parameters, algorithm version and the reason for every item', () => {
    const sheet = exported['Próba']!;
    const values = Object.values(sheet).map((cell) => cell.v);
    expect(values).toContain('nie przenosić na cały zbiór');
    expect(values).toContain(combined.value.methods[0]!.algorithmVersion);
    expect(values.some((value) => value?.includes('"justification":"Przykład ma pokazać każdy rodzaj wyniku"'))).toBe(true);
    expect(num(sheet['B6'])).toBe(combined.value.items.length * 100);
    expect(values.filter((value) => value === '1. Własna')).toHaveLength(combined.value.items.length);
  });

  it('AC-32: a longer sample extends the formula ranges; the same input gives the same file', () => {
    const many = items.flatMap((item) => [0, 1, 2].map((i) => ({ ...item, journalNo: `${item.journalNo}#${i}` })));
    const decisions = many.flatMap((item) => (item.proposedStatus === 'match' ? [{ ...cases.map(decision)[0]!, journalNo: item.journalNo, misstatement: toGr(0) }] : []));
    const long = exportWorkpaper({ ...INPUT, items: many, decisions });
    if (!long.ok) throw new Error(JSON.stringify(long.error));
    const last = 4 + many.length;
    expect(load(long.value.bytes)['Zniekształcenia']!['B9']!.f).toBe(`SUM(Test!$W$5:$W$${last})`);
    const again = exportWorkpaper(INPUT);
    expect(again.ok && again.value.sha256).toBe(result.value.sha256);
    expect(result.value.sha256).toBe(sha256Hex(result.value.bytes));
  });

  it('AC-32: invalid decisions stop the export with the misstatements error', () => {
    const decisions = INPUT.decisions.map((item, i) => (i === 0 ? { ...item, misstatement: null } : item));
    expect(exportWorkpaper({ ...INPUT, decisions })).toMatchObject({ ok: false, error: { code: 'misstatement-required' } });
  });

  it('AC-32: the export-workpaper tool runs through the run log and returns the file in base64', async () => {
    const registry = createEngineRegistry();
    const run = await RunLog.empty().run(registry, 'export-workpaper', {
      parameters: {},
      inputs: [{ kind: 'data', name: 'workpaper', value: INPUT }],
      by: 'Biegły A',
      at: '2027-01-02T10:00:00',
    });
    if (!run.ok) throw new Error(JSON.stringify(run.error));
    expect(validate(registry.get('export-workpaper')!.result, run.value.value)).toBeNull();
    const value = run.value.value as { sha256: string; base64: string; size: number };
    expect(value.sha256).toBe(result.value.sha256);
    expect(Uint8Array.from(Buffer.from(value.base64, 'base64'))).toEqual(result.value.bytes);
  });
});
