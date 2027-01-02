/**
 * Faktury XML FA(3) z pliku (SPEC-003, AC-45–AC-52, AC-55; ADR-0006). Aplikacja nie łączy się z KSeF.
 * Wynik ma typ `InvoiceDocument` jak PDF; źródłem pola jest ścieżka elementu XML zamiast strony i położenia.
 * Wartości niepewnej nie zgadujemy: pole zostaje puste z powodem.
 */
import { SaxesParser } from 'saxes';
import { parseDate, type IsoDate } from '../core/date';
import { sha256Hex } from '../core/hash';
import { toGr, type Gr } from '../core/money';
import { err, ok, type Result } from '../core/result';
import type { DocumentField } from '../core/types';
import type { InvoiceDocument, InvoiceFields } from '../pdf/invoice-fields';

/** Wersja odczytu; zmiana reguł wymaga jej podbicia (ADR-0002). */
export const KSEF_XML_VERSION = '1.1.0';
export const FA3_NAMESPACE = 'http://crd.gov.pl/wzor/2025/06/25/13775/';
export const FA3_SYSTEM_CODE = 'FA (3)';
export const NOT_CONFIRMED_IN_KSEF = 'Pliku nie potwierdzono w KSeF';
/** Źródło wartości odczytanej z nazwy pliku (AC-50, AC-70). */
export const FILE_NAME_SOURCE = 'nazwa pliku od jednostki';

/**
 * Każdy rodzaj błędu ma osobny komunikat w interfejsie (AC-52).
 * - `not-invoice`: plik nie jest XML albo korzeń nie jest `Faktura`,
 * - `unsupported-version`: faktura, ale inna przestrzeń nazw lub kod systemowy niż FA (3),
 * - `malformed-xml`: uszkodzony XML, niepoprawne UTF-8 albo nieznana encja,
 * - `forbidden-dtd`: plik ma deklarację DTD (encje); odrzucamy go bez odczytu.
 */
export type KsefXmlError =
  | { readonly code: 'not-invoice'; readonly detail: string }
  | { readonly code: 'unsupported-version'; readonly found: string }
  | { readonly code: 'malformed-xml'; readonly line: number; readonly column: number; readonly detail: string }
  | { readonly code: 'forbidden-dtd' };

export interface KsefNote {
  readonly code: 'ksef-checksum' | 'not-confirmed-in-ksef' | 'advance-invoice';
  readonly severity: 'warning' | 'info';
  readonly message: string;
}

export interface KsefInvoiceDocument extends InvoiceDocument {
  /** Ostrzeżenia i informacje przy dokumencie; zawsze także „Pliku nie potwierdzono w KSeF” (AC-55). */
  readonly notes: readonly KsefNote[];
}

interface XmlElement {
  readonly name: string;
  readonly parent: XmlElement | null;
  readonly children: XmlElement[];
  text: string;
}

const KSEF_FILE_NAME = /^(\d{10}-\d{8}-[0-9A-F]{12})-([0-9A-F]{2})\.xml$/i;
const XML_DATE = /^\d{4}-\d{2}-\d{2}$/;
const XML_AMOUNT = /^(-?)(\d+)(?:\.(\d+))?$/;
const NET_FIELD = /^P_13_\d+(?:_\d+)?$/;
const CORRECTION_KINDS = new Set(['KOR', 'KOR_ZAL', 'KOR_ROZ']);
/**
 * Noty przy fakturach zaliczkowych i rozliczeniowych (decyzja biegłego 3A w PR #43, SPEC-003 §4).
 * Kwota `P_13_*` zostaje bez zmian; nota mówi, że nie musi to być przychód, a biegły sam ocenia porównanie.
 */
export const ADVANCE_INVOICE_NOTES: ReadonlyMap<string, string> = new Map([
  ['ZAL', 'Faktura zaliczkowa: kwota to zaliczka, nie przychód'],
  ['KOR_ZAL', 'Korekta faktury zaliczkowej: kwota to korekta zaliczki, nie przychodu'],
  ['ROZ', 'Faktura rozliczeniowa: kwota może nie obejmować zaliczek'],
  ['KOR_ROZ', 'Korekta faktury rozliczeniowej: kwota może nie obejmować zaliczek'],
]);

class Failure {
  constructor(readonly error: KsefXmlError) {}
}

