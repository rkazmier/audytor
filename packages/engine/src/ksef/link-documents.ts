/**
 * Łączenie pliku XML z KSeF i PDF tej samej faktury (SPEC-003, AC-53, AC-54).
 * Najpierw ten sam numer KSeF; bez niego ten sam numer faktury i NIP sprzedawcy. Wartości pochodzą z XML,
 * a każda różnica między plikami jest pokazana. Niejednoznacznego połączenia nie zgadujemy: pliki zostają osobno,
 * a duplikaty są wypisane (jedna faktura nie może potwierdzić dwóch zapisów).
 */
import { documentNumberKey, taxIdKey } from "../core/identifiers";
import type { DocumentField, SourceFile } from "../core/types";
import {
  INVOICE_FIELDS,
  type InvoiceDocument,
  type InvoiceFieldName,
} from "../pdf/invoice-fields";
import type { KsefInvoiceDocument, KsefNote } from "./ksef-xml";

/** Wersja reguł łączenia; zmiana reguł wymaga jej podbicia (ADR-0002). */
export const LINK_DOCUMENTS_VERSION = "1.0.0";

export type LinkRule = "ksef-number" | "number-and-seller";

export interface FieldDifference {
  readonly field: InvoiceFieldName;
  readonly xml: DocumentField<unknown>;
  readonly pdf: DocumentField<unknown>;
}

/** Faktura do porównania z księgą: jeden dokument z jednym albo dwoma plikami. */
export interface InvoiceRecord extends InvoiceDocument {
  /** Pliki faktury, XML przed PDF. `file` to plik, z którego pochodzą wartości pól. */
  readonly files: readonly SourceFile[];
  readonly linkedBy: LinkRule | null;
  /** Różnice wartości XML i PDF, także gdy pole jest puste tylko w jednym pliku. */
  readonly differences: readonly FieldDifference[];
  /** Noty z XML (np. `advance-invoice`, „Pliku nie potwierdzono w KSeF”) zostają przy dokumencie po połączeniu. */
  readonly notes: readonly KsefNote[];
}

export type DuplicateRule = "sha256" | "ksef-number" | "number-and-seller";

/** Kilka plików tego samego rodzaju (XML albo PDF) z tym samym kluczem. Takich plików nie łączymy. */
export interface DuplicateGroup {
  readonly rule: DuplicateRule;
  readonly kind: "ksef-xml" | "pdf";
  readonly value: string;
  readonly files: readonly string[];
}

export interface LinkedDocuments {
  /** Najpierw faktury z XML (w kolejności wejścia), potem PDF bez pary. */
  readonly records: readonly InvoiceRecord[];
  readonly duplicates: readonly DuplicateGroup[];
}

type Key = (document: InvoiceDocument) => string | null;

const ksefKey: Key = (document) =>
  (document.fields.ksefNumber.value as string | null) ?? null;
const sha256Key: Key = (document) => document.file.sha256;
const numberAndSellerKey: Key = (document) => {
  const number = document.fields.number.value;
  const seller = document.fields.sellerTaxId.value;
  const numberKey = number === null ? null : documentNumberKey(number);
  const sellerKey = seller === null ? null : taxIdKey(seller);
  return numberKey === null || sellerKey === null
    ? null
    : `${numberKey}|${sellerKey}`;
};

const KEYS: readonly (readonly [DuplicateRule, Key])[] = [
  ["sha256", sha256Key],
  ["ksef-number", ksefKey],
  ["number-and-seller", numberAndSellerKey],
];

export function linkDocuments(
  xmls: readonly KsefInvoiceDocument[],
  pdfs: readonly InvoiceDocument[],
): LinkedDocuments {
  const readablePdfs = pdfs.filter((pdf) => pdf.readable);
  const duplicates = [
    ...findDuplicates("ksef-xml", xmls),
    ...findDuplicates("pdf", readablePdfs),
  ];
  const ambiguous = new Set(duplicates.flatMap((group) => group.files));
  const candidates = readablePdfs.filter(
    (pdf) => !ambiguous.has(pdf.file.name),
  );
  const used = new Set<InvoiceDocument>();

  const records: InvoiceRecord[] = xmls.map((xml) => {
    const match = ambiguous.has(xml.file.name)
      ? null
      : findPdf(xml, candidates, used);
    if (match === null)
      return { ...xml, files: [xml.file], linkedBy: null, differences: [] };
    used.add(match.pdf);
    return {
      ...xml,
      files: [xml.file, match.pdf.file],
      linkedBy: match.rule,
      differences: differencesOf(xml, match.pdf),
    };
  });
  for (const pdf of pdfs) {
    if (!used.has(pdf))
      records.push({
        ...pdf,
        files: [pdf.file],
        linkedBy: null,
        differences: [],
        notes: [],
      });
  }
  return { records, duplicates };
}

function findPdf(
  xml: InvoiceDocument,
  pdfs: readonly InvoiceDocument[],
  used: ReadonlySet<InvoiceDocument>,
): { pdf: InvoiceDocument; rule: LinkRule } | null {
  const free = pdfs.filter((pdf) => !used.has(pdf));
  const ksef = ksefKey(xml);
  if (ksef !== null) {
    const same = free.filter((pdf) => ksefKey(pdf) === ksef);
    if (same.length === 1) return { pdf: same[0]!, rule: "ksef-number" };
  }
  const key = numberAndSellerKey(xml);
  if (key === null) return null;
  // Dwa różne numery KSeF to dwie różne faktury, nawet przy tym samym numerze faktury.
  const same = free.filter(
    (pdf) =>
      numberAndSellerKey(pdf) === key &&
      (ksef === null || ksefKey(pdf) === null),
  );
  return same.length === 1
    ? { pdf: same[0]!, rule: "number-and-seller" }
    : null;
}

function findDuplicates(
  kind: DuplicateGroup["kind"],
  documents: readonly InvoiceDocument[],
): DuplicateGroup[] {
  const groups: DuplicateGroup[] = [];
  for (const [rule, key] of KEYS) {
    const byKey = new Map<string, string[]>();
    for (const document of documents) {
      const value = key(document);
      if (value !== null)
        byKey.set(value, [...(byKey.get(value) ?? []), document.file.name]);
    }
    for (const [value, files] of byKey)
      if (files.length > 1) groups.push({ rule, kind, value, files });
  }
  return groups;
}

function differencesOf(
  xml: InvoiceDocument,
  pdf: InvoiceDocument,
): FieldDifference[] {
  return INVOICE_FIELDS.filter(
    (name) =>
      JSON.stringify(xml.fields[name].value) !==
      JSON.stringify(pdf.fields[name].value),
  ).map((name) => ({
    field: name,
    xml: xml.fields[name],
    pdf: pdf.fields[name],
  }));
}
