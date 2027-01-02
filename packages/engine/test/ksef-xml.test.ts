import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createEngineRegistry,
  INVOICE_FIELDS,
  ksefChecksum,
  NOT_CONFIRMED_IN_KSEF,
  readKsefInvoice,
  readKsefInvoices,
  RunLog,
  validate,
  type InvoiceDocument,
  type KsefInvoiceDocument,
} from '../src/index';

const testData = (path: string): URL => new URL(`../../../test-data/${path}`, import.meta.url);

interface ExpectedKsef {
  xml: string;
  pdf: string;
  sha256: string;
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

const expected = JSON.parse(readFileSync(testData('expected/ksef-invoices.json'), 'utf8')) as ExpectedKsef[];
const bytesOf = (name: string): Uint8Array => readFileSync(testData(`4_Faktury_KSeF/${name}`));
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

function readTestXml(name: string): KsefInvoiceDocument {
  const result = readKsefInvoice(bytesOf(name), { fileName: name });
  if (!result.ok) throw new Error(`${name}: ${JSON.stringify(result.error)}`);
  return result.value;
}

const KSEF_NAME = '1112223335-20260101-000000000000-00.xml';

/** Najmniejsza faktura FA(3) w pamięci; `fa` to treść elementu `Fa`. */
function invoice(fa: string, options: { namespace?: string; systemCode?: string; prolog?: string } = {}): Uint8Array {
  const namespace = options.namespace ?? 'http://crd.gov.pl/wzor/2025/06/25/13775/';
  return encode(`<?xml version="1.0" encoding="UTF-8"?>${options.prolog ?? ''}
<Faktura xmlns="${namespace}">
  <Naglowek><KodFormularza kodSystemowy="${options.systemCode ?? 'FA (3)'}" wersjaSchemy="1-0E">FA</KodFormularza></Naglowek>
  <Podmiot1><DaneIdentyfikacyjne><NIP>1112223335</NIP></DaneIdentyfikacyjne></Podmiot1>
  <Podmiot2><DaneIdentyfikacyjne><NIP>9093334440</NIP></DaneIdentyfikacyjne></Podmiot2>
  <Fa>${fa}</Fa>
</Faktura>`);
}

const HEAD = '<KodWaluty>PLN</KodWaluty><P_1>2026-01-05</P_1><P_2>FS/1/01/2026</P_2>';
const row = (inner: string): string => `<FaWiersz><NrWierszaFa>1</NrWierszaFa>${inner}</FaWiersz>`;

function read(bytes: Uint8Array, fileName = KSEF_NAME): KsefInvoiceDocument {
  const result = readKsefInvoice(bytes, { fileName });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

describe('KSeF XML invoices (SPEC-003)', () => {
  it('AC-45: fields of all 93 files match ksef-invoices.json; net sum 5 295 488,47 zł', () => {
    const files = readdirSync(testData('4_Faktury_KSeF')).filter((name) => name.endsWith('.xml'));
    expect(files).toHaveLength(93);
    expect(expected).toHaveLength(93);
    let sum = 0;
    for (const item of expected) {
      const document = readTestXml(item.xml);
      const { fields } = document;
      expect(document.file.sha256, item.xml).toBe(item.sha256);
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
        item.xml,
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
      sum += fields.netAmountPln.value!;
    }
    expect(sum).toBe(529548847);
  });

  it('AC-46: every field has the file and an XML element path; the result is the same Document type as PDF', () => {
    for (const item of expected) {
      const document: InvoiceDocument = readTestXml(item.xml);
      expect(document.file).toEqual({ name: item.xml, sha256: item.sha256, kind: 'ksef-xml' });
      expect(document.readable).toBe(true);
      expect(Object.keys(document.fields).sort()).toEqual([...INVOICE_FIELDS].sort());
      for (const name of INVOICE_FIELDS) {
        const field = document.fields[name];
        expect(field.page, `${item.xml} ${name}`).toBeNull();
        expect(field.position, `${item.xml} ${name}`).toBeNull();
        if (field.value === null) {
          expect(field.missingReason, `${item.xml} ${name}`).toMatch(/\S/);
        } else if (name !== 'ksefNumber') {
          expect(field.xmlPath, `${item.xml} ${name}`).toMatch(/^\/Faktura\//);
          expect(field.rawText, `${item.xml} ${name}`).toMatch(/\S/);
        }
      }
    }
    const paths = readTestXml('1112223335-20260402-B9A79E760826-CD.xml').fields;
    expect(paths.number.xmlPath).toBe('/Faktura/Fa/P_2');
    expect(paths.buyerTaxId.xmlPath).toBe('/Faktura/Podmiot2/DaneIdentyfikacyjne/NIP');
    expect(paths.netAmountPln).toMatchObject({ xmlPath: '/Faktura/Fa/P_13_1', rawText: '83431.24', computed: false });
  });

  it('AC-47: net amount is the sum of P_13_*, negative on a correction, empty with a reason for margin (P_13_11)', () => {
    const summed = read(invoice(`${HEAD}<P_6>2026-01-05</P_6><P_13_1>100.00</P_13_1><P_13_2>50.50</P_13_2><P_13_7>0.25</P_13_7>`));
    expect(summed.fields.netAmountPln).toMatchObject({
      value: 15075,
      xmlPath: '/Faktura/Fa/P_13_1 + /Faktura/Fa/P_13_2 + /Faktura/Fa/P_13_7',
    });
    const correction = readTestXml('1112223335-20260828-0A485A0E9FF5-A6.xml').fields;
    expect(correction.netAmountPln.value).toBe(-500000);
    expect(correction.correctedNumber).toMatchObject({
      value: 'FS/2/08/2026',
      xmlPath: '/Faktura/Fa/DaneFaKorygowanej/NrFaKorygowanej',
    });
    const mixed = read(invoice(`${HEAD}<P_6>2026-01-05</P_6><P_13_1>-100.00</P_13_1><P_13_2>30.00</P_13_2><RodzajFaktury>KOR</RodzajFaktury>`));
    expect(mixed.fields.netAmountPln.value).toBe(-7000);
    expect(mixed.fields.correctedNumber).toMatchObject({ value: null, missingReason: expect.stringMatching(/NrFaKorygowanej/) });
    const margin = read(invoice(`${HEAD}<P_6>2026-01-05</P_6><P_13_1>100.00</P_13_1><P_13_11>20.00</P_13_11>`));
    expect(margin.fields.netAmountPln).toMatchObject({ value: null, missingReason: expect.stringMatching(/marż/) });
    const none = read(invoice(`${HEAD}<P_6>2026-01-05</P_6>`));
    expect(none.fields.netAmountPln).toMatchObject({ value: null, missingReason: expect.stringMatching(/P_13_/) });
    const subGrosz = read(invoice(`${HEAD}<P_6>2026-01-05</P_6><P_13_1>1.005</P_13_1>`));
    expect(subGrosz.fields.netAmountPln).toMatchObject({ value: null, missingReason: expect.stringMatching(/1\.005/) });
    expect(summed.fields.correctedNumber).toMatchObject({ value: null, missingReason: expect.stringMatching(/nie jest korektą/) });
  });

  it('AC-47: advance and settlement invoices keep the P_13_* amount and carry a warning with the invoice kind (decision 3A)', () => {
    const fa = (kind: string): string => `${HEAD}<P_6>2026-01-05</P_6><P_13_1>100.00</P_13_1><RodzajFaktury>${kind}</RodzajFaktury>`;
    const messages: Record<string, RegExp> = {
      ZAL: /^Faktura zaliczkowa: kwota to zaliczka, nie przychód$/,
      KOR_ZAL: /^Korekta faktury zaliczkowej/,
      ROZ: /^Faktura rozliczeniowa: kwota może nie obejmować zaliczek$/,
      KOR_ROZ: /^Korekta faktury rozliczeniowej/,
    };
    for (const [kind, message] of Object.entries(messages)) {
      const document = read(invoice(fa(kind)));
      expect(document.fields.netAmountPln.value).toBe(10000);
      expect(document.notes.filter((note) => note.code === 'advance-invoice')).toEqual([
        { code: 'advance-invoice', severity: 'warning', message: expect.stringMatching(message) },
      ]);
    }
    for (const kind of ['VAT', 'KOR', 'UPR']) {
      expect(read(invoice(fa(kind))).notes.some((note) => note.code === 'advance-invoice')).toBe(false);
    }
    expect(read(invoice(`${HEAD}<P_13_1>1.00</P_13_1>`)).notes.some((note) => note.code === 'advance-invoice')).toBe(false);
  });

  it('AC-48: sale date is P_6, else the same P_6A of all rows; different dates or OkresFa leave it empty', () => {
    const rows = readTestXml('1112223335-20261125-873B960A5C17-40.xml').fields.saleDate;
    expect(rows).toMatchObject({ value: '2026-11-23', xmlPath: '/Faktura/Fa/FaWiersz[1]/P_6A + /Faktura/Fa/FaWiersz[2]/P_6A' });
    const same = read(invoice(`${HEAD}${row('<P_6A>2026-01-03</P_6A>')}${row('<P_6A>2026-01-03</P_6A>')}`));
    expect(same.fields.saleDate.value).toBe('2026-01-03');
    const different = read(invoice(`${HEAD}${row('<P_6A>2026-01-03</P_6A>')}${row('<P_6A>2026-01-04</P_6A>')}`));
    expect(different.fields.saleDate).toMatchObject({ value: null, missingReason: expect.stringMatching(/2026-01-03.*2026-01-04/) });
    const partial = read(invoice(`${HEAD}${row('<P_6A>2026-01-03</P_6A>')}${row('')}`));
    expect(partial.fields.saleDate).toMatchObject({ value: null, missingReason: expect.stringMatching(/nie wszystkie wiersze/) });
    const period = read(invoice(`${HEAD}<OkresFa><P_6_Od>2026-01-01</P_6_Od><P_6_Do>2026-01-31</P_6_Do></OkresFa>`));
    expect(period.fields.saleDate).toMatchObject({ value: null, missingReason: expect.stringMatching(/OkresFa/) });
    const none = read(invoice(HEAD));
    expect(none.fields.saleDate).toMatchObject({ value: null, missingReason: expect.stringMatching(/daty wystawienia/) });
    expect(none.fields.issueDate.value).toBe('2026-01-05');
  });

  it('AC-49: PLN net for a foreign currency is amount × KursWaluty rounded half away from zero, marked as computed; missing or different rates leave it empty', () => {
    const eur = readTestXml('1112223335-20260608-8DDF8B55CEB3-81.xml').fields;
    expect(eur.netAmountForeign).toMatchObject({ value: 2565600, computed: false, xmlPath: '/Faktura/Fa/P_13_6_2' });
    expect(eur.netAmountPln).toMatchObject({ value: 10518960, computed: true, rawText: '25656.00 × 4.10' });
    expect(eur.netAmountPln.xmlPath).toContain('/Faktura/Fa/FaWiersz[1]/KursWaluty');
    const eurHead = HEAD.replace('PLN', 'EUR');
    const noRate = read(invoice(`${eurHead}<P_13_1>100.00</P_13_1>${row('')}`));
    expect(noRate.fields.netAmountPln).toMatchObject({ value: null, missingReason: expect.stringMatching(/KursWaluty/) });
    expect(noRate.fields.netAmountForeign.value).toBe(10000);
    const twoRates = read(invoice(`${eurHead}<P_13_1>100.00</P_13_1>${row('<KursWaluty>4.10</KursWaluty>')}${row('<KursWaluty>4.2</KursWaluty>')}`));
    expect(twoRates.fields.netAmountPln).toMatchObject({ value: null, missingReason: expect.stringMatching(/4\.10.*4\.2/) });
    const sameRate = read(invoice(`${eurHead}<P_13_1>100.10</P_13_1>${row('<KursWaluty>4.1000</KursWaluty>')}${row('<KursWaluty>4.1</KursWaluty>')}`));
    expect(sameRate.fields.netAmountPln).toMatchObject({ value: 41041, computed: true });
    const fraction = read(invoice(`${eurHead}<P_13_1>100.01</P_13_1>${row('<KursWaluty>4.1234</KursWaluty>')}`));
    expect(fraction.fields.netAmountPln).toMatchObject({ value: 41238, computed: true, rule: expect.stringMatching(/pełnego grosza \(połowa od zera\)/) });
    const half = read(invoice(`${eurHead}<P_13_1>100.00</P_13_1>${row('<KursWaluty>4.12345</KursWaluty>')}`));
    expect(half.fields.netAmountPln.value).toBe(41235);
    const halfNegative = read(invoice(`${eurHead}<P_13_1>-100.00</P_13_1>${row('<KursWaluty>4.12345</KursWaluty>')}`));
    expect(halfNegative.fields.netAmountPln.value).toBe(-41235);
    const belowHalf = read(invoice(`${eurHead}<P_13_1>-100.00</P_13_1>${row('<KursWaluty>4.123449</KursWaluty>')}`));
    expect(belowHalf.fields.netAmountPln.value).toBe(-41234);
  });

  it('AC-50: the KSeF number comes from a file name of the full KSeF form; faktura_01–03 have none', () => {
    const named = readTestXml('1112223335-20260402-B9A79E760826-CD.xml').fields.ksefNumber;
    expect(named).toMatchObject({
      value: '1112223335-20260402-B9A79E760826-CD',
      rawText: '1112223335-20260402-B9A79E760826-CD.xml',
      xmlPath: null,
      rule: 'nazwa pliku od jednostki',
    });
    for (const name of ['faktura_01.xml', 'faktura_02.xml', 'faktura_03.xml']) {
      const field = readTestXml(name).fields.ksefNumber;
      expect(field, name).toMatchObject({ value: null, xmlPath: null, rule: 'nazwa pliku od jednostki' });
      expect(field.missingReason, name).toMatch(/nazwa pliku/);
    }
    expect(read(invoice(HEAD), 'kopia 1112223335-20260402-B9A79E760826-CD.xml').fields.ksefNumber.value).toBeNull();
  });

  it('AC-51: a wrong CRC-8 checksum is a warning, not a rejection; checksums in the test set are wrong on purpose', () => {
    expect(ksefChecksum('123456789')).toBe('F4');
    const body = '1112223335-20260101-000000000000';
    const valid = read(invoice(HEAD), `${body}-${ksefChecksum(body)}.xml`);
    expect(valid.notes.map((note) => note.code)).toEqual(['not-confirmed-in-ksef']);
    const wrong = read(invoice(HEAD), `${body}-${ksefChecksum(body) === 'FF' ? '00' : 'FF'}.xml`);
    expect(wrong.fields.ksefNumber.value).toMatch(/^1112223335-20260101-000000000000-/);
    expect(wrong.notes[0]).toMatchObject({ code: 'ksef-checksum', severity: 'warning', message: expect.stringContaining(ksefChecksum(body)) });
    // Sumy w zestawie są losowe, więc jedna z 90 (C5466C330498-96) przypadkiem się zgadza (szansa 1/256 na plik).
    let warned = 0;
    for (const item of expected.filter((entry) => entry.ksef !== null)) {
      const document = readTestXml(item.xml);
      expect(document.fields.ksefNumber.value).toBe(item.ksef);
      if (document.notes.some((note) => note.code === 'ksef-checksum' && note.severity === 'warning')) warned += 1;
    }
    expect(warned).toBe(89);
  });

  it('AC-52: other structure version, broken XML, non-invoice XML and DTD have separate errors; other files are read', () => {
    const files = [
      { name: 'fa2.xml', bytes: invoice(HEAD, { namespace: 'http://crd.gov.pl/wzor/2023/06/29/12648/', systemCode: 'FA (2)' }) },
      { name: 'code.xml', bytes: invoice(HEAD, { systemCode: 'FA (2)' }) },
      { name: 'broken.xml', bytes: encode('<?xml version="1.0"?><Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/"><Fa>') },
      { name: 'jpk.xml', bytes: encode('<?xml version="1.0"?><JPK xmlns="http://jpk.mf.gov.pl/wzor/2016/03/09/03091/"/>') },
      { name: 'dok.pdf', bytes: encode('%PDF-1.7') },
      { name: 'dtd.xml', bytes: invoice(HEAD, { prolog: '<!DOCTYPE Faktura [<!ENTITY x "FS/1">]>' }) },
      { name: 'entity.xml', bytes: invoice(`${HEAD.replace('FS/1/01/2026', '&x;')}`) },
      { name: 'faktura_01.xml', bytes: bytesOf('faktura_01.xml') },
    ];
    const { documents, rejected } = readKsefInvoices(files);
    expect(documents.map((document) => document.file.name)).toEqual(['faktura_01.xml']);
    expect(rejected.map(({ fileName, error }) => [fileName, error.code])).toEqual([
      ['fa2.xml', 'unsupported-version'],
      ['code.xml', 'unsupported-version'],
      ['broken.xml', 'malformed-xml'],
      ['jpk.xml', 'not-invoice'],
      ['dok.pdf', 'not-invoice'],
      ['dtd.xml', 'forbidden-dtd'],
      ['entity.xml', 'malformed-xml'],
    ]);
    expect(rejected[0]!.error).toMatchObject({ found: expect.stringContaining('12648') });
    expect(rejected[1]!.error).toMatchObject({ found: expect.stringContaining('FA (2)') });
  });

  it('AC-55: every XML document carries the notice that the file was not confirmed in KSeF', () => {
    expect(NOT_CONFIRMED_IN_KSEF).toBe('Pliku nie potwierdzono w KSeF');
    for (const item of expected) {
      expect(readTestXml(item.xml).notes).toContainEqual({ code: 'not-confirmed-in-ksef', severity: 'info', message: NOT_CONFIRMED_IN_KSEF });
    }
  });

  it('AC-46: the ksef-xml tool records a run, matches its schema and gives the same result every time', async () => {
    const registry = createEngineRegistry();
    const name = '1112223335-20260608-8DDF8B55CEB3-81.xml';
    const bytes = bytesOf(name);
    const file = { kind: 'file' as const, name, size: bytes.length, read: async function* () { yield bytes; } };
    const result = await RunLog.empty().run(registry, 'ksef-xml', { parameters: {}, inputs: [file], by: 'Biegły A', at: '2027-01-02T10:00:00' });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(result.value.record).toMatchObject({ seq: 1, tool: 'ksef-xml', outcome: 'success' });
    expect(validate(registry.get('ksef-xml')!.result, result.value.value)).toBeNull();
    expect(result.value.value).toEqual(readTestXml(name));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe((result.value.value as KsefInvoiceDocument).file.sha256);
  });
});
