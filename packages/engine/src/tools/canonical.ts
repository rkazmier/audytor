import { utf8ToBytes } from '@noble/hashes/utils.js';
import { sha256Hex } from '../core/hash';
import { isRecord } from './json-schema';

/**
 * JSON z kluczami w stałej kolejności (porządek kodów UTF-16), bez odstępów. Kolejność kluczy
 * w obiekcie nie zmienia wyniku (AC-38). Pola `undefined` pomijamy jak `JSON.stringify`;
 * wartość, której nie da się zapisać w JSON (np. `NaN`, funkcja, `Uint8Array`), jest błędem.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Wartość ${value} nie jest liczbą JSON.`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item ?? null)).join(',')}]`;
  if (isRecord(value) && isPlain(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  throw new Error(`Wartości typu ${typeof value} nie da się zapisać w JSON.`);
}

/** SHA-256 kanonicznego JSON-u (UTF-8); 64 małe znaki szesnastkowe. */
export function canonicalSha256(value: unknown): string {
  return sha256Hex(utf8ToBytes(canonicalJson(value)));
}

function isPlain(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
