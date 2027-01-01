import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { parseDate, type IsoDate } from '../core/date';
import { addGr, type Gr } from '../core/money';
import { err, ok, type Result } from '../core/result';
import type { Sample } from '../core/types';
import type { Population, PopulationItem } from './population';

/** Wersja algorytmu każdej metody; zmiana algorytmu wymaga podbicia wersji (ADR-0002). */
export const SAMPLING_ALGORITHM_VERSIONS = {
  random: 'random-sha256/1',
  systematic: 'systematic/1',
  mus: 'mus/1',
  threshold: 'threshold/1',
  characteristics: 'rule/1',
  custom: 'rule/1',
} as const;

/** Reguła doboru według cech (AC-16): wszystkie podane warunki muszą być spełnione. */
export interface SelectionRule {
  readonly accounts?: readonly string[];
  /** Fragment nazwy kontrahenta (bez względu na wielkość liter) albo jego numer podatkowy. */
  readonly counterparty?: string;
  readonly periodFrom?: IsoDate;
  readonly periodTo?: IsoDate;
  readonly minAmountGr?: Gr;
  readonly maxAmountGr?: Gr;
  /** Słowo w opisie zapisu, bez względu na wielkość liter. */
  readonly descriptionContains?: string;
  readonly documentKinds?: readonly string[];
}

export type SampleMethod =
  | { readonly method: 'random'; readonly seed: string; readonly size: number }
  | {
      readonly method: 'systematic';
      readonly step: number;
      readonly start: number;
    }
  | { readonly method: 'mus'; readonly intervalGr: Gr; readonly startGr: Gr }
  | { readonly method: 'threshold'; readonly thresholdGr: Gr }
  | { readonly method: 'characteristics'; readonly rule: SelectionRule }
  | {
      readonly method: 'custom';
      readonly name: string;
      readonly justification: string;
      /** Reguła albo wklejona lista: klucze `nr zapisu|konto` lub numery zapisów. */
      readonly rule?: SelectionRule;
      readonly list?: readonly string[];
    };

export type SampleMethodName = SampleMethod['method'];

export interface SampledItem {
  readonly key: string;
  /** Liczba trafień MUS; dla pozostałych metod 1. */
  readonly hits: number;
}

/**
 * Pozycja wymieniona jako pominięta przez metodę: w MUS kwota ujemna albo zerowa nie może zostać trafiona (AC-13);
 * w doborze od progu pozycje ujemne nie osiągają progu, ale są pokazane, żeby nic nie znikało bez śladu.
 */
export interface ExcludedItem {
  readonly key: string;
  readonly amount: Gr;
  readonly reason: 'negative' | 'zero';
}

export interface MethodSample extends Sample {
  readonly method: SampleMethodName;
  readonly items: readonly SampledItem[];
  readonly excluded: readonly ExcludedItem[];
  /** `false` dla doboru celowego i własnego: wyniku nie przenosi się na cały zbiór (AC-18). */
  readonly projectable: boolean;
  /** Dodatkowe dane metody, np. liczba trafień i suma dodatnia zbioru dla MUS. */
  readonly totals: Readonly<Record<string, number>>;
}

export type SampleError =
  | {
      readonly code: 'invalid-parameter';
      readonly method: SampleMethodName;
      readonly field: string;
    }
  | {
      readonly code: 'unknown-items';
      readonly method: 'custom';
      readonly values: readonly string[];
    };

const invalid = (method: SampleMethodName, field: string): Result<never, SampleError> =>
  err({ code: 'invalid-parameter', method, field });

const positiveInt = (value: number): boolean => Number.isSafeInteger(value) && value >= 1;

