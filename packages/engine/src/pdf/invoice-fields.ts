/**
 * Pola faktury z tekstu PDF odczytywane regułami (SPEC-001, AC-20, AC-21; ADR-0003).
 * Reguły są ogólne: etykieta ze słownika `LABELS`, po niej wartość w tym samym wierszu. Nie rozpoznajemy szablonów.
 * Wartości niepewnej nie zgadujemy: pole nieznalezione, nieczytelne albo z różnymi wartościami jest puste z powodem.
 * Położenie wartości to część wiersza; wewnątrz fragmentu tekstu szacowana proporcjonalnie do liczby znaków.
 */
import { parseDate, type IsoDate } from '../core/date';
import { parseAmount, type Gr } from '../core/money';
import { err, ok, type Result } from '../core/result';
import type { Document, DocumentField, FieldPosition } from '../core/types';
import type { PdfText, TextLine } from './pdf-text';

/** Wersja reguł; zmiana słownika etykiet albo reguł wymaga jej podbicia (ADR-0002). */
export const INVOICE_FIELDS_VERSION = '1.1.0';

export const INVOICE_FIELDS = [
  'number',
  'issueDate',
  'saleDate',
  'buyerTaxId',
  'sellerTaxId',
  'currency',
  'netAmountPln',
  'netAmountForeign',
  'ksefNumber',
  'correctedNumber',
] as const;
export type InvoiceFieldName = (typeof INVOICE_FIELDS)[number];

export type InvoiceFields = {
  readonly number: DocumentField<string>;
  readonly issueDate: DocumentField<IsoDate>;
  readonly saleDate: DocumentField<IsoDate>;
  /** Numer podatkowy nabywcy bez prefiksu kraju (`DE999000111` → `999000111`, jak w JPK i KSeF); zapis z prefiksem w `rawText`. */
  readonly buyerTaxId: DocumentField<string>;
  /** Numer podatkowy sprzedawcy; łączy XML i PDF bez numeru KSeF (AC-53). */
  readonly sellerTaxId: DocumentField<string>;
  readonly currency: DocumentField<string>;
  /** Kwota netto w PLN: razem netto faktury w PLN albo wartość w PLN podana na fakturze w walucie obcej. Bez przeliczania. */
  readonly netAmountPln: DocumentField<Gr>;
  /** Kwota netto w walucie obcej, w setnych częściach waluty; dla faktury w PLN pusta. */
  readonly netAmountForeign: DocumentField<Gr>;
  readonly ksefNumber: DocumentField<string>;
  /** Numer faktury korygowanej (tylko korekta). */
  readonly correctedNumber: DocumentField<string>;
};

export interface InvoiceDocument extends Document {
  readonly fields: InvoiceFields;
  readonly extractor: { readonly name: string; readonly version: string };
}

/** Odczyt pól faktury. Dziś reguły; inny odczyt (np. AI) musi dać wartości, które dosłownie są w tekście (ADR-0003). */
export interface FieldExtractor {
  readonly name: string;
  readonly version: string;
  extract(text: PdfText): Promise<InvoiceDocument>;
}

type Kind = 'number' | 'date' | 'ksef' | 'amount' | 'taxId' | 'currency';
type LabelKind = 'number' | 'issueDate' | 'saleDate' | 'ksefNumber' | 'correctedNumber' | 'netTotal' | 'netPln' | 'currency' | 'taxId' | 'buyer' | 'seller';

/** Jedyny słownik etykiet. Dopasowanie bez wielkości liter; dłuższa etykieta ma pierwszeństwo („Numer KSeF” przed „Numer”). */
const LABELS: Readonly<Record<LabelKind, readonly string[]>> = {
  number: ['Faktura', 'Faktura VAT', 'Faktura korygująca', 'Faktura VAT korygująca', 'Numer', 'Numer faktury', 'Nr faktury'],
  issueDate: ['Data wystawienia', 'Wystawiono dnia', 'Data faktury'],
  saleDate: ['Data sprzedaży', 'Data zakończenia dostawy/usługi', 'Data dokonania dostawy lub wykonania usługi', 'Data dostawy'],
  ksefNumber: ['Numer KSeF', 'Nr KSeF'],
  correctedNumber: ['Dotyczy faktury nr', 'Korekta faktury nr', 'Numer faktury korygowanej', 'Faktura korygowana'],
  netTotal: ['Wartość netto ogółem', 'Razem netto', 'Suma netto', 'Wartość netto razem', 'Razem wartość netto'],
  netPln: ['Wartość netto w PLN', 'Netto w PLN'],
  currency: ['Waluta'],
  taxId: ['NIP', 'NIP UE', 'VAT UE', 'Nr VAT UE'],
  buyer: ['Nabywca'],
  seller: ['Sprzedawca', 'Sprzedający'],
};

