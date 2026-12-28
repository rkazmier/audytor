import { describe, expect, it } from 'vitest';
import { addGr, parseAmount, toGr } from './money';

const NBSP = String.fromCharCode(0xa0);
const NARROW_NBSP = String.fromCharCode(0x202f);
const MINUS_SIGN = String.fromCharCode(0x2212);

describe('parseAmount', () => {
  it.each<[string | number]>([
    ['1 234,56'],
    ['1234,56'],
    ['1.234,56'],
    [`1${NBSP}234,56`],
    [`1${NARROW_NBSP}234,56`],
    ["1'234,56"],
    ['1,234.56'],
    ['1234.56'],
    [1234.56],
  ])('AC-1: %j is 123456 gr', (input) => {
    expect(parseAmount(input)).toEqual({ ok: true, value: 123456 });
  });

  it.each<[string | number]>([['(1 234,56)'], ['-1234.56'], ['-1 234,56'], [`${MINUS_SIGN}1234,56`], [-1234.56]])(
    'AC-1: %j is -123456 gr',
    (input) => {
      expect(parseAmount(input)).toEqual({ ok: true, value: -123456 });
    },
  );

  it('AC-1: Polish text, parentheses, minus and an Excel number give the same amount', () => {
    const values = ['1 234,56', '(1 234,56)', '-1234.56', 1234.56].map((input) => parseAmount(input));
    expect(values).toEqual([
      { ok: true, value: 123456 },
      { ok: true, value: -123456 },
      { ok: true, value: -123456 },
      { ok: true, value: 123456 },
    ]);
  });

  it.each<[string | number, number]>([
    ['0', 0],
    ['0,5', 50],
    [',99', 99],
    ['12', 1200],
    ['1 000 000', 100000000],
    ['1.000.000', 100000000],
    ['1,000,000', 100000000],
    ['1.000.000,00', 100000000],
    ['+15,00', 1500],
    ['-0,00', 0],
    [0.1 + 0.2, 30],
    [154600, 15460000],
    [-5000, -500000],
    [16426347.12, 1642634712],
  ])('AC-1: %j is %i gr', (input, gr) => {
    expect(parseAmount(input)).toEqual({ ok: true, value: gr });
  });

  it.each<[string | number, string]>([
    ['', 'empty'],
    ['   ', 'empty'],
    ['abc', 'invalid'],
    ['12,34,56', 'invalid'],
    ['1 2a,00', 'invalid'],
    ['(-12,00)', 'invalid'],
    ['12,00-', 'invalid'],
    ['1.23.4,00', 'invalid'],
    ['1.234', 'ambiguous'],
    ['1,234', 'ambiguous'],
    ['10,001', 'ambiguous'],
    ['1,2345', 'sub-grosz'],
    ['1.234,567', 'sub-grosz'],
    [12.345, 'sub-grosz'],
    [Number.NaN, 'invalid'],
    [Number.POSITIVE_INFINITY, 'invalid'],
    ['999999999999999999,00', 'unsafe'],
    [1e16, 'unsafe'],
  ])('AC-1: unreadable %j is an error (%s), not zero', (input, error) => {
    expect(parseAmount(input)).toEqual({ ok: false, error });
  });
});

describe('Gr arithmetic', () => {
  it('adds amounts as integers', () => {
    expect(addGr(toGr(1642634712), toGr(-2305443))).toBe(1640329269);
  });

  it('rejects fractions and unsafe integers', () => {
    expect(() => toGr(1.5)).toThrow(RangeError);
    expect(() => addGr(toGr(Number.MAX_SAFE_INTEGER), toGr(1))).toThrow(RangeError);
  });
});
