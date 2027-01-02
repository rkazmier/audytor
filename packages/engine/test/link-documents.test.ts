import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createEngineRegistry,
  extractInvoiceFields,
  linkDocuments,
  readKsefInvoice,
  readPdfText,
  RunLog,
  validate,
  type DocumentField,
  type InvoiceDocument,
  type InvoiceFields,
  type InvoiceRecord,
  type KsefInvoiceDocument,
} from "../src/index";

const testData = (path: string): URL =>
  new URL(`../../../test-data/${path}`, import.meta.url);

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

const documentsJson = JSON.parse(
  readFileSync(testData("expected/documents.json"), "utf8"),
) as ExpectedDocument[];
const ksefJson = JSON.parse(
  readFileSync(testData("expected/ksef-invoices.json"), "utf8"),
) as (ExpectedDocument & { xml: string })[];

function readXml(bytes: Uint8Array, fileName: string): KsefInvoiceDocument {
  const result = readKsefInvoice(bytes, { fileName });
  if (!result.ok)
    throw new Error(`${fileName}: ${JSON.stringify(result.error)}`);
  return result.value;
}

const xmls = ksefJson.map((item) =>
  readXml(readFileSync(testData(`4_Faktury_KSeF/${item.xml}`)), item.xml),
);
const pdfs = await Promise.all(
  documentsJson.map(async (item) =>
    extractInvoiceFields(
      await readPdfText(readFileSync(testData(`2_Faktury_PDF/${item.pdf}`)), {
        fileName: item.pdf,
      }),
    ),
  ),
);

const valuesOf = (record: InvoiceRecord): Record<string, unknown> => ({
  number: record.fields.number.value,
  issueDate: record.fields.issueDate.value,
  saleDate: record.fields.saleDate.value,
  buyerTaxId: record.fields.buyerTaxId.value,
  currency: record.fields.currency.value,
  netGr: record.fields.netAmountPln.value,
  netForeign: record.fields.netAmountForeign.value,
  ksef: record.fields.ksefNumber.value,
  corrects: record.fields.correctedNumber.value,
});
const expectedValues = ({
  number,
  issueDate,
  saleDate,
  buyerTaxId,
  currency,
  netGr,
  netForeign,
  ksef,
  corrects,
}: ExpectedDocument): Record<string, unknown> => ({
  number,
  issueDate,
  saleDate,
  buyerTaxId,
  currency,
  netGr,
  netForeign,
  ksef,
  corrects,
});
const pdfOfXml = new Map(ksefJson.map((item) => [item.xml, item.pdf]));
const WITHOUT_KSEF_NAME = [
  "faktura_01.xml",
  "faktura_02.xml",
  "faktura_03.xml",
];

/** Faktura FA(3) w pamięci; `fa` to treść elementu `Fa`. */
function xmlInvoice(fa: string, fileName: string): KsefInvoiceDocument {
  const text = `<?xml version="1.0" encoding="UTF-8"?>
<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/">
  <Naglowek><KodFormularza kodSystemowy="FA (3)" wersjaSchemy="1-0E">FA</KodFormularza></Naglowek>
  <Podmiot1><DaneIdentyfikacyjne><NIP>1112223335</NIP></DaneIdentyfikacyjne></Podmiot1>
  <Podmiot2><DaneIdentyfikacyjne><NIP>9093334440</NIP></DaneIdentyfikacyjne></Podmiot2>
  <Fa><KodWaluty>PLN</KodWaluty><P_1>2026-05-05</P_1><P_2>FS/1/05/2026</P_2><P_13_1>100.00</P_13_1>${fa}</Fa>
</Faktura>`;
  return readXml(new TextEncoder().encode(text), fileName);
}