const KIND_OF: Partial<Record<LabelKind, Kind>> = {
  number: 'number',
  correctedNumber: 'number',
  issueDate: 'date',
  saleDate: 'date',
  ksefNumber: 'ksef',
  netTotal: 'amount',
  netPln: 'amount',
  currency: 'currency',
  taxId: 'taxId',
};

/** Początek wartości po etykiecie; dopasowanie sprawdza jeszcze `PARSERS`. */
const VALUE: Readonly<Record<Kind, RegExp>> = {
  number: /^[^\s]*\d[^\s]*?(?=[,;]?(?:\s|$))/u,
  date: /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}(?!\d)/,
  ksef: /^\d{10}-\d{8}-[0-9A-F]{12}-[0-9A-F]{2}(?![0-9A-Za-z])/,
  amount: /^\(?[-−]?(?:\d{1,3}(?:\s\d{3})+|\d+)(?:[.,]\d+)*\)?(?!\d)/,
  taxId: /^(?:[A-Z]{2} ?)?\d[\d -]*\d/,
  currency: /^(?:[A-Z]{3}|zł|zl)(?![\p{L}])/u,
};

const PARSERS: Readonly<Record<Kind, (raw: string) => Result<unknown, string>>> = {
  number: (raw) => (/\d/.test(raw) && !/\s/.test(raw.trim()) ? ok(raw.trim()) : err('numer bez cyfr albo ze spacją')),
  date: (raw) => {
    const date = parseDate(raw);
    return date.ok ? date : err('to nie jest poprawna data');
  },
  ksef: (raw) => (VALUE.ksef.exec(raw.trim())?.[0] === raw.trim() ? ok(raw.trim()) : err('to nie jest numer KSeF')),
  amount: (raw) => {
    const amount = parseAmount(raw);
    return amount.ok ? amount : err(`kwota nieczytelna (${amount.error})`);
  },
  taxId: (raw) => {
    const match = /^(?:[A-Za-z]{2} ?)?(\d[\d -]*\d)$/.exec(raw.trim());
    return match ? ok(match[1]!.replace(/\D/g, '')) : err('to nie jest numer podatkowy');
  },
  currency: (raw) => {
    const code = raw.trim().toUpperCase();
    return code === 'ZŁ' || code === 'ZL' ? ok('PLN') : /^[A-Z]{3}$/.test(code) ? ok(code) : err('to nie jest kod waluty');
  },
};

const FIELD_KIND: Readonly<Record<InvoiceFieldName, Kind>> = {
  number: 'number',
  issueDate: 'date',
  saleDate: 'date',
  buyerTaxId: 'taxId',
  sellerTaxId: 'taxId',
  currency: 'currency',
  netAmountPln: 'amount',
  netAmountForeign: 'amount',
  ksefNumber: 'ksef',
  correctedNumber: 'number',
};

interface Occurrence {
  readonly kind: LabelKind;
  readonly label: string;
  readonly start: number;
  readonly end: number;
}

interface Located {
  readonly page: number;
  readonly line: TextLine;
  readonly lineIndex: number;
  readonly occurrence: Occurrence;
  /** Tekst od etykiety do następnej etykiety w wierszu. */
  readonly region: string;
  readonly regionStart: number;
}

interface Candidate {
  readonly value: unknown;
  readonly raw: string;
  readonly page: number;
  readonly position: FieldPosition;
  readonly rule: string;
}

