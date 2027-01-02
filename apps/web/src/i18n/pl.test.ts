import { describe, expect, it } from 'vitest';
import { formatGr, pl } from './pl';

describe('Polish number formats', () => {
  it('shows grosze as złote with hard spaces, also for four digits (DESIGN.md)', () => {
    expect(formatGr(2305443)).toBe('23 054,43 zł');
    expect(formatGr(123456)).toBe('1 234,56 zł');
    expect(formatGr(5)).toBe('0,05 zł');
    expect(formatGr(-500000).slice(1)).toBe('5 000,00 zł');
    expect(formatGr(-500000)).not.toBe(formatGr(500000));
  });

  it('AC-5: shows reading progress in percent and MB', () => {
    expect(pl.ledger.progress(1_048_576, 4_194_304)).toBe('25 % (1,0 z 4,0 MB)');
  });
});