interface Utf8Decoder {
  decode(input?: Uint8Array): string;
}
type DecoderConstructor = new (label: 'utf-8', options: { fatal: boolean }) => Utf8Decoder;
/** `TextDecoder` jest w przeglądarce, Web Workerze i Node; silnik nie ładuje bibliotek DOM. */
const TextDecoderImpl = (globalThis as unknown as { TextDecoder: DecoderConstructor }).TextDecoder;

/** Czyta jeden plik XML FA(3). Błąd jest wynikiem, nie wyjątkiem. */
export function readKsefInvoice(bytes: Uint8Array, options: { readonly fileName: string }): Result<KsefInvoiceDocument, KsefXmlError> {
  const root = parse(bytes);
  if (!root.ok) return root;
  const file = { name: options.fileName, sha256: sha256Hex(bytes), kind: 'ksef-xml' as const };
  const ksef = ksefNumber(options.fileName);
  const fields = { ...invoiceFields(root.value), ksefNumber: ksef.field };
  const kind = childOf(root.value, 'Fa', 'RodzajFaktury')?.text.trim() ?? '';
  const advance = ADVANCE_INVOICE_NOTES.get(kind);
  const notes: KsefNote[] = [
    ...ksef.notes,
    ...(advance === undefined ? [] : [{ code: 'advance-invoice' as const, severity: 'warning' as const, message: advance }]),
    { code: 'not-confirmed-in-ksef', severity: 'info', message: NOT_CONFIRMED_IN_KSEF },
  ];
  return ok({ file, readable: true, fields, extractor: { name: 'ksef-xml', version: KSEF_XML_VERSION }, notes });
}

/** Czyta wiele plików; plik z błędem trafia do `rejected`, a pozostałe są wczytane (AC-52). */
export function readKsefInvoices(files: readonly { readonly name: string; readonly bytes: Uint8Array }[]): {
  readonly documents: readonly KsefInvoiceDocument[];
  readonly rejected: readonly { readonly fileName: string; readonly error: KsefXmlError }[];
} {
  const documents: KsefInvoiceDocument[] = [];
  const rejected: { fileName: string; error: KsefXmlError }[] = [];
  for (const { name, bytes } of files) {
    const result = readKsefInvoice(bytes, { fileName: name });
    if (result.ok) documents.push(result.value);
    else rejected.push({ fileName: name, error: result.error });
  }
  return { documents, rejected };
}

/**
 * Suma kontrolna numeru KSeF: CRC-8, wielomian 0x07, wartość początkowa 0x00, bez odbicia bitów,
 * liczona z pierwszych 32 znaków numeru (ASCII); wynik to dwa znaki szesnastkowe, wielkie litery.
 */
export function ksefChecksum(body: string): string {
  let crc = 0;
  for (let index = 0; index < body.length; index += 1) {
    crc ^= body.charCodeAt(index) & 0xff;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
  }
  return crc.toString(16).toUpperCase().padStart(2, '0');
}