/** Wynik reguły: wartości znalezione i etykiety z wartością, której nie da się odczytać. */
interface Found {
  readonly candidates: readonly Candidate[];
  readonly unreadable: readonly string[];
}

const ALL_LABELS = (Object.entries(LABELS) as [LabelKind, readonly string[]][])
  .flatMap(([kind, labels]) => labels.map((label) => ({ kind, label, lower: label.toLocaleLowerCase('pl-PL') })))
  .sort((p, q) => q.label.length - p.label.length);
const VALUE_PREFIX = /^\s*:?\s*(?:(?:nr|numer)\.?\s*:?\s*)?/iu;
const LETTER = /\p{L}/u;

export function extractInvoiceFields(text: PdfText): InvoiceDocument {
  const base = { file: text.source, readable: text.readable, extractor: { name: 'rules', version: INVOICE_FIELDS_VERSION } };
  if (!text.readable) {
    const reason = text.detail ?? 'Plik nie ma tekstu.';
    const fields = Object.fromEntries(INVOICE_FIELDS.map((name) => [name, missing('brak', reason)])) as InvoiceFields;
    return { ...base, fields };
  }
  const located = text.pages.flatMap((page) =>
    page.lines.flatMap((line, lineIndex) => locate(line).map((item) => ({ page: page.page, line, lineIndex, ...item }))),
  );
  const of = (kind: LabelKind): Found => valuesOf(located.filter((item) => item.occurrence.kind === kind), KIND_OF[kind]!);
  const net = of('netTotal');
  const currencies = currencyOf(located);
  const currency = resolve<string>(currencies, 'currency');
  const isCorrection = text.pages.some((page) => page.lines.some((line) => /korygując|korekt/iu.test(line.text)));

  let netAmountPln: DocumentField<Gr>;
  let netAmountForeign: DocumentField<Gr>;
  if (currency.value === null) {
    const reason = 'Nie ustalono waluty faktury, więc nie wiadomo, czy kwota netto jest w PLN.';
    netAmountPln = missing('kwota netto', reason);
    netAmountForeign = missing('kwota netto', reason);
  } else if (currency.value === 'PLN') {
    const pln = of('netPln');
    netAmountPln = resolve({ candidates: [...net.candidates, ...pln.candidates], unreadable: [...net.unreadable, ...pln.unreadable] }, 'netTotal');
    netAmountForeign = missing('kwota netto', 'Faktura w PLN: nie ma kwoty w walucie obcej.');
  } else {
    netAmountForeign = resolve(net, 'netTotal');
    netAmountPln = resolve(of('netPln'), 'netPln', 'Faktura w walucie obcej nie podaje kwoty netto w PLN; kwoty nie przeliczamy.');
  }

  const fields: InvoiceFields = {
    number: resolve(of('number'), 'number'),
    issueDate: resolve(of('issueDate'), 'issueDate'),
    saleDate: resolve(of('saleDate'), 'saleDate'),
    buyerTaxId: partyTaxId(located, 'buyer'),
    sellerTaxId: partyTaxId(located, 'seller'),
    currency,
    netAmountPln,
    netAmountForeign,
    ksefNumber: resolve(of('ksefNumber'), 'ksefNumber'),
    correctedNumber: resolve(
      of('correctedNumber'),
      'correctedNumber',
      isCorrection ? undefined : 'Nie znaleziono; dokument nie jest oznaczony jako korekta.',
    ),
  };
  return { ...base, fields };
}

export const ruleFieldExtractor: FieldExtractor = {
  name: 'rules',
  version: INVOICE_FIELDS_VERSION,
  extract: (text) => Promise.resolve(extractInvoiceFields(text)),
};

/**
 * Wpis ręczny biegłego (AC-21): ta sama walidacja co w regule, pole oznaczone jako ręczne.
 * Dokument wejściowy się nie zmienia. Strona i położenie są opcjonalne (np. skan).
 */
