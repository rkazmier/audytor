import { TestBed } from '@angular/core/testing';
import { reconcileStatement, toGr, type Gr, type Population } from '@audytor/engine';
import { ENGINE_WORKER_FACTORY } from '../engine/engine-client';
import type { LedgerResponse, LedgerSummary } from '../engine/ledger-import';
import { RevenueStep } from './revenue-step';

/** Sumy kont z AC-57 (SPEC-001): 700-1 i 730-1 razem 7 236 646,34 zł. */
const sums: Record<string, number> = { '700-1': 362_179_680, '730-1': 361_484_954 };

/** Atrapa Workera: zbiór z jednej pozycji na konto, zgodność liczy silnik. */
class FakeWorker extends EventTarget {
  readonly sent: { type: string; id: number; accounts: string[]; statementAmount: Gr | null }[] = [];
  /** `hold`: bez odpowiedzi (liczenie trwa); `fail`: błąd Workera. */
  mode: 'reply' | 'hold' | 'fail' = 'reply';
  postMessage(data: (typeof this.sent)[number]): void {
    this.sent.push(data);
    if (this.mode === 'hold') return;
    if (this.mode === 'fail') {
      queueMicrotask(() => this.dispatchEvent(new Event('error')));
      return;
    }
    const items = data.accounts.map((account) => ({ account, amount: toGr(sums[account] ?? 0) }));
    const population = { accounts: data.accounts, items } as unknown as Population;
    const revenue = { itemCount: items.length, entryCount: items.length, sum: toGr(0), reconciliation: reconcileStatement(population, data.statementAmount) };
    const response: LedgerResponse = { type: 'revenue-reconciled', id: data.id, revenue };
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: response })));
  }
}

const ledger = {
  accounts: [
    { account: '201-1', turnoverDebit: 100, turnoverCredit: 0 },
    { account: '700-1', turnoverDebit: 0, turnoverCredit: sums['700-1'] },
    { account: '730-1', turnoverDebit: 0, turnoverCredit: sums['730-1'] },
  ],
  accountsSource: 'zois',
} as unknown as LedgerSummary;