/** Dobór jedną metodą. Parametry niepoprawne są błędem, nie są poprawiane. */
export function selectSample(population: Population, spec: SampleMethod): Result<MethodSample, SampleError> {
  const items = population.items;
  switch (spec.method) {
    case 'random': {
      if (spec.seed.trim() === '') return invalid('random', 'seed');
      if (!positiveInt(spec.size) || spec.size > items.length) return invalid('random', 'size');
      const ranked = items
        .map((item) => ({
          item,
          rank: bytesToHex(sha256(utf8ToBytes(`${spec.seed}|${item.journalNo}|${item.account}`))),
        }))
        .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
      const picked = ranked.slice(0, spec.size).map(({ item }) => item);
      return ok(result(spec, { seed: spec.seed, size: spec.size }, picked.map(once), true));
    }
    case 'systematic': {
      if (!positiveInt(spec.step)) return invalid('systematic', 'step');
      if (!positiveInt(spec.start) || spec.start > spec.step || spec.start > items.length) {
        return invalid('systematic', 'start');
      }
      const picked = items.filter(
        (item) => item.position >= spec.start && (item.position - spec.start) % spec.step === 0,
      );
      return ok(result(spec, { step: spec.step, start: spec.start }, picked.map(once), true));
    }
    case 'mus':
      return mus(population, spec);
    case 'threshold': {
      if (!positiveInt(spec.thresholdGr)) return invalid('threshold', 'thresholdGr');
      // Decyzja właściciela (PR #35): próg według kwoty ze znakiem; pozycje ujemne są wymienione w `excluded`.
      const picked = items.filter((item) => item.amount >= spec.thresholdGr);
      const excluded = items
        .filter((item) => item.amount < 0)
        .map((item): ExcludedItem => ({ key: item.key, amount: item.amount, reason: 'negative' }));
      return ok({
        ...result(spec, { thresholdGr: spec.thresholdGr }, picked.map(once), false),
        excluded,
        totals: {
          negativeCount: excluded.length,
          negativeSumGr: addGr(...excluded.map((item) => item.amount)),
        },
      });
    }
    case 'characteristics': {
      const badField = invalidRuleField(spec.rule);
      if (badField !== null) return invalid('characteristics', badField);
      const match = ruleMatcher(spec.rule);
      if (match === null) return invalid('characteristics', 'rule');
      return ok(result(spec, { rule: spec.rule }, items.filter(match).map(once), false));
    }
    case 'custom':
      return custom(population, spec);
  }
}

function mus(
  population: Population,
  spec: Extract<SampleMethod, { method: 'mus' }>,
): Result<MethodSample, SampleError> {
  const { intervalGr, startGr } = spec;
  if (!positiveInt(intervalGr)) return invalid('mus', 'intervalGr');
  if (!positiveInt(startGr) || startGr > intervalGr) return invalid('mus', 'startGr');
  /** Liczba punktów `start + k·interwał` nie większych niż `x`. */
  const pointsUpTo = (x: number): number => (x < startGr ? 0 : Math.floor((x - startGr) / intervalGr) + 1);
  const picked: SampledItem[] = [];
  const excluded: ExcludedItem[] = [];
  let cumulative = 0;
  for (const item of population.items) {
    if (item.amount <= 0) {
      excluded.push({
        key: item.key,
        amount: item.amount,
        reason: item.amount < 0 ? 'negative' : 'zero',
      });
      continue;
    }
    const before = cumulative;
    cumulative = Number(item.amount) + before;
    if (!Number.isSafeInteger(cumulative)) throw new RangeError('Suma narastająca MUS poza bezpiecznym zakresem');
    const hits = pointsUpTo(cumulative) - pointsUpTo(before);
    if (hits > 0) picked.push({ key: item.key, hits });
  }
  const totals = { positiveSumGr: cumulative, hits: pointsUpTo(cumulative) };
  return ok({
    ...result(spec, { intervalGr, startGr }, picked, true),
    excluded,
    totals,
  });
}