export function enterFieldManually<K extends InvoiceFieldName>(
  document: InvoiceDocument,
  name: K,
  rawText: string,
  at: { readonly page: number; readonly position: FieldPosition | null } | null = null,
): Result<InvoiceDocument, string> {
  const parsed = PARSERS[FIELD_KIND[name]](rawText);
  if (!parsed.ok) return err(`Wartość „${rawText}”: ${parsed.error}.`);
  const field: DocumentField<unknown> = {
    value: parsed.value,
    rawText,
    page: at?.page ?? null,
    position: at?.position ?? null,
    xmlPath: null,
    rule: 'wpis ręczny',
    computed: false,
    missingReason: null,
    manual: true,
  };
  return ok({ ...document, fields: { ...document.fields, [name]: field } });
}

/** Etykiety w wierszu: najpierw dłuższe, bez nakładania się, na granicy słowa. */
function locate(line: TextLine): Omit<Located, 'page' | 'line' | 'lineIndex'>[] {
  const lower = line.text.toLocaleLowerCase('pl-PL');
  const found: Occurrence[] = [];
  for (const { kind, label, lower: needle } of ALL_LABELS) {
    for (let start = lower.indexOf(needle); start >= 0; start = lower.indexOf(needle, start + 1)) {
      const end = start + needle.length;
      const bounded = !LETTER.test(lower[start - 1] ?? ' ') && !LETTER.test(lower[end] ?? ' ');
      if (bounded && !found.some((other) => start < other.end && other.start < end)) found.push({ kind, label, start, end });
    }
  }
  found.sort((p, q) => p.start - q.start);
  return found.map((occurrence, index) => {
    const regionEnd = found[index + 1]?.start ?? line.text.length;
    const prefix = VALUE_PREFIX.exec(line.text.slice(occurrence.end, regionEnd))![0];
    const regionStart = occurrence.end + prefix.length;
    return { occurrence, region: line.text.slice(regionStart, regionEnd), regionStart };
  });
}

function valuesOf(items: readonly Located[], kind: Kind, rule = (item: Located): string => `etykieta „${item.occurrence.label}”`): Found {
  const candidates: Candidate[] = [];
  const unreadable: string[] = [];
  for (const item of items) {
    const raw = VALUE[kind].exec(item.region)?.[0];
    const parsed = raw === undefined ? null : PARSERS[kind](raw);
    if (raw === undefined || parsed === null || !parsed.ok) {
      const shown = (raw ?? item.region).trim().slice(0, 40);
      unreadable.push(`Etykieta „${item.occurrence.label}” jest na stronie ${item.page}, ale wartości „${shown}” nie da się odczytać.`);
      continue;
    }
    const start = item.regionStart;
    candidates.push({ value: parsed.value, raw, page: item.page, position: spanBox(item.line, start, start + raw.length), rule: rule(item) });
  }
  return { candidates, unreadable };
}

/** Waluta: etykieta „Waluta” albo kod tuż po kwocie razem netto. */
function currencyOf(located: readonly Located[]): Found {
  const labelled = valuesOf(located.filter((item) => item.occurrence.kind === 'currency'), 'currency');
  const candidates = [...labelled.candidates];
  for (const item of located.filter((entry) => entry.occurrence.kind === 'netTotal')) {
    const amount = VALUE.amount.exec(item.region)?.[0];
    if (amount === undefined) continue;
    const gap = /^\s*/.exec(item.region.slice(amount.length))![0].length;
    const offset = amount.length + gap;
    const code = VALUE.currency.exec(item.region.slice(offset))?.[0];
    if (code === undefined) continue;
    const start = item.regionStart + offset;
    const value = PARSERS.currency(code);
    if (!value.ok) continue;
    const rule = `waluta przy etykiecie „${item.occurrence.label}”`;
    candidates.push({ value: value.value, raw: code, page: item.page, position: spanBox(item.line, start, start + code.length), rule });
  }
  return { candidates, unreadable: labelled.unreadable };
}

/**
 * Nabywca albo sprzedawca: numer podatkowy w kolumnie nagłówka („Nabywca”, „Sprzedawca”), pierwszy pod nim. Kolumna
 * sięga do następnego nagłówka po prawej w tym samym wierszu. Bez nagłówka nie wiadomo, czyj to numer: pole zostaje puste.
 */
