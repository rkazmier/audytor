import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { documentNumberKey, normalizeNip, parseAmount, sameDocumentNumber, taxIdKey } from '../src/index';

interface ExpectedDocument {
  readonly pdf: string;
  readonly number: string | null;
  readonly buyerTaxId: string | null;
  readonly currency: string;
  readonly netGr: number | null;
}

interface ExpectedCase {
  readonly id: string;
  readonly ledgerDocNo: string | null;
  readonly pdf: string | null;
  readonly ledgerNetGr: number | null;
}

function expected<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(`../../../test-data/expected/${name}`, import.meta.url), 'utf8')) as T;
}

const documents = expected<ExpectedDocument[]>('documents.json');
const cases = expected<ExpectedCase[]>('cases.json');

/** Kwota w zapisie polskim, np. `-1 234,56`. */
function polishText(gr: number): string {
  const abs = Math.abs(gr);
  const whole = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+$)/g, ' ');
  return `${gr < 0 ? '-' : ''}${whole},${String(abs % 100).padStart(2, '0')}`;
}

describe('core on the test data set', () => {
  it('AC-1: every expected amount reads back from Polish text, parentheses, dot notation and an Excel number', () => {
    const amounts = [...documents.map((d) => d.netGr), ...cases.map((c) => c.ledgerNetGr)].filter(
      (gr): gr is number => gr !== null,
    );
    expect(amounts.length).toBeGreaterThan(100);
    for (const gr of amounts) {
      const text = polishText(gr);
      expect(parseAmount(text)).toEqual({ ok: true, value: gr });
      expect(parseAmount((gr / 100).toFixed(2))).toEqual({ ok: true, value: gr });
      expect(parseAmount(gr / 100)).toEqual({ ok: true, value: gr });
      if (gr > 0) expect(parseAmount(`(${text})`)).toEqual({ ok: true, value: -gr });
    }
  });

  it('AC-2: T13 ledger number "fs 2-04-2026" finds its invoice but does not match it', () => {
    const t13 = cases.find((c) => c.id === 'T13');
    const invoice = documents.find((d) => d.pdf === t13?.pdf);
    expect(t13?.ledgerDocNo).toBe('fs 2-04-2026');
    expect(sameDocumentNumber(t13?.ledgerDocNo ?? '', invoice?.number ?? '')).toBe(false);
    expect(documentNumberKey(t13?.ledgerDocNo ?? '')).toBe(documentNumberKey(invoice?.number ?? ''));
    expect(t13).toMatchObject({ status: 'Różnica', exception: 'Numer dokumentu' });
  });

  it('AC-2: invoice numbers in the set keep distinct keys', () => {
    const numbers = documents.map((d) => d.number).filter((n): n is string => n !== null);
    const keys = new Set(numbers.map((n) => documentNumberKey(n)));
    expect(keys.size).toBe(new Set(numbers).size);
  });

  it('Polish buyer NIPs with a deliberately wrong check digit give a warning, not an error', () => {
    const nips = documents.map((d) => d.buyerTaxId).filter((n): n is string => n !== null && n.length === 10);
    expect(nips.length).toBeGreaterThan(100);
    for (const nip of nips) {
      expect(normalizeNip(nip)).toEqual({ ok: true, value: { nip, warnings: ['checksum'] } });
    }
  });

  it('a foreign buyer tax ID is not a NIP but keeps a comparison key', () => {
    const foreign = documents.filter((d) => d.buyerTaxId !== null && d.buyerTaxId.length !== 10);
    expect(foreign.map((d) => d.currency)).toEqual(['EUR', 'EUR', 'EUR', 'EUR']);
    for (const { buyerTaxId } of foreign) {
      expect(normalizeNip(buyerTaxId ?? '')).toEqual({ ok: false, error: 'invalid' });
      expect(taxIdKey(buyerTaxId ?? '')).toBe(buyerTaxId);
    }
  });
});
