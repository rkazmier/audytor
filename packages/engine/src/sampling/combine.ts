import { err, ok, type Result } from '../core/result';
import type { Population } from './population';
import {
  selectSample,
  type MethodSample,
  type SampleError,
  type SampleMethod,
  type SampleMethodName,
} from './sampling';

/** Powód wyboru pozycji: która metoda (numer w `methods`) ją wybrała i ile razy trafiła. */
export interface SelectionReason {
  readonly methodIndex: number;
  readonly method: SampleMethodName;
  readonly hits: number;
}

/** Pozycja próby: testowana raz, z wszystkimi powodami wyboru (AC-17). */
export interface CombinedItem {
  readonly key: string;
  readonly reasons: readonly SelectionReason[];
}

/** Zapis próby: parametry i wersja algorytmu każdej metody oraz pozycje bez powtórzeń. */
export interface CombinedSample {
  readonly accounts: readonly string[];
  /** Wybrane konta bez żadnej pozycji w księgach — pokazane, żeby pusty zbiór nie przeszedł bez komunikatu. */
  readonly accountsWithoutItems: readonly string[];
  readonly populationCount: number;
  readonly populationSumGr: number;
  readonly methods: readonly MethodSample[];
  /** Pozycje w kolejności zbioru. */
  readonly items: readonly CombinedItem[];
  /** `false`, gdy którakolwiek metoda jest doborem celowym lub własnym: „nie przenosić na cały zbiór” (AC-18). */
  readonly projectable: boolean;
}

export type CombineError =
  | (SampleError & { readonly methodIndex: number })
  | { readonly code: 'no-methods' };

/** Łączy kilka metod doboru (AC-17). Pusta lista metod i pierwszy błąd parametrów przerywają dobór. */
export function combineSamples(
  population: Population,
  specs: readonly SampleMethod[],
): Result<CombinedSample, CombineError> {
  if (specs.length === 0) return err({ code: 'no-methods' });
  const methods: MethodSample[] = [];
  for (const [methodIndex, spec] of specs.entries()) {
    const sample = selectSample(population, spec);
    if (!sample.ok) return { ok: false, error: { ...sample.error, methodIndex } };
    methods.push(sample.value);
  }
  const reasons = new Map<string, SelectionReason[]>();
  methods.forEach((sample, methodIndex) => {
    for (const item of sample.items) {
      const list = reasons.get(item.key) ?? [];
      list.push({ methodIndex, method: sample.method, hits: item.hits });
      reasons.set(item.key, list);
    }
  });
  const items = population.items.flatMap((item) => {
    const list = reasons.get(item.key);
    return list === undefined ? [] : [{ key: item.key, reasons: list }];
  });
  return ok({
    accounts: population.accounts,
    accountsWithoutItems: population.accountsWithoutItems,
    populationCount: population.items.length,
    populationSumGr: population.sum,
    methods,
    items,
    projectable: methods.every((sample) => sample.projectable),
  });
}
