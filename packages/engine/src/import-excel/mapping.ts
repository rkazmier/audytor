/**
 * Mapowanie kolumn arkusza na pola zapisu (SPEC-001, AC-6, AC-8).
 * System proponuje mapowanie z nagłówków, użytkownik je potwierdza; profil to dane JSON do ponownego użycia.
 */
import { err, ok, type Result } from '../core/result';
import type { CellValue, Sheet } from './xlsx';

export const EXCEL_FIELDS = [
  'journalNo',
  'documentNo',
  'documentKind',
  'operationDate',
  'documentDate',
  'bookingDate',
  'account',
  'debit',
  'credit',
  'currency',
  'foreignAmount',
  'counterparty',
  'counterpartyTaxId',
  'ksefNumber',
  'description',
] as const;

export type ExcelField = (typeof EXCEL_FIELDS)[number];

/** Bez nich nie ma zapisu; dodatkowo potrzebna jest co najmniej jedna strona: `debit` albo `credit`. */
export const REQUIRED_FIELDS: readonly ExcelField[] = ['journalNo', 'documentNo', 'bookingDate', 'account'];

export interface ColumnSource {
  /** Litera kolumny, np. `C`. */
  readonly column: string;
  /** Nagłówek kolumny z chwili zapisu profilu; przy ponownym użyciu musi się zgadzać. */
  readonly header: string;
  /** Część tekstu komórki, np. konto `700-1` z `700-1 | Sprzedaż usług`: separator `|`, część 0. */
  readonly part?: { readonly separator: string; readonly index: number };
}

export interface MappingProfile {
  readonly version: 1;
  readonly name: string;
  readonly sheet: string;
  /** Numer wiersza nagłówków (od 1). Wiersze nad nim to tytuł. */
  readonly headerRow: number;
  readonly columns: Readonly<Partial<Record<ExcelField, ColumnSource>>>;
}

export interface MappingProposal {
  readonly profile: MappingProfile;
  /** Wymagane pola bez kolumny; użytkownik musi je wskazać. */
  readonly missing: readonly ExcelField[];
}

/** Nagłówki po normalizacji (`normalizeHeader`). Tylko dokładna zgodność: podobny nagłówek nie wystarcza. */
const HEADERS: Readonly<Record<ExcelField, readonly string[]>> = {
  journalNo: ['nr zapisu', 'numer zapisu', 'nr zapisu dziennika', 'poz dz', 'pozycja dziennika'],
  documentNo: ['nr dowodu', 'numer dowodu', 'dokument', 'nr dokumentu', 'numer dokumentu'],
  documentKind: ['rodzaj dowodu', 'rodzaj dokumentu'],
  operationDate: ['data operacji'],
  documentDate: ['data dowodu', 'data dok', 'data dokumentu'],
  bookingDate: ['data ksiegowania', 'data ksieg'],
  account: ['konto', 'kod konta', 'nr konta'],
  debit: ['kwota wn', 'wn', 'winien', 'obroty wn'],
  credit: ['kwota ma', 'ma', 'obroty ma'],
  currency: ['waluta', 'kod waluty'],
  foreignAmount: ['kwota w walucie'],
  counterparty: ['kod kontrahenta'],
  counterpartyTaxId: ['nip', 'nip kontrahenta'],
  ksefNumber: ['numer ksef', 'nr ksef'],
  description: ['opis', 'tresc', 'opis operacji'],
};

/** Ile pierwszych wierszy przeszukujemy w poszukiwaniu nagłówków. */
const HEADER_SEARCH_ROWS = 30;

export function normalizeHeader(cell: CellValue | undefined): string {
  return String(cell ?? '')
    .toLocaleLowerCase('pl-PL')
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function columnLetter(index: number): string {
  let letters = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return letters;
}

/**
 * Propozycja: wiersz nagłówków to wiersz z największą liczbą rozpoznanych nagłówków (co najmniej dwóch).
 * Kolumny, których nie rozpoznajemy (np. konto zapisane w opisie), wskazuje użytkownik. `null`: brak nagłówków.
 */
export function proposeMapping(sheet: Sheet, name: string): MappingProposal | null {
  let best: { row: number; columns: Partial<Record<ExcelField, ColumnSource>>; count: number } | null = null;
  for (const { row, cells } of sheet.rows.slice(0, HEADER_SEARCH_ROWS)) {
    const columns: Partial<Record<ExcelField, ColumnSource>> = {};
    cells.forEach((cell, index) => {
      const field = EXCEL_FIELDS.find((candidate) => HEADERS[candidate].includes(normalizeHeader(cell)));
      if (field !== undefined && columns[field] === undefined) {
        columns[field] = { column: columnLetter(index), header: String(cell).trim() };
      }
    });
    const count = Object.keys(columns).length;
    if (count >= 2 && count > (best?.count ?? 0)) best = { row, columns, count };
  }
  if (best === null) return null;
  const profile: MappingProfile = { version: 1, name, sheet: sheet.name, headerRow: best.row, columns: best.columns };
  return { profile, missing: missingFields(profile) };
}

export function missingFields(profile: MappingProfile): ExcelField[] {
  const missing = REQUIRED_FIELDS.filter((field) => profile.columns[field] === undefined);
  if (profile.columns.debit === undefined && profile.columns.credit === undefined) missing.push('credit');
  return missing;
}

export function serializeProfile(profile: MappingProfile): string {
  return JSON.stringify(profile, null, 2);
}

export type ProfileError = { readonly code: 'invalid-profile'; readonly detail: string };

/** Odczyt profilu z JSON; każda niezgodność ze strukturą jest błędem, nie wartością domyślną. */
export function parseProfile(json: string): Result<MappingProfile, ProfileError> {
  const fail = (detail: string): Result<MappingProfile, ProfileError> => err({ code: 'invalid-profile', detail });
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return fail('To nie jest JSON.');
  }
  if (!isRecord(data) || data['version'] !== 1) return fail('Nieznana wersja profilu.');
  const { name, sheet, headerRow, columns } = data;
  if (typeof name !== 'string' || typeof sheet !== 'string') return fail('Brak nazwy profilu lub arkusza.');
  if (!Number.isSafeInteger(headerRow) || (headerRow as number) < 1) return fail('Zły numer wiersza nagłówków.');
  if (!isRecord(columns)) return fail('Brak kolumn.');
  const parsed: Partial<Record<ExcelField, ColumnSource>> = {};
  for (const [field, source] of Object.entries(columns)) {
    if (!(EXCEL_FIELDS as readonly string[]).includes(field)) return fail(`Nieznane pole ${field}.`);
    if (!isRecord(source) || typeof source['column'] !== 'string' || !/^[A-Z]{1,3}$/.test(source['column'])) {
      return fail(`Zła kolumna pola ${field}.`);
    }
    if (typeof source['header'] !== 'string') return fail(`Brak nagłówka pola ${field}.`);
    const part = source['part'];
    if (part === undefined) {
      parsed[field as ExcelField] = { column: source['column'], header: source['header'] };
      continue;
    }
    if (!isRecord(part) || typeof part['separator'] !== 'string' || part['separator'] === '') {
      return fail(`Zły separator pola ${field}.`);
    }
    if (!Number.isSafeInteger(part['index']) || (part['index'] as number) < 0) return fail(`Zła część pola ${field}.`);
    parsed[field as ExcelField] = {
      column: source['column'],
      header: source['header'],
      part: { separator: part['separator'], index: part['index'] as number },
    };
  }
  return ok({ version: 1, name, sheet, headerRow: headerRow as number, columns: parsed });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
