import { describe, expect, it } from 'vitest';
import { documentNumberKey, normalizeNip, sameDocumentNumber, taxIdKey } from './identifiers';

describe('documentNumberKey', () => {
  it('AC-2: "fs 2-04-2026" differs from "FS/2/04/2026" but has the same search key', () => {
    expect(sameDocumentNumber('fs 2-04-2026', 'FS/2/04/2026')).toBe(false);
    expect(documentNumberKey('fs 2-04-2026')).toBe(documentNumberKey('FS/2/04/2026'));
  });

  it.each([
    ['fs/2/04/2026', 'letter case'],
    ['FS-2-04-2026', 'separator'],
    ['FS/2/4/2026', 'leading zero'],
    ['FS/2/04/ 2026', 'inner space'],
  ])('AC-2: %j differs from "FS/2/04/2026" (%s)', (raw) => {
    expect(sameDocumentNumber(raw, 'FS/2/04/2026')).toBe(false);
  });

  it('AC-2: spaces around the number are ignored', () => {
    expect(sameDocumentNumber('  FS/2/04/2026 ', 'FS/2/04/2026')).toBe(true);
  });

  it('AC-2: "FS/1/12/2026" differs from "FS/11/2/2026"', () => {
    expect(sameDocumentNumber('FS/1/12/2026', 'FS/11/2/2026')).toBe(false);
  });

  it.each([
    ['  fs//002\\04_2026 ', 'FS/2/4/2026'],
    ['kor.1.08.2026', 'KOR/1/8/2026'],
    ['FS/0/01/2026', 'FS/0/1/2026'],
    ['FS/A01/2026', 'FS/A01/2026'],
    ['ś/1/2026', 'Ś/1/2026'],
  ])('AC-2: %j has key %j', (raw, key) => {
    expect(documentNumberKey(raw)).toBe(key);
  });

  it('AC-2: an empty number has no key and matches nothing', () => {
    expect(documentNumberKey(' -/ ')).toBeNull();
    expect(sameDocumentNumber('', '')).toBe(false);
  });
});

describe('normalizeNip', () => {
  it('builds a tax ID key for foreign numbers', () => {
    expect(taxIdKey(' de 123.456-789 ')).toBe('DE123456789');
    expect(taxIdKey('  ')).toBeNull();
  });

  it('accepts a NIP with a valid check digit without warnings', () => {
    expect(normalizeNip('111-111-11-11')).toEqual({ ok: true, value: { nip: '1111111111', warnings: [] } });
  });

  it('strips the PL prefix, spaces and dashes', () => {
    expect(normalizeNip(' PL 111 111 11 11 ')).toEqual({ ok: true, value: { nip: '1111111111', warnings: [] } });
  });

  it('reports a wrong check digit as a warning, not an error', () => {
    expect(normalizeNip('9053334444')).toEqual({ ok: true, value: { nip: '9053334444', warnings: ['checksum'] } });
  });

  it('reports a check sum of 10 as a warning', () => {
    expect(normalizeNip('1234567890')).toEqual({ ok: true, value: { nip: '1234567890', warnings: ['checksum'] } });
  });

  it.each([
    ['', 'empty'],
    ['123456789', 'invalid'],
    ['12345678901', 'invalid'],
    ['DE123456789', 'invalid'],
    ['90533344A4', 'invalid'],
  ])('rejects %j (%s)', (raw, error) => {
    expect(normalizeNip(raw)).toEqual({ ok: false, error });
  });
});
