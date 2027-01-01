import type { IsoDate } from '../core/date';
import { addGr, toGr, type Gr } from '../core/money';
import type { JournalEntry, RevenueLine } from '../core/types';

/** Pozycja zbioru: wiersz przychodu z danymi zapisu potrzebnymi do doboru według cech. */
export interface PopulationItem extends RevenueLine {
  /** Numer kolejny w zbiorze, od 1; według kolejności zapisów w księgach. */
  readonly position: number;
  readonly documentNo: string;
  readonly documentKind: string | null;
  readonly bookingDate: IsoDate;
  readonly counterparty: string | null;
  readonly counterpartyTaxId: string | null;
  readonly description: string;
}

/** Zbiór (`Population`): wszystkie pozycje przychodu z wybranych kont (AC-12). */
export interface Population {
  readonly accounts: readonly string[];
  /** Wybrane konta, na których w księgach nie ma żadnej pozycji (ostrzeżenie zamiast cichego pustego zbioru). */
  readonly accountsWithoutItems: readonly string[];
  readonly items: readonly PopulationItem[];
  readonly entryCount: number;
  readonly sum: Gr;
}

/**
 * Buduje zbiór z wybranych kont. Kwota pozycji to Ma minus Wn na danym koncie w zapisie;
 * kilka wierszy jednego zapisu na tym samym koncie daje jedną pozycję (klucz `nr zapisu|konto`).
 */
export function buildPopulation(entries: readonly JournalEntry[], accounts: readonly string[]): Population {
  const selected = new Set(accounts);
  const items: PopulationItem[] = [];
  let entryCount = 0;
  for (const entry of entries) {
    const amounts = new Map<string, Gr>();
    for (const line of entry.lines) {
      if (!selected.has(line.account)) continue;
      const amount = toGr(line.credit - line.debit);
      amounts.set(line.account, addGr(amounts.get(line.account) ?? toGr(0), amount));
    }
    if (amounts.size > 0) entryCount += 1;
    for (const [account, amount] of amounts) {
      items.push({
        key: `${entry.journalNo}|${account}`,
        journalNo: entry.journalNo,
        account,
        amount,
        position: items.length + 1,
        documentNo: entry.documentNo,
        documentKind: entry.documentKind,
        bookingDate: entry.bookingDate,
        counterparty: entry.counterparty,
        counterpartyTaxId: entry.counterpartyTaxId,
        description: entry.description,
      });
    }
  }
  const used = new Set(items.map((item) => item.account));
  return {
    accounts: [...accounts],
    accountsWithoutItems: [...selected].filter((account) => !used.has(account)),
    items,
    entryCount,
    sum: addGr(...items.map((item) => item.amount)),
  };
}
