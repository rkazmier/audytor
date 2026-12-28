import { err, ok, type Result } from './result';

/** Znormalizowany numer dokumentu: klucz wyszukiwania faktury. Nie rozstrzyga o zgodności numerów. */
export type DocumentNumberKey = string & { readonly __brand: 'DocumentNumberKey' };

/** NIP: dokładnie 10 cyfr. */
export type Nip = string & { readonly __brand: 'Nip' };

const SEPARATORS = /[\s/\\\-_.]+/;

/**
 * Klucz wyszukiwania: wielkie litery, separatory zamienione na `/`, bez zer wiodących w członach.
 * `fs 2-04-2026` i `FS/2/04/2026` dają ten sam klucz, więc fakturę da się wskazać, ale numery
 * NIE są zgodne: o zgodności decyduje `sameDocumentNumber`. Separatory zostają, więc
 * `FS/1/12/2026` i `FS/11/2/2026` mają różne klucze. Pusty numer daje `null`.
 */
export function documentNumberKey(raw: string): DocumentNumberKey | null {
  const parts = raw
    .toLocaleUpperCase('pl-PL')
    .split(SEPARATORS)
    .filter((part) => part !== '')
    .map((part) => (/^\d+$/.test(part) ? part.replace(/^0+(?=\d)/, '') : part));
  return parts.length === 0 ? null : (parts.join('/') as DocumentNumberKey);
}

/**
 * Zgodność numerów: identyczny zapis, bez spacji na początku i końcu.
 * Inna wielkość liter, separator lub zero wiodące to niezgodność do wyjaśnienia przez biegłego.
 */
export function sameDocumentNumber(a: string, b: string): boolean {
  const left = a.trim();
  return left !== '' && left === b.trim();
}

export type NipWarning = 'checksum';
export type NipError = 'empty' | 'invalid';

export interface NipValue {
  readonly nip: Nip;
  /** Zła cyfra kontrolna to ostrzeżenie: import trwa dalej. */
  readonly warnings: readonly NipWarning[];
}

const NIP_WEIGHTS = [6, 5, 7, 2, 3, 4, 5, 6, 7] as const;

/** Normalizuje NIP (`PL 111-222-33-35` → `1112223335`) i sprawdza cyfrę kontrolną. */
export function normalizeNip(raw: string): Result<NipValue, NipError> {
  const compact = raw.replace(/[\s\-.]/g, '').toUpperCase();
  if (compact === '') return err('empty');
  const digits = compact.startsWith('PL') ? compact.slice(2) : compact;
  if (!/^\d{10}$/.test(digits)) return err('invalid');
  return ok({ nip: digits as Nip, warnings: hasValidChecksum(digits) ? [] : ['checksum'] });
}

/**
 * Klucz porównania dowolnego numeru podatkowego, także zagranicznego, który nie jest NIP-em:
 * wielkie litery, bez spacji, kresek i kropek. Pusty numer daje `null`.
 */
export function taxIdKey(raw: string): string | null {
  const compact = raw.replace(/[\s\-.]/g, '').toUpperCase();
  return compact === '' ? null : compact;
}

function hasValidChecksum(digits: string): boolean {
  const sum = NIP_WEIGHTS.reduce((acc, weight, i) => acc + weight * Number(digits[i]), 0);
  const check = sum % 11;
  return check !== 10 && check === Number(digits[9]);
}
