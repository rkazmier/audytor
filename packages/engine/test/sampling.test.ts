import { createReadStream, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildPopulation,
  combineSamples,
  importJpkKrPd,
  selectSample,
  toGr,
  type IsoDate,
  type MethodSample,
  type Population,
  type SampleMethod,
} from '../src/index';

const testData = (path: string): URL => new URL(`../../../test-data/${path}`, import.meta.url);
const expected = JSON.parse(readFileSync(testData('expected/samples.json'), 'utf8')) as {
  population: { count: number; sumGr: number; positiveSumGr: number };
  mus: {
    intervalGr: number;
    startGr: number;
    hits: number;
    items: { key: string; hits: number }[];
  };
  threshold: { thresholdGr: number; items: string[] };
  systematic: { step: number; start: number; items: string[] };
  random: { seed: string; size: number; items: string[] };
};

let population: Population;
beforeAll(async () => {
  const name = 'JPK_KR_PD_2026.xml';
  const ledger = await importJpkKrPd(createReadStream(testData(`1_Ksiegi/${name}`)), { fileName: name });
  if (!ledger.ok) throw new Error(JSON.stringify(ledger.error));
  population = buildPopulation(ledger.value.entries, ['700-1', '730-1']);
});

function select(spec: SampleMethod): MethodSample {
  const result = selectSample(population, spec);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

const mus = (): SampleMethod => ({
  method: 'mus',
  intervalGr: toGr(expected.mus.intervalGr),
  startGr: toGr(expected.mus.startGr),
});

describe('revenue population (SPEC-001)', () => {
  it('AC-12: accounts 700-1 and 730-1 give 127 items in 126 entries, 7 236 646,34 zł', () => {
    expect(population.items).toHaveLength(expected.population.count);
    expect(population.entryCount).toBe(126);
    expect(population.sum).toBe(expected.population.sumGr);
    expect(new Set(population.items.map((item) => item.key)).size).toBe(127);
    expect(population.items.map((item) => item.position)).toEqual(population.items.map((_, index) => index + 1));
  });
});

describe('sampling methods (SPEC-001)', () => {
  it('AC-13: MUS (interval 100 000 zł, start 37 000 zł) gives 73 hits in 68 items', () => {
    const sample = select(mus());
    expect(sample.items).toEqual(expected.mus.items);
    expect(sample.items).toHaveLength(68);
    expect(sample.totals).toEqual({
      hits: expected.mus.hits,
      positiveSumGr: expected.population.positiveSumGr,
    });
    expect(sample.projectable).toBe(true);
  });

  it('AC-13: negative amounts are outside the MUS population and are listed', () => {
    const { excluded } = select(mus());
    expect(excluded.length).toBeGreaterThan(0);
    expect(excluded.every((item) => item.amount < 0 && item.reason === 'negative')).toBe(true);
    const excludedSum = excluded.reduce((sum, item) => sum + item.amount, 0);
    expect(excludedSum).toBe(expected.population.sumGr - expected.population.positiveSumGr);
  });

  it('AC-14: threshold 150 000 zł gives 4 items, systematic every 10th from the 4th gives 13 items', () => {
    const threshold = select({
      method: 'threshold',
      thresholdGr: toGr(expected.threshold.thresholdGr),
    });
    expect(threshold.selectedKeys).toEqual(expected.threshold.items);
    expect(threshold.algorithmVersion).toBe('threshold/1');
    const { step, start } = expected.systematic;
    expect(select({ method: 'systematic', step, start }).selectedKeys).toEqual(expected.systematic.items);
  });

  it('AC-14: threshold lists negative items as excluded with count and sum (owner decision in PR #35)', () => {
    const threshold = select({ method: 'threshold', thresholdGr: toGr(expected.threshold.thresholdGr) });
    const negatives = population.items.filter((item) => item.amount < 0);
    expect(negatives.length).toBeGreaterThan(0);
    expect(threshold.excluded).toEqual(
      negatives.map((item) => ({ key: item.key, amount: item.amount, reason: 'negative' })),
    );
    expect(threshold.totals).toEqual({
      negativeCount: negatives.length,
      negativeSumGr: expected.population.sumGr - expected.population.positiveSumGr,
    });
  });

  it('AC-14: trap — a large negative correction is not selected but is shown in excluded', () => {
    const base = population.items[0]!;
    const trap = {
      ...base,
      key: 'T/1/2026|700-1',
      journalNo: 'T/1/2026',
      amount: toGr(-200_000_00),
      position: population.items.length + 1,
    };
    const withTrap: Population = { ...population, items: [...population.items, trap] };
    const sample = selectSample(withTrap, { method: 'threshold', thresholdGr: toGr(150_000_00) });
    expect(sample.ok && sample.value.selectedKeys).not.toContain(trap.key);
    expect(sample.ok && sample.value.excluded).toContainEqual({
      key: trap.key,
      amount: -200_000_00,
      reason: 'negative',
    });
  });

  it('AC-15: random with seed 2026-TEST-1 and 25 items gives the list from samples.json', () => {
    const sample = select({
      method: 'random',
      seed: expected.random.seed,
      size: expected.random.size,
    });
    expect(sample.selectedKeys).toEqual(expected.random.items);
    expect(select({ method: 'random', seed: expected.random.seed, size: 25 })).toEqual(sample);
  });

  it('AC-15: invalid parameters are errors with the field name', () => {
    expect(selectSample(population, { method: 'random', seed: 'x', size: 128 })).toEqual({
      ok: false,
      error: { code: 'invalid-parameter', method: 'random', field: 'size' },
    });
    expect(selectSample(population, { method: 'systematic', step: 10, start: 11 }).ok).toBe(false);
    expect(
      selectSample(population, {
        method: 'mus',
        intervalGr: toGr(100),
        startGr: toGr(0),
      }).ok,
    ).toBe(false);
  });

  it('AC-16: custom rule (account, counterparty, period, amount, word, document kind) needs a name and justification', () => {
    const sample = select({
      method: 'custom',
      name: 'Korekty IV kwartału',
      justification: 'Ryzyko przesunięcia przychodów',
      rule: {
        accounts: ['700-1'],
        periodFrom: '2026-10-01' as IsoDate,
        periodTo: '2026-12-31' as IsoDate,
        minAmountGr: toGr(100_000_00),
      },
    });
    const byKey = new Map(population.items.map((item) => [item.key, item]));
    const picked = sample.selectedKeys.map((key) => byKey.get(key)!);
    expect(picked.length).toBeGreaterThan(0);
    expect(picked.every((item) => item.account === '700-1' && item.bookingDate >= '2026-10-01')).toBe(true);
    expect(picked.every((item) => item.amount >= 100_000_00)).toBe(true);
    expect(sample.parameters).toMatchObject({ name: 'Korekty IV kwartału' });

    const first = population.items[0]!;
    const word = first.description.split(/\s+/)[0]!.toUpperCase();
    const byOther = select({
      method: 'custom',
      name: 'Cechy',
      justification: 'Test',
      rule: {
        counterparty: first.counterparty!,
        descriptionContains: word,
        documentKinds: [first.documentKind!],
      },
    });
    expect(byOther.selectedKeys).toContain(first.key);

    const noName = {
      method: 'custom',
      name: ' ',
      justification: 'x',
      list: [first.key],
    } as const;
    expect(selectSample(population, noName)).toMatchObject({
      ok: false,
      error: { field: 'name' },
    });
    const noWhy = {
      method: 'custom',
      name: 'x',
      justification: '',
      list: [first.key],
    } as const;
    expect(selectSample(population, noWhy)).toMatchObject({
      ok: false,
      error: { field: 'justification' },
    });
  });

  it('AC-16: a rule period outside RRRR-MM-DD is an invalid-parameter error', () => {
    for (const periodFrom of ['2026-13-01', '01.10.2026', '2026-1-1']) {
      expect(
        selectSample(population, { method: 'characteristics', rule: { periodFrom: periodFrom as IsoDate } }),
      ).toEqual({
        ok: false,
        error: { code: 'invalid-parameter', method: 'characteristics', field: 'rule.periodFrom' },
      });
    }
    expect(
      selectSample(population, {
        method: 'custom',
        name: 'N',
        justification: 'J',
        rule: { periodTo: '2026-02-30' as IsoDate },
      }),
    ).toMatchObject({ ok: false, error: { code: 'invalid-parameter', field: 'rule.periodTo' } });
  });

  it('AC-12: selected accounts without any items are listed, not silently empty', () => {
    const empty = buildPopulation([], ['700-1']);
    expect(empty.accountsWithoutItems).toEqual(['700-1']);
    const combined = combineSamples(empty, [{ method: 'threshold', thresholdGr: toGr(1) }]);
    expect(combined.ok && combined.value.accountsWithoutItems).toEqual(['700-1']);
    expect(population.accountsWithoutItems).toEqual([]);
  });

  it('AC-16: a pasted list selects keys or journal numbers; unknown values are an error', () => {
    const list = select({
      method: 'custom',
      name: 'Lista',
      justification: 'Wskazane przez zarząd',
      list: [' 3/SP/03/2026|700-1 ', '1/PK/12/2026'],
    });
    expect(list.selectedKeys).toEqual(
      population.items
        .filter((i) => i.key === '3/SP/03/2026|700-1' || i.journalNo === '1/PK/12/2026')
        .map((i) => i.key),
    );
    const unknown = selectSample(population, {
      method: 'custom',
      name: 'L',
      justification: 'J',
      list: ['9/XX/2026'],
    });
    expect(unknown).toEqual({
      ok: false,
      error: { code: 'unknown-items', method: 'custom', values: ['9/XX/2026'] },
    });
  });

  it('AC-17: combined methods test an item once, keep all reasons, parameters and algorithm versions', () => {
    const combined = combineSamples(population, [
      mus(),
      {
        method: 'threshold',
        thresholdGr: toGr(expected.threshold.thresholdGr),
      },
      {
        method: 'random',
        seed: expected.random.seed,
        size: expected.random.size,
      },
    ]);
    if (!combined.ok) throw new Error(JSON.stringify(combined.error));
    const { items, methods } = combined.value;
    const keys = items.map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
    const union = new Set([
      ...expected.mus.items.map((i) => i.key),
      ...expected.threshold.items,
      ...expected.random.items,
    ]);
    expect(keys.sort()).toEqual([...union].sort());
    expect(items.find((item) => item.key === '1/PK/12/2026|700-1')!.reasons).toEqual([
      { methodIndex: 0, method: 'mus', hits: 3 },
      { methodIndex: 1, method: 'threshold', hits: 1 },
    ]);
    expect(items.find((item) => item.key === '4/SP/02/2026|730-1')!.reasons.map((r) => r.method)).toEqual([
      'mus',
      'threshold',
      'random',
    ]);
    expect(methods.map((m) => [m.method, m.algorithmVersion])).toEqual([
      ['mus', 'mus/1'],
      ['threshold', 'threshold/1'],
      ['random', 'random-sha256/1'],
    ]);
    expect(methods[0]!.parameters).toEqual({
      intervalGr: 10_000_000,
      startGr: 3_700_000,
    });
    expect(methods[2]!.parameters).toEqual({ seed: '2026-TEST-1', size: 25 });
  });

  it('AC-17: an invalid method stops the combination and names it', () => {
    const combined = combineSamples(population, [mus(), { method: 'random', seed: '', size: 5 }]);
    expect(combined).toEqual({
      ok: false,
      error: {
        code: 'invalid-parameter',
        method: 'random',
        field: 'seed',
        methodIndex: 1,
      },
    });
  });

  it('AC-17: an empty list of methods is an error, not a projectable sample', () => {
    expect(combineSamples(population, [])).toEqual({ ok: false, error: { code: 'no-methods' } });
  });

  it('AC-18: purposive and custom selection is marked "do not project to the population"', () => {
    const threshold = select({
      method: 'threshold',
      thresholdGr: toGr(expected.threshold.thresholdGr),
    });
    const characteristics = select({
      method: 'characteristics',
      rule: { accounts: ['730-1'] },
    });
    const custom = select({
      method: 'custom',
      name: 'L',
      justification: 'J',
      list: ['1/PK/12/2026'],
    });
    expect([threshold, characteristics, custom].map((s) => s.projectable)).toEqual([false, false, false]);
    expect(select(mus()).projectable).toBe(true);
    const combined = combineSamples(population, [mus(), { method: 'threshold', thresholdGr: toGr(15_000_000) }]);
    expect(combined.ok && combined.value.projectable).toBe(false);
  });
});
