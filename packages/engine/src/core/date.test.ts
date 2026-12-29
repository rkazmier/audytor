import { describe, expect, it } from 'vitest';
import { parseDate, yearMonth, type IsoDate } from './date';

describe('parseDate', () => {
  it.each<[string | number, string]>([
    ['2026-02-05', '2026-02-05'],
    [' 2026-12-31 ', '2026-12-31'],
    ['05.02.2026', '2026-02-05'],
    ['5.2.2026', '2026-02-05'],
    ['05-02-2026', '2026-02-05'],
    ['05/02/2026', '2026-02-05'],
    ['2026/01/15', '2026-01-15'],
    ['2026.01.15', '2026-01-15'],
    ['29.02.2028', '2028-02-29'],
    [61, '1900-03-01'],
    [46023, '2026-01-01'],
    [46387, '2026-12-31'],
    [46081, '2026-02-28'],
    [46082, '2026-03-01'],
  ])('reads %j as %s', (input, date) => {
    expect(parseDate(input)).toEqual({ ok: true, value: date });
  });

  it.each<[string | number, string]>([
    ['', 'empty'],
    ['2026-02-30', 'invalid'],
    ['29.02.2026', 'invalid'],
    ['2026-13-01', 'invalid'],
    ['2026-1-5', 'invalid'],
    ['05.02-2026', 'invalid'],
    ['2026/1/5', 'invalid'],
    ['2026/01.15', 'invalid'],
    ['2026/02/30', 'invalid'],
    ['2026-02-05T10:00:00', 'invalid'],
    ['2026-02-05Z', 'invalid'],
    ['luty 2026', 'invalid'],
    [60, 'invalid'],
    [46023.5, 'invalid'],
    [Number.NaN, 'invalid'],
  ])('rejects %j (%s) instead of guessing', (input, error) => {
    expect(parseDate(input)).toEqual({ ok: false, error });
  });
});

describe('yearMonth', () => {
  it('takes the month from a date', () => {
    expect(yearMonth('2026-12-31' as IsoDate)).toBe('2026-12');
  });
});