async function render() {
  const worker = new FakeWorker();
  TestBed.configureTestingModule({
    imports: [RevenueStep],
    providers: [{ provide: ENGINE_WORKER_FACTORY, useValue: () => worker as unknown as Worker }],
  });
  const fixture = TestBed.createComponent(RevenueStep);
  fixture.componentRef.setInput('ledger', ledger);
  fixture.componentRef.setInput('auditor', 'Anna Przykładowa');
  await fixture.whenStable();
  const page = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  const check = async (account: string) => {
    page.querySelector<HTMLInputElement>(`#account-${account}`)!.click();
    await settle();
  };
  const type = async (selector: string, value: string, event = 'change') => {
    const field = page.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    field.value = value;
    field.dispatchEvent(new Event(event));
    await settle();
  };
  const press = async (text: string) => {
    [...page.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!.click();
    await settle();
  };
  return { page, worker, check, type, press, settle, fixture, component: fixture.componentInstance };
}

const text = (page: HTMLElement) => (page.textContent ?? '').replace(/\s+/g, ' ');
/** Wiersze tabeli zgodności: komórki rozdzielone „ | ”. */
const rows = (page: HTMLElement) =>
  [...page.querySelectorAll('.reconciliation tbody tr')].map((r) =>
    [...r.children].map((c) => (c.textContent ?? '').replace(/\s+/g, ' ').trim()).join(' | '),
  );

describe('RevenueStep', () => {
  it('AC-12: lists the accounts and selects none until the auditor chooses them', async () => {
    const { page, worker, check } = await render();
    expect([...page.querySelectorAll('.accounts tbody th label')].map((l) => l.textContent?.trim())).toEqual(['201-1', '700-1', '730-1']);
    expect(page.querySelectorAll('input[type="checkbox"]:checked')).toHaveLength(0);
    expect(text(page)).toContain('Nie wybrano kont.');
    await check('730-1');
    await check('700-1');
    expect(worker.sent.at(-1)?.accounts).toEqual(['700-1', '730-1']);
  });

  it('shows that the population is being calculated until the worker answers', async () => {
    const { page, worker, check } = await render();
    worker.mode = 'hold';
    await check('700-1');
    expect(text(page)).toContain('Liczenie zbioru dla wybranych kont…');
    expect(page.querySelector('.reconciliation')).toBeNull();
  });

  it('shows the worker error with advice when the population cannot be calculated', async () => {
    const { page, worker, check } = await render();
    worker.mode = 'fail';
    await check('700-1');
    expect(text(page)).toContain('Silnik nie policzył zbioru. Wczytaj księgi ponownie w kroku „Księgi”.');
    expect(text(page)).not.toContain('Liczenie zbioru');
  });

  it.each(['hold', 'fail'] as const)('AC-56: hides the result for the previous accounts while the worker is in %s mode', async (mode) => {
    const { page, worker, check, type } = await render();
    await check('700-1');
    await check('730-1');
    await type('#statement-amount', '7 236 646,34');
    expect(text(page)).toContain('Zaliczone');
    worker.mode = mode;
    await check('730-1');
    expect(page.querySelector('.reconciliation')).toBeNull();
    expect(text(page)).not.toContain('Zaliczone');
    expect(page.querySelector('#statement-justification')).toBeNull();
    worker.mode = 'reply';
    await check('730-1');
    expect(text(page)).toContain('Zaliczone');
  });

  it('AC-56: shows every account sum, the total and a zero difference as passed', async () => {
    const { page, check, type } = await render();
    await check('700-1');
    await check('730-1');
    await type('#statement-amount', '7 236 646,34');
    expect(rows(page)).toEqual([
      '700-1 | 1 | 3 621 796,80 zł',
      '730-1 | 1 | 3 614 849,54 zł',
      'Razem wybrane konta | 7 236 646,34 zł',
      'Sprawozdanie | 7 236 646,34 zł',
      'Różnica (sprawozdanie minus konta) | 0,00 zł',
    ]);
    expect(text(page)).toContain('Zaliczone: wybrane konta składają się');
    expect(page.querySelector('#statement-justification')).toBeNull();
  });

  it('AC-58: only 700-1 shows the difference, fails and needs a justified decision', async () => {
    const { page, check, type, press } = await render();
    await check('700-1');
    await type('#statement-amount', '7 236 646,34');
    expect(rows(page).at(-1)).toBe('Różnica (sprawozdanie minus konta) | 3 614 849,54 zł');
    expect(text(page)).toContain('Niezaliczone');
    await press('Zatwierdź decyzję');
    expect(text(page)).toContain('Wpisz uzasadnienie.');
    expect(document.activeElement?.id).toBe('statement-justification');
    await type('#statement-justification', 'Konto 730-1 badane osobno.', 'input');
    await press('Zatwierdź decyzję');
    expect(text(page)).toContain('Decyzja zatwierdzona: Anna Przykładowa');
    expect(page.querySelector('.quote')?.textContent).toBe('Konto 730-1 badane osobno.');
    // AC-60: nowy wynik unieważnia decyzję.
    await type('#statement-amount', '3 621 796,81');
    expect(rows(page).at(-1)).toBe('Różnica (sprawozdanie minus konta) | 0,01 zł');
    expect(page.querySelector('#statement-justification')).not.toBeNull();
  });

  it('AC-59: without the statement amount the result is not checked and needs a decision', async () => {
    const { page, worker, check, type } = await render();
    await check('700-1');
    expect(worker.sent.at(-1)?.statementAmount).toBeNull();
    expect(text(page)).toContain('Niesprawdzone: nie wpisano kwoty');
    expect(rows(page).slice(-2)).toEqual(['Sprawozdanie | nie wpisano', 'Różnica (sprawozdanie minus konta) | nie wpisano']);
    expect(page.querySelector('#statement-justification')).not.toBeNull();
    const sent = worker.sent.length;
    await type('#statement-amount', 'abc');
    expect(text(page)).toContain('Nieczytelna kwota.');
    expect(worker.sent).toHaveLength(sent);
  });

  it('AC-56: an unreadable amount hides the result computed for the previous amount', async () => {
    const { page, worker, check, type } = await render();
    await check('700-1');
    await check('730-1');
    await type('#statement-amount', '7 236 646,34');
    expect(text(page)).toContain('Zaliczone');
    await type('#statement-amount', 'x');
    expect(text(page)).toContain('Nieczytelna kwota.');
    expect(text(page)).not.toContain('Zaliczone');
    expect(page.querySelector('.reconciliation')).toBeNull();
    expect(page.querySelector('#statement-justification')).toBeNull();
    // Zmiana kont przy nieczytelnej kwocie odświeża zbiór, ale nie pokazuje zgodności.
    await check('730-1');
    expect(worker.sent.at(-1)).toMatchObject({ accounts: ['700-1'], statementAmount: null });
    expect(page.querySelector('.reconciliation')).toBeNull();
    await type('#statement-amount', '3 621 796,80');
    expect(rows(page).at(-1)).toBe('Różnica (sprawozdanie minus konta) | 0,00 zł');
  });

  it('AC-60: new ledgers clear the accounts, the amount and the reconciliation history', async () => {
    const { page, check, type, press, settle, fixture } = await render();
    await check('700-1');
    await type('#statement-amount', '7 236 646,34');
    await type('#statement-justification', 'Konto 730-1 badane osobno.', 'input');
    await press('Zatwierdź decyzję');
    expect(text(page)).toContain('Decyzja zatwierdzona');
    fixture.componentRef.setInput('ledger', { ...ledger });
    await settle();
    expect(page.querySelector<HTMLInputElement>('#statement-amount')!.value).toBe('');
    expect(page.querySelectorAll('input[type="checkbox"]:checked')).toHaveLength(0);
    expect(page.querySelector('.reconciliation')).toBeNull();
    await check('700-1');
    expect(text(page)).toContain('Niesprawdzone: nie wpisano kwoty');
    expect(text(page)).not.toContain('Decyzja zatwierdzona');
  });

  it('keeps the three thresholds typed by the auditor and rejects unreadable amounts', async () => {
    const { page, type, press, component } = await render();
    await type('#threshold-overallMateriality', '200 000,00', 'input');
    await type('#threshold-performanceMateriality', 'x', 'input');
    await press('Zapisz progi');
    expect(document.activeElement?.id).toBe('threshold-performanceMateriality');
    expect(page.querySelectorAll('.thresholds .field-error')).toHaveLength(2);
    await type('#threshold-performanceMateriality', '150 000,00', 'input');
    await type('#threshold-clearlyTrivialThreshold', '5 000,00', 'input');
    await press('Zapisz progi');
    expect(component.thresholds()).toEqual({ overallMateriality: 20_000_000, performanceMateriality: 15_000_000, clearlyTrivialThreshold: 500_000 });
    expect(text(page)).toContain('Progi zapisane. Istotność ogólna: 200 000,00 zł');
  });
});