function partyTaxId(located: readonly Located[], party: 'buyer' | 'seller'): DocumentField<string> {
  const [header0, whose] = party === 'buyer' ? ['Nabywca', 'nabywcy'] : ['Sprzedawca', 'sprzedawcy'];
  const headers = located.filter((item) => item.occurrence.kind === party);
  if (headers.length === 0) return missing(`NIP ${whose}`, `Nie znaleziono nagłówka „${header0}”, więc nie wiadomo, który numer podatkowy należy do ${whose}.`);
  const x = (item: Located): number => spanBox(item.line, item.occurrence.start, item.occurrence.end).x;
  const chosen: Located[] = [];
  for (const header of headers) {
    const left = x(header) - 20;
    const right = Math.min(
      ...located.filter((item) => item.line === header.line && item !== header && x(item) > x(header) && isHeader(item)).map(x),
    );
    const inColumn = located.filter(
      (item) => item.page === header.page && item.lineIndex > header.lineIndex && x(item) >= left && x(item) < right,
    );
    const first = inColumn.find((item) => item.occurrence.kind === 'taxId' || isHeader(item));
    if (first?.occurrence.kind === 'taxId') chosen.push(first);
  }
  const found = valuesOf(chosen, 'taxId', (item) => `kolumna „${header0}”, etykieta „${item.occurrence.label}”`);
  return resolve(found, 'taxId', `Pod nagłówkiem „${header0}” nie znaleziono numeru podatkowego.`) as DocumentField<string>;
}

function isHeader(item: Located): boolean {
  return item.occurrence.kind === 'buyer' || item.occurrence.kind === 'seller';
}

/** Jedna wartość (także powtórzona) daje pole; różne wartości — pole puste z listą; brak — pole puste z powodem. */
function resolve<T>(found: Found, kind: LabelKind, notFound?: string): DocumentField<T> {
  const distinct = new Map<string, Candidate>();
  for (const candidate of found.candidates) {
    const key = JSON.stringify(candidate.value);
    if (!distinct.has(key)) distinct.set(key, candidate);
  }
  const label = LABELS[kind][0]!;
  if (distinct.size > 1) {
    const listed = [...distinct.values()].map((candidate) => `„${candidate.raw}” (str. ${candidate.page})`).join(', ');
    return missing(label, `Niejednoznaczne: ${listed}. Wpisz wartość ręcznie.`);
  }
  const [only] = distinct.values();
  if (only === undefined) {
    const searched = LABELS[kind].map((text) => `„${text}”`).join(', ');
    return missing(label, found.unreadable[0] ?? notFound ?? `Nie znaleziono na dokumencie (szukane etykiety: ${searched}).`);
  }
  return { value: only.value as T, rawText: only.raw, page: only.page, position: only.position, xmlPath: null, rule: only.rule, computed: false, missingReason: null, manual: false };
}

function missing<T>(label: string, reason: string): DocumentField<T> {
  return { value: null, rawText: null, page: null, position: null, xmlPath: null, rule: `etykieta „${label}”`, computed: false, missingReason: reason, manual: false };
}

/** Prostokąt znaków `[start, end)` wiersza: suma części fragmentów, proporcjonalnie do liczby znaków. */
function spanBox(line: TextLine, start: number, end: number): FieldPosition {
  let cursor = 0;
  let box: { x0: number; y0: number; x1: number; y1: number } | null = null;
  for (const fragment of line.fragments) {
    const from = line.text.indexOf(fragment.text, cursor);
    if (from < 0) continue;
    const to = from + fragment.text.length;
    cursor = to;
    if (to <= start || from >= end) continue;
    const { x, y, width, height } = fragment.position;
    const x0 = x + (width * (Math.max(start, from) - from)) / fragment.text.length;
    const x1 = x + (width * (Math.min(end, to) - from)) / fragment.text.length;
    box = box === null ? { x0, y0: y, x1, y1: y + height } : { x0: Math.min(box.x0, x0), y0: Math.min(box.y0, y), x1: Math.max(box.x1, x1), y1: Math.max(box.y1, y + height) };
  }
  if (box === null) return line.position;
  return { x: round(box.x0), y: round(box.y0), width: round(box.x1 - box.x0), height: round(box.y1 - box.y0) };
}

function round(value: number): number {
  return Math.round(value * 100) / 100 + 0;
}