function custom(
  population: Population,
  spec: Extract<SampleMethod, { method: 'custom' }>,
): Result<MethodSample, SampleError> {
  if (spec.name.trim() === '') return invalid('custom', 'name');
  if (spec.justification.trim() === '') return invalid('custom', 'justification');
  if ((spec.rule === undefined) === (spec.list === undefined)) return invalid('custom', 'rule');
  const parameters = { name: spec.name, justification: spec.justification };
  if (spec.rule !== undefined) {
    const badField = invalidRuleField(spec.rule);
    if (badField !== null) return invalid('custom', badField);
    const match = ruleMatcher(spec.rule);
    if (match === null) return invalid('custom', 'rule');
    return ok(result(spec, { ...parameters, rule: spec.rule }, population.items.filter(match).map(once), false));
  }
  const values = (spec.list ?? []).map((value) => value.trim()).filter((value) => value !== '');
  if (values.length === 0) return invalid('custom', 'list');
  const wanted = new Set(values);
  const found = new Set<string>();
  const picked = population.items.filter((item) => {
    const hit = [item.key, item.journalNo].filter((value) => wanted.has(value));
    hit.forEach((value) => found.add(value));
    return hit.length > 0;
  });
  const unknown = [...wanted].filter((value) => !found.has(value));
  if (unknown.length > 0) return err({ code: 'unknown-items', method: 'custom', values: unknown });
  return ok(result(spec, { ...parameters, list: values }, picked.map(once), false));
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Pole reguły z niepoprawną wartością (np. `rule.periodFrom` spoza formatu `RRRR-MM-DD`) albo `null`. */
function invalidRuleField(rule: SelectionRule): string | null {
  for (const field of ['periodFrom', 'periodTo'] as const) {
    const value: string | undefined = rule[field];
    if (value !== undefined && !(ISO_DATE.test(value) && parseDate(value).ok)) return `rule.${field}`;
  }
  return null;
}

/** Zwraca funkcję sprawdzającą regułę; `null`, gdy reguła nie ma żadnego warunku. */
function ruleMatcher(rule: SelectionRule): ((item: PopulationItem) => boolean) | null {
  const conditions: ((item: PopulationItem) => boolean)[] = [];
  const lower = (text: string): string => text.toLocaleLowerCase('pl');
  if (rule.accounts !== undefined && rule.accounts.length > 0) {
    const accounts = new Set(rule.accounts);
    conditions.push((item) => accounts.has(item.account));
  }
  if (rule.counterparty !== undefined && rule.counterparty.trim() !== '') {
    const needle = rule.counterparty.trim();
    conditions.push(
      (item) => item.counterpartyTaxId === needle || lower(item.counterparty ?? '').includes(lower(needle)),
    );
  }
  const { periodFrom, periodTo, minAmountGr, maxAmountGr } = rule;
  if (periodFrom !== undefined) conditions.push((item) => item.bookingDate >= periodFrom);
  if (periodTo !== undefined) conditions.push((item) => item.bookingDate <= periodTo);
  if (minAmountGr !== undefined) conditions.push((item) => item.amount >= minAmountGr);
  if (maxAmountGr !== undefined) conditions.push((item) => item.amount <= maxAmountGr);
  if (rule.descriptionContains !== undefined && rule.descriptionContains.trim() !== '') {
    const word = lower(rule.descriptionContains.trim());
    conditions.push((item) => lower(item.description).includes(word));
  }
  if (rule.documentKinds !== undefined && rule.documentKinds.length > 0) {
    const kinds = new Set(rule.documentKinds);
    conditions.push((item) => item.documentKind !== null && kinds.has(item.documentKind));
  }
  return conditions.length === 0 ? null : (item) => conditions.every((condition) => condition(item));
}

const once = (item: PopulationItem): SampledItem => ({
  key: item.key,
  hits: 1,
});

function result(
  spec: SampleMethod,
  parameters: Record<string, unknown>,
  items: readonly SampledItem[],
  projectable: boolean,
): MethodSample {
  return {
    method: spec.method,
    parameters,
    algorithmVersion: SAMPLING_ALGORITHM_VERSIONS[spec.method],
    selectedKeys: items.map((item) => item.key),
    items,
    excluded: [],
    projectable,
    totals: {},
  };
}