function parse(bytes: Uint8Array): Result<XmlElement, KsefXmlError> {
  const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  let first = start;
  while (first < bytes.length && [0x20, 0x09, 0x0a, 0x0d].includes(bytes[first]!)) first += 1;
  if (bytes[first] !== 0x3c) return err({ code: 'not-invoice', detail: 'Plik nie jest dokumentem XML.' });
  const parser = new SaxesParser({ xmlns: true, position: true });
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;
  parser.on('doctype', () => {
    throw new Failure({ code: 'forbidden-dtd' });
  });
  parser.on('error', (error) => {
    throw new Failure({ code: 'malformed-xml', line: parser.line, column: parser.column, detail: error.message });
  });
  parser.on('opentag', (tag) => {
    const parent = stack.at(-1) ?? null;
    if (parent === null) {
      if (tag.local !== 'Faktura') throw new Failure({ code: 'not-invoice', detail: `Korzeń <${tag.name}>.` });
      if (tag.uri !== FA3_NAMESPACE) throw new Failure({ code: 'unsupported-version', found: tag.uri || '(brak przestrzeni nazw)' });
    }
    if (tag.local === 'KodFormularza' && parent?.name === 'Naglowek') {
      const code = tag.attributes['kodSystemowy']?.value ?? '';
      if (code !== FA3_SYSTEM_CODE) throw new Failure({ code: 'unsupported-version', found: code || '(brak kodu systemowego)' });
    }
    const element: XmlElement = { name: tag.local, parent, children: [], text: '' };
    parent?.children.push(element);
    root ??= element;
    stack.push(element);
  });
  parser.on('closetag', () => void stack.pop());
  parser.on('text', (text) => {
    const current = stack.at(-1);
    if (current !== undefined) current.text += text;
  });
  parser.on('cdata', (text) => {
    const current = stack.at(-1);
    if (current !== undefined) current.text += text;
  });
  try {
    let text: string;
    try {
      text = new TextDecoderImpl('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return err({ code: 'malformed-xml', line: 1, column: 0, detail: 'Niepoprawne UTF-8.' });
    }
    parser.write(text).close();
  } catch (error) {
    if (error instanceof Failure) return err(error.error);
    throw error;
  }
  if (root === null) return err({ code: 'not-invoice', detail: 'Brak elementu głównego.' });
  return ok(root);
}

const childrenOf = (element: XmlElement | null, name: string): XmlElement[] => element?.children.filter((child) => child.name === name) ?? [];
const childOf = (element: XmlElement | null, ...names: string[]): XmlElement | null =>
  names.reduce<XmlElement | null>((current, name) => childrenOf(current, name)[0] ?? null, element);
const textOf = (element: XmlElement): string => element.text.trim();

/** Ścieżka elementu; indeks `[n]` tylko przy elementach powtórzonych w rodzicu. */
function pathOf(element: XmlElement): string {
  const parts: string[] = [];
  for (let current: XmlElement | null = element; current !== null; current = current.parent) {
    const siblings = childrenOf(current.parent, current.name);
    parts.unshift(siblings.length > 1 ? `${current.name}[${siblings.indexOf(current) + 1}]` : current.name);
  }
  return `/${parts.join('/')}`;
}

function found<T>(value: T, elements: readonly XmlElement[], rawText: string, rule: string, computed = false): DocumentField<T> {
  const xmlPath = elements.map(pathOf).join(' + ');
  return { value, rawText, page: null, position: null, xmlPath, rule, computed, missingReason: null, manual: false };
}

function missing<T>(rule: string, reason: string): DocumentField<T> {
  return { value: null, rawText: null, page: null, position: null, xmlPath: null, rule, computed: false, missingReason: reason, manual: false };
}

function invoiceFields(root: XmlElement): Omit<InvoiceFields, 'ksefNumber'> {
  const fa = childOf(root, 'Fa');
  const currency = textField(childOf(fa, 'KodWaluty'), 'KodWaluty', (raw) => (/^[A-Z]{3}$/.test(raw) ? raw : null));
  const net = netAmount(fa);
  let netAmountPln: DocumentField<Gr>;
  let netAmountForeign: DocumentField<Gr>;
  if (currency.value === null) {
    const reason = 'Nie ustalono waluty faktury (KodWaluty), więc nie wiadomo, czy kwota netto jest w PLN.';
    netAmountPln = missing('suma P_13_*', reason);
    netAmountForeign = missing('suma P_13_*', reason);
  } else if (currency.value === 'PLN') {
    netAmountPln = net;
    netAmountForeign = missing('suma P_13_*', 'Faktura w PLN: nie ma kwoty w walucie obcej.');
  } else {
    netAmountForeign = net;
    netAmountPln = plnAmount(fa, net);
  }
  return {
    number: textField(childOf(fa, 'P_2'), 'P_2', (raw) => raw),
    issueDate: textField(childOf(fa, 'P_1'), 'P_1', isoDate),
    saleDate: saleDate(fa),
    buyerTaxId: partyTaxId(root, 'Podmiot2', 'nabywcy'),
    sellerTaxId: partyTaxId(root, 'Podmiot1', 'sprzedawcy'),
    currency,
    netAmountPln,
    netAmountForeign,
    correctedNumber: correctedNumber(fa),
  };
}

function textField<T>(element: XmlElement | null, name: string, parseValue: (raw: string) => T | null): DocumentField<T> {
  const rule = `element ${name}`;
  if (element === null) return missing(rule, `Brak elementu ${name}.`);
  const raw = textOf(element);
  const value = raw === '' ? null : parseValue(raw);
  return value === null ? missing(rule, `Wartości „${raw}” w elemencie ${name} nie da się odczytać.`) : found(value, [element], raw, rule);
}

function isoDate(raw: string): IsoDate | null {
  const date = parseDate(raw);
  return XML_DATE.test(raw) && date.ok ? date.value : null;
}

/** Kwota XML (`-1234.56`) w groszach; więcej niż dwa miejsca po kropce albo inny zapis to `null`. */
function xmlAmount(raw: string): Gr | null {
  const match = XML_AMOUNT.exec(raw);
  if (match === null || (match[3]?.length ?? 0) > 2) return null;
  const gr = BigInt(match[2]!) * 100n + BigInt((match[3] ?? '').padEnd(2, '0'));
  if (gr > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return toGr(match[1] === '-' && gr !== 0n ? -Number(gr) : Number(gr));
}

/** AC-47: suma `P_13_*`; na korekcie różnica (także ujemna). Marża (`P_13_11`) — pole puste. */
function netAmount(fa: XmlElement | null): DocumentField<Gr> {
  const rule = 'suma P_13_*';
  const elements = fa?.children.filter((child) => NET_FIELD.test(child.name)) ?? [];
  if (elements.some((element) => element.name === 'P_13_11')) {
    return missing(rule, 'Faktura ma P_13_11 (procedura marży): kwota netto nie jest wykazana, więc jej nie ustalamy.');
  }
  if (elements.length === 0) return missing(rule, 'Brak pól P_13_* z kwotą netto.');
  let sum = 0;
  for (const element of elements) {
    const amount = xmlAmount(textOf(element));
    if (amount === null) return missing(rule, `Kwoty „${textOf(element)}” w elemencie ${element.name} nie da się odczytać.`);
    sum += amount;
  }
  return found(toGr(sum), elements, elements.map(textOf).join(' + '), rule);
}

/** AC-49: kwota netto w walucie × `KursWaluty` z wierszy, zaokrąglona do grosza (połowa od zera); wynik oznaczony jako wyliczony. */
function plnAmount(fa: XmlElement | null, foreign: DocumentField<Gr>): DocumentField<Gr> {
  const rule = 'wyliczona: suma P_13_* × KursWaluty, zaokrąglona do pełnego grosza (połowa od zera)';
  if (foreign.value === null) return missing(rule, `Nie ustalono kwoty w walucie: ${foreign.missingReason}`);
  const rows = childrenOf(fa, 'FaWiersz');
  const rates = rows.map((row) => childOf(row, 'KursWaluty'));
  if (rows.length === 0 || rates.some((rate) => rate === null)) {
    return missing(rule, 'Nie wszystkie wiersze faktury mają KursWaluty, więc kwoty w PLN nie wyliczamy.');
  }
  const elements = rates as XmlElement[];
  const parsed = elements.map((element) => /^(\d+)(?:\.(\d{1,6}))?$/.exec(textOf(element)));
  if (parsed.some((match) => match === null)) return missing(rule, 'Kursu w KursWaluty nie da się odczytać.');
  const scaled = parsed.map((match) => BigInt(match![1]!) * 1_000_000n + BigInt((match![2] ?? '').padEnd(6, '0')));
  if (scaled.some((rate) => rate !== scaled[0])) {
    return missing(rule, `Różne kursy w wierszach: ${elements.map(textOf).join(', ')}. Kwoty w PLN nie wyliczamy.`);
  }
  const product = BigInt(foreign.value) * scaled[0]!;
  const value = roundHalfAwayFromZero(product, 1_000_000n);
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || -value > BigInt(Number.MAX_SAFE_INTEGER)) return missing(rule, 'Kwota poza zakresem.');
  const amounts = fa!.children.filter((child) => NET_FIELD.test(child.name));
  return found(toGr(Number(value)), [...amounts, ...elements], `${foreign.rawText} × ${textOf(elements[0]!)}`, rule, true);
}

/** Dzielenie całkowite z zaokrągleniem do najbliższej liczby; połowa od zera (decyzja biegłego w PR #43). */
function roundHalfAwayFromZero(dividend: bigint, divisor: bigint): bigint {
  const negative = dividend < 0n;
  const magnitude = negative ? -dividend : dividend;
  const rounded = (magnitude + divisor / 2n) / divisor;
  return negative ? -rounded : rounded;
}

/** AC-48: `P_6`; bez niego jednakowa `P_6A` ze wszystkich wierszy. `OkresFa` albo różne daty — pole puste. */
function saleDate(fa: XmlElement | null): DocumentField<IsoDate> {
  const p6 = childOf(fa, 'P_6');
  if (p6 !== null) return textField(p6, 'P_6', isoDate);
  const rule = 'element P_6 albo P_6A w wierszach';
  if (childOf(fa, 'OkresFa') !== null) return missing(rule, 'Faktura podaje okres (OkresFa), a nie jedną datę sprzedaży.');
  const rows = childrenOf(fa, 'FaWiersz');
  const dates = rows.map((row) => childOf(row, 'P_6A'));
  if (dates.every((date) => date === null)) {
    return missing(rule, 'Brak daty sprzedaży (P_6, P_6A); porównanie okresu używa daty wystawienia.');
  }
  if (dates.some((date) => date === null)) return missing(rule, 'P_6A mają nie wszystkie wiersze faktury.');
  const elements = dates as XmlElement[];
  const values = [...new Set(elements.map(textOf))];
  if (values.length > 1) return missing(rule, `Różne daty P_6A w wierszach: ${values.join(', ')}.`);
  const value = isoDate(values[0]!);
  return value === null ? missing(rule, `Daty „${values[0]}” w P_6A nie da się odczytać.`) : found(value, elements, values[0]!, rule);
}

/** Numer podatkowy nabywcy (`Podmiot2`) albo sprzedawcy (`Podmiot1`): NIP, numer VAT UE bez prefiksu kraju (jak w JPK) albo inny identyfikator. */
function partyTaxId(root: XmlElement, party: 'Podmiot1' | 'Podmiot2', whose: string): DocumentField<string> {
  const ids = childOf(root, party, 'DaneIdentyfikacyjne');
  for (const name of ['NIP', 'NrVatUE', 'NrID']) {
    const element = childOf(ids, name);
    if (element === null) continue;
    const prefix = name === 'NrVatUE' ? (childOf(ids, 'KodUE')?.text.trim() ?? '') : '';
    const raw = textOf(element);
    if (raw === '') return missing(`element ${name}`, `Element ${name} ${whose} jest pusty.`);
    return found(raw.replace(/[\s-]/g, ''), [element], `${prefix}${raw}`, `element ${name} ${whose}`);
  }
  return missing(`element NIP ${whose}`, `Brak numeru podatkowego ${whose} w pliku (NIP, NrVatUE, NrID).`);
}

function correctedNumber(fa: XmlElement | null): DocumentField<string> {
  const rule = 'element NrFaKorygowanej';
  const kind = childOf(fa, 'RodzajFaktury')?.text.trim() ?? '';
  if (!CORRECTION_KINDS.has(kind)) return missing(rule, `Faktura nie jest korektą (RodzajFaktury: ${kind || 'brak'}).`);
  const elements = childrenOf(fa, 'DaneFaKorygowanej').flatMap((data) => childrenOf(data, 'NrFaKorygowanej'));
  const values = [...new Set(elements.map(textOf).filter((value) => value !== ''))];
  if (values.length === 0) return missing(rule, 'Korekta nie podaje numeru faktury korygowanej (NrFaKorygowanej).');
  if (values.length > 1) return missing(rule, `Korekta dotyczy kilku faktur: ${values.join(', ')}.`);
  return found(values[0]!, elements, values[0]!, rule);
}

/** AC-50, AC-51: numer KSeF z nazwy pliku o pełnej budowie numeru; zła suma kontrolna to ostrzeżenie. */
function ksefNumber(fileName: string): { readonly field: DocumentField<string>; readonly notes: readonly KsefNote[] } {
  const match = KSEF_FILE_NAME.exec(fileName);
  if (match === null) {
    const reason = `Numeru KSeF nie ma w treści faktury, a nazwa pliku „${fileName}” nie ma budowy numeru KSeF.`;
    return { field: missing(FILE_NAME_SOURCE, reason), notes: [] };
  }
  const body = match[1]!.toUpperCase();
  const checksum = match[2]!.toUpperCase();
  const value = `${body}-${checksum}`;
  const field: DocumentField<string> = {
    value,
    rawText: fileName,
    page: null,
    position: null,
    xmlPath: null,
    rule: FILE_NAME_SOURCE,
    computed: false,
    missingReason: null,
    manual: false,
  };
  const expected = ksefChecksum(body);
  const notes: KsefNote[] =
    expected === checksum
      ? []
      : [{ code: 'ksef-checksum', severity: 'warning', message: `Suma kontrolna numeru KSeF ${value} jest niepoprawna (wyliczona: ${expected}).` }];
  return { field, notes };
}