/** PDF tej samej faktury: pola jak w XML, zmienione według `changes`. */
function pdfLike(
  xml: InvoiceDocument,
  name: string,
  changes: Partial<Record<keyof InvoiceFields, unknown>> = {},
): InvoiceDocument {
  const fields = Object.fromEntries(
    Object.entries(xml.fields).map(
      ([key, field]: [string, DocumentField<unknown>]) => [
        key,
        key in changes
          ? {
              ...field,
              value: changes[key as keyof InvoiceFields],
              xmlPath: null,
            }
          : { ...field, xmlPath: null },
      ],
    ),
  ) as unknown as InvoiceFields;
  return {
    file: { name, sha256: name.padEnd(64, "0"), kind: "pdf" },
    readable: true,
    fields,
    extractor: { name: "rules", version: "1.1.0" },
  };
}

const KSEF = "1112223335-20260505-000000000000-00";

describe("linking XML and PDF files (SPEC-003)", () => {
  it("AC-53: the seller tax ID is read from XML (Podmiot1) and from the PDF column „Sprzedawca”", () => {
    for (const document of [...xmls, ...pdfs.filter((pdf) => pdf.readable)]) {
      expect(document.fields.sellerTaxId.value, document.file.name).toBe(
        "1112223335",
      );
    }
    expect(xmls[0]!.fields.sellerTaxId.xmlPath).toBe(
      "/Faktura/Podmiot1/DaneIdentyfikacyjne/NIP",
    );
    expect(pdfs[0]!.fields.sellerTaxId).toMatchObject({
      page: 1,
      rule: "kolumna „Sprzedawca”, etykieta „NIP”",
    });
  });

  it("AC-53: XML and PDF with the same KSeF number are one document with two files; values come from XML", () => {
    const xml = xmlInvoice("<RodzajFaktury>ZAL</RodzajFaktury>", `${KSEF}.xml`);
    const pdf = pdfLike(xml, "dok_a.pdf", {
      number: "FS/9/05/2026",
      netAmountPln: 10001,
    });
    const { records, duplicates } = linkDocuments([xml], [pdf]);
    expect(duplicates).toEqual([]);
    expect(records).toHaveLength(1);
    const [record] = records;
    expect(record!.linkedBy).toBe("ksef-number");
    expect(record!.files.map((file) => file.name)).toEqual([
      `${KSEF}.xml`,
      "dok_a.pdf",
    ]);
    expect(record!.file.kind).toBe("ksef-xml");
    expect(record!.fields.netAmountPln.value).toBe(10000);
    expect(
      record!.differences.map((difference) => [
        difference.field,
        difference.xml.value,
        difference.pdf.value,
      ]),
    ).toEqual([
      ["number", "FS/1/05/2026", "FS/9/05/2026"],
      ["netAmountPln", 10000, 10001],
    ]);
    expect(record!.notes.map((note) => note.code)).toEqual([
      "ksef-checksum",
      "advance-invoice",
      "not-confirmed-in-ksef",
    ]);
  });

  it("AC-53: without a KSeF number the same invoice number and seller tax ID link the files; other pairs stay apart", () => {
    const xml = xmlInvoice("", "faktura_x.xml");
    const samePdf = pdfLike(xml, "dok_b.pdf", {
      number: "FS/01/05/2026",
      ksefNumber: KSEF,
    });
    const otherSeller = pdfLike(xml, "dok_c.pdf", {
      number: "FS/2/05/2026",
      sellerTaxId: "9999999999",
    });
    const { records } = linkDocuments([xml], [otherSeller, samePdf]);
    expect(
      records.map((record) => [
        record.files.map((file) => file.name),
        record.linkedBy,
      ]),
    ).toEqual([
      [["faktura_x.xml", "dok_b.pdf"], "number-and-seller"],
      [["dok_c.pdf"], null],
    ]);
    expect(
      records[0]!.differences.map((difference) => difference.field),
    ).toEqual(["number", "ksefNumber"]);
    expect(records[0]!.fields.ksefNumber.value).toBeNull();
    expect(records[1]!.notes).toEqual([]);

    const withKsef = xmlInvoice("", `${KSEF}.xml`);
    const otherKsef = pdfLike(withKsef, "dok_d.pdf", {
      ksefNumber: "1112223335-20260505-111111111111-11",
    });
    expect(
      linkDocuments([withKsef], [otherKsef]).records.map(
        (record) => record.linkedBy,
      ),
    ).toEqual([null, null]);
  });

  it("AC-53: duplicates are listed and not linked, so one invoice cannot confirm two entries", () => {
    const xml = xmlInvoice("", `${KSEF}.xml`);
    const copy = { ...xml, file: { ...xml.file, name: `kopia_${KSEF}.xml` } };
    const pdf = pdfLike(xml, "dok_e.pdf");
    const { records, duplicates } = linkDocuments(
      [xml, copy],
      [pdf, pdfLike(xml, "dok_f.pdf", { ksefNumber: null })],
    );
    expect(records.every((record) => record.linkedBy === null)).toBe(true);
    expect(records).toHaveLength(4);
    expect(
      duplicates.map(({ rule, kind, files }) => [rule, kind, files]),
    ).toEqual([
      ["sha256", "ksef-xml", [`${KSEF}.xml`, `kopia_${KSEF}.xml`]],
      ["ksef-number", "ksef-xml", [`${KSEF}.xml`, `kopia_${KSEF}.xml`]],
      ["number-and-seller", "ksef-xml", [`${KSEF}.xml`, `kopia_${KSEF}.xml`]],
      ["number-and-seller", "pdf", ["dok_e.pdf", "dok_f.pdf"]],
    ]);
  });

  it("AC-54: 93 XML instead of their PDF give the values of documents.json (no KSeF number in faktura_01–03)", () => {
    const replaced = new Set(ksefJson.map((item) => item.pdf));
    const { records, duplicates } = linkDocuments(
      xmls,
      pdfs.filter((pdf) => !replaced.has(pdf.file.name)),
    );
    expect(duplicates).toEqual([]);
    expect(records).toHaveLength(124);
    expect(records.filter((record) => record.linkedBy !== null)).toHaveLength(
      0,
    );
    const byPdf = new Map(documentsJson.map((item) => [item.pdf, item]));
    for (const record of records.filter((item) => item.readable)) {
      const expected = byPdf.get(
        pdfOfXml.get(record.file.name) ?? record.file.name,
      )!;
      const ksef = WITHOUT_KSEF_NAME.includes(record.file.name)
        ? null
        : expected.ksef;
      expect(valuesOf(record), record.file.name).toEqual({
        ...expectedValues(expected),
        ksef,
      });
    }
  });

  it("AC-54: all PDF together with XML give 124 documents; 93 linked, only the KSeF number of faktura_01–03 differs", () => {
    const { records, duplicates } = linkDocuments(xmls, pdfs);
    expect(duplicates).toEqual([]);
    expect(records).toHaveLength(124);
    const linked = records.filter((record) => record.linkedBy !== null);
    expect(linked).toHaveLength(93);
    for (const record of linked) {
      expect(record.files.map((file) => file.name)).toEqual([
        record.file.name,
        pdfOfXml.get(record.file.name),
      ]);
      const without = WITHOUT_KSEF_NAME.includes(record.file.name);
      expect(record.linkedBy, record.file.name).toBe(
        without ? "number-and-seller" : "ksef-number",
      );
      expect(
        record.differences.map((difference) => difference.field),
        record.file.name,
      ).toEqual(without ? ["ksefNumber"] : []);
    }
  });

  it.todo(
    "AC-54: comparison gives 112 matches, 11 differences and 3 without a document in both layouts (comparison task, #11)",
  );

  it("AC-53: the link-documents tool records a run and matches its schema", async () => {
    const registry = createEngineRegistry();
    const xml = xmlInvoice("", `${KSEF}.xml`);
    const inputs = [
      { kind: "data" as const, name: "xml", value: [xml] },
      {
        kind: "data" as const,
        name: "pdf",
        value: [pdfLike(xml, "dok_g.pdf")],
      },
    ];
    const result = await RunLog.empty().run(registry, "link-documents", {
      parameters: {},
      inputs,
      by: "Biegły A",
      at: "2027-01-02T10:00:00",
    });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(result.value.record).toMatchObject({
      seq: 1,
      tool: "link-documents",
      outcome: "success",
    });
    expect(
      validate(registry.get("link-documents")!.result, result.value.value),
    ).toBeNull();
  });
});
