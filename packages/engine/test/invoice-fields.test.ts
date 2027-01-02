import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createEngineRegistry,
  enterFieldManually,
  extractInvoiceFields,
  INVOICE_FIELDS,
  readPdfText,
  ruleFieldExtractor,
  RunLog,
  validate,
  type InvoiceDocument,
  type PdfText,
} from '../src/index';

const testData = (path: string): URL => new URL(`../../../test-data/${path}`, import.meta.url);

interface ExpectedDocument {
  pdf: string;
  readable: boolean;
  number: string;
  issueDate: string;
  saleDate: string | null;
  buyerTaxId: string;
  currency: string;
  netGr: number;
  netForeign: number | null;
  ksef: string | null;
  corrects: string | null;
}

const expected = JSON.parse(readFileSync(testData('expected/documents.json'), 'utf8')) as ExpectedDocument[];

async function readTestPdf(name: string): Promise<PdfText> {
  return readPdfText(readFileSync(testData(`2_Faktury_PDF/${name}`)), { fileName: name });
}

/** Tekst strony ułożony z wierszy; każdy wiersz to jeden fragment 10 pt od `x = 40`. */
function textOf(lines: readonly (string | [string, number][])[]): PdfText {
  const toFragments = (line: string | [string, number][]): [string, number][] => (typeof line === 'string' ? [[line, 40]] : line);
  return {
    source: { name: 'test.pdf', sha256: '0'.repeat(64), kind: 'pdf' },
    version: '1.0.0',
    status: 'text',
    readable: true,
    detail: null,
    pageCount: 1,
    pagesWithoutText: [],
    pages: [
      {
        page: 1,
        width: 595,
        height: 842,
        lines: lines.map((line, index) => {
          const fragments = toFragments(line).map(([text, x]) => ({
            text,
            position: { x, y: 50 + index * 14, width: text.length * 5, height: 10 },
            fontSize: 10,
          }));
          const last = fragments[fragments.length - 1]!.position;
          return {
            text: fragments.map((fragment) => fragment.text).join(' '),
            position: { x: fragments[0]!.position.x, y: 50 + index * 14, width: last.x + last.width - fragments[0]!.position.x, height: 10 },
            fragments,
          };
        }),
      },
    ],
  };
}

describe('invoice fields by rules (SPEC-001)', () => {
  it('AC-20: fields of all 123 readable files match documents.json', async () => {
    const readable = expected.filter((document) => document.readable);
    expect(readable).toHaveLength(123);
    for (const item of readable) {
      const { fields } = extractInvoiceFields(await readTestPdf(item.pdf));
      expect(
        {
          number: fields.number.value,
          issueDate: fields.issueDate.value,
          saleDate: fields.saleDate.value,
          buyerTaxId: fields.buyerTaxId.value,
          currency: fields.currency.value,
          netGr: fields.netAmountPln.value,
          netForeign: fields.netAmountForeign.value,
          ksef: fields.ksefNumber.value,
          corrects: fields.correctedNumber.value,
        },
        item.pdf,
      ).toEqual({
        number: item.number,
        issueDate: item.issueDate,
        saleDate: item.saleDate,
        buyerTaxId: item.buyerTaxId,
        currency: item.currency,
        netGr: item.netGr,
        netForeign: item.netForeign,
        ksef: item.ksef,
        corrects: item.corrects,
      });
    }
  });

  it('AC-21: every found field has page, position, raw text and rule; every empty field has a reason', async () => {
    for (const item of expected.filter((document) => document.readable)) {
      const document = extractInvoiceFields(await readTestPdf(item.pdf));
      expect(document.readable).toBe(true);
      for (const name of INVOICE_FIELDS) {
        const field = document.fields[name];
        expect(field.manual, `${item.pdf} ${name}`).toBe(false);
        if (field.value === null) {
          expect(field.missingReason, `${item.pdf} ${name}`).toMatch(/\S/);
          continue;
        }
        expect(field.page, `${item.pdf} ${name}`).toBe(1);
        expect(field.position!.width, `${item.pdf} ${name}`).toBeGreaterThan(0);
        expect(field.position!.height, `${item.pdf} ${name}`).toBeGreaterThan(0);
        expect(field.rawText, `${item.pdf} ${name}`).toMatch(/\S/);
        expect(field.rule, `${item.pdf} ${name}`).toMatch(/\S/);
        expect(field.missingReason).toBeNull();
      }
    }
  });

  it('AC-21: dok_001.pdf buyer tax ID comes from the buyer column and its position lies under the buyer header', async () => {
    const { fields } = extractInvoiceFields(await readTestPdf('dok_001.pdf'));
    expect(fields.buyerTaxId).toMatchObject({ value: '9053334444', rawText: '9053334444', page: 1, manual: false });
    expect(fields.buyerTaxId.position!.x).toBeGreaterThan(200);
    expect(fields.issueDate).toMatchObject({ value: '2026-02-05', rawText: '05-02-2026', rule: 'etykieta „Data wystawienia”' });
    expect(fields.saleDate.rawText).toBe('02-02-2026');
    expect(fields.netAmountPln).toMatchObject({ value: 4192718, rawText: '41 927,18' });
    expect(fields.netAmountForeign).toMatchObject({ value: null, page: null, position: null });
    expect(fields.netAmountForeign.missingReason).toMatch(/PLN/);
  });

  it('AC-20: a foreign currency invoice keeps the PLN amount from the document and the EU VAT number without prefix', async () => {
    const { fields } = extractInvoiceFields(await readTestPdf('dok_049.pdf'));
    expect(fields.currency.value).toBe('EUR');
    expect(fields.netAmountForeign).toMatchObject({ value: 871000, rawText: '8 710,00' });
    expect(fields.netAmountPln).toMatchObject({ value: 3632070, rule: 'etykieta „Wartość netto w PLN”' });
    expect(fields.buyerTaxId).toMatchObject({ value: '999000111', rawText: 'DE999000111' });
  });

  it('AC-20: a corrective invoice has its own number, the corrected number and a negative amount', async () => {
    const { fields } = extractInvoiceFields(await readTestPdf('dok_020.pdf'));
    expect(fields.number.value).toBe('KOR/1/08/2026');
    expect(fields.correctedNumber).toMatchObject({ value: 'FS/2/08/2026', rule: 'etykieta „Dotyczy faktury nr”' });
    expect(fields.netAmountPln.value).toBe(-500000);
  });

  it('AC-21: a missing sale date is empty with a reason, not copied from the issue date', async () => {
    const { fields } = extractInvoiceFields(await readTestPdf('dok_004.pdf'));
    expect(fields.saleDate).toMatchObject({ value: null, page: null, position: null, manual: false });
    expect(fields.saleDate.missingReason).toMatch(/Nie znaleziono/);
    expect(fields.correctedNumber.missingReason).toMatch(/nie jest oznaczony jako korekta/);
  });

  it('AC-21: two different values for one field make it empty and list both', () => {
    const { fields } = extractInvoiceFields(
      textOf(['Faktura nr FS/1/01/2026', 'Data wystawienia: 2026-01-05', 'Data wystawienia: 06.01.2026', 'Numer: FS/1/01/2026']),
    );
    expect(fields.number.value).toBe('FS/1/01/2026');
    expect(fields.issueDate).toMatchObject({ value: null, page: null, position: null });
    expect(fields.issueDate.missingReason).toMatch(/Niejednoznaczne.*2026-01-05.*06\.01\.2026/);
  });

  it('AC-21: a label with an unreadable value is empty with the raw text in the reason, never zero', () => {
    const { fields } = extractInvoiceFields(textOf(['Razem netto: 1.234 PLN', 'Data sprzedaży: 31.02.2026']));
    expect(fields.netAmountPln.value).toBeNull();
    expect(fields.netAmountPln.missingReason).toMatch(/1\.234/);
    expect(fields.saleDate.value).toBeNull();
    expect(fields.saleDate.missingReason).toMatch(/31\.02\.2026/);
  });

  it('AC-20: labels are general: other wording, PL prefix, buyer block below the seller and no buyer header', () => {
    const below = extractInvoiceFields(
      textOf([
        'Faktura VAT nr A/7/2026',
        'Data faktury: 2026/03/01',
        'Sprzedawca:',
        'NIP: 1112223335',
        'Nabywca:',
        'NIP: PL 905-333-44-44',
        'Razem netto: 1 000,00 zł',
      ]),
    );
    expect(below.fields.number.value).toBe('A/7/2026');
    expect(below.fields.issueDate.value).toBe('2026-03-01');
    expect(below.fields.buyerTaxId).toMatchObject({ value: '9053334444', rawText: 'PL 905-333-44-44' });
    expect(below.fields.currency).toMatchObject({ value: 'PLN', rawText: 'zł' });
    expect(below.fields.netAmountPln.value).toBe(100000);

    const noHeader = extractInvoiceFields(textOf(['NIP: 1112223335', 'NIP: 9053334444']));
    expect(noHeader.fields.buyerTaxId.value).toBeNull();
    expect(noHeader.fields.buyerTaxId.missingReason).toMatch(/Nabywca/);
  });

  it('AC-21: the buyer column is chosen by the header position, whichever side it is on', () => {
    const { fields } = extractInvoiceFields(
      textOf([
        [['Nabywca', 40], ['Sprzedawca', 300]],
        [['NIP: 9053334444', 40], ['NIP: 1112223335', 300]],
      ]),
    );
    // Wartość po „NIP: ” (5 znaków po 5 pt) w lewej kolumnie, nie numer sprzedawcy z prawej.
    expect(fields.buyerTaxId).toMatchObject({ value: '9053334444', rawText: '9053334444', position: { x: 65, width: 50 } });
  });

  it('AC-21: a foreign currency invoice without a PLN amount leaves it empty instead of converting', () => {
    const { fields } = extractInvoiceFields(textOf(['Wartość netto ogółem: 100,00 EUR', 'Kurs: 1 EUR = 4,30 PLN']));
    expect(fields.netAmountForeign.value).toBe(10000);
    expect(fields.netAmountPln.value).toBeNull();
    expect(fields.netAmountPln.missingReason).toMatch(/PLN/);
  });

  it('AC-21: a scan has every field empty with a reason; a manual entry is marked and parsed like the rule', async () => {
    const scan = extractInvoiceFields(await readTestPdf('dok_071.pdf'));
    expect(scan.readable).toBe(false);
    for (const name of INVOICE_FIELDS) {
      expect(scan.fields[name]).toMatchObject({ value: null, manual: false });
      expect(scan.fields[name].missingReason).toMatch(/skan/);
    }
    const entered = enterFieldManually(scan, 'issueDate', '10.11.2026');
    if (!entered.ok) throw new Error(entered.error);
    const updated: InvoiceDocument = entered.value;
    expect(updated.fields.issueDate).toMatchObject({
      value: '2026-11-10',
      rawText: '10.11.2026',
      manual: true,
      rule: 'wpis ręczny',
      missingReason: null,
    });
    expect(scan.fields.issueDate.value).toBeNull();
    expect(enterFieldManually(updated, 'netAmountPln', '1 234,56').ok && true).toBe(true);
    const bad = enterFieldManually(updated, 'netAmountPln', 'abc');
    expect(bad.ok).toBe(false);
  });

  it('AC-20: the rule extractor implements FieldExtractor and gives the same result every time', async () => {
    const text = await readTestPdf('dok_050.pdf');
    expect(ruleFieldExtractor.name).toBe('rules');
    const first = await ruleFieldExtractor.extract(text);
    expect(first).toEqual(extractInvoiceFields(text));
    expect(first.extractor).toEqual({ name: 'rules', version: ruleFieldExtractor.version });
    expect(await ruleFieldExtractor.extract(text)).toEqual(first);
  });

  it('AC-20: the invoice-fields tool records a run and its result matches the schema', async () => {
    const registry = createEngineRegistry();
    const result = await RunLog.empty().run(registry, 'invoice-fields', {
      parameters: {},
      inputs: [{ kind: 'data', name: 'dok_003.pdf', value: await readTestPdf('dok_003.pdf') }],
      by: 'Biegły A',
      at: '2027-01-02T10:00:00',
    });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(result.value.record).toMatchObject({ seq: 1, tool: 'invoice-fields', outcome: 'success' });
    expect(validate(registry.get('invoice-fields')!.result, result.value.value)).toBeNull();
    expect((result.value.value as InvoiceDocument).fields.ksefNumber.value).toBe('1112223335-20260410-D1B6C1EB0D7A-05');
  });
});
