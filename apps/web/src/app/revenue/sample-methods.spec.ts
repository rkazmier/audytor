import { TestBed } from '@angular/core/testing';
import { addGr, toGr, type IsoDate, type Population, type PopulationItem, type SampleMethod } from '@audytor/engine';
import { ENGINE_WORKER_FACTORY } from '../engine/engine-client';
import { sampleResponse } from '../engine/ledger-import';
import { SampleMethods } from './sample-methods';

/** Fikcyjny zbiór czterech pozycji; dobór liczy prawdziwy silnik tak jak Worker. */
const item = (position: number, journalNo: string, account: string, amount: number, counterparty: string, description: string): PopulationItem => ({
  key: `${journalNo}|${account}`,
  journalNo,
  account,
  amount: toGr(amount),
  position,
  documentNo: `FV/${position}`,
  documentKind: 'FV',
  bookingDate: `2026-0${position}-10` as IsoDate,
  counterparty,
  counterpartyTaxId: null,
  description,
});
const items = [
  item(1, '1/SP/01/2026', '700-1', 20_000_000, 'Alfa sp. z o.o.', 'Sprzedaż towarów'),
  item(2, '2/SP/02/2026', '700-1', 5_000_000, 'Beta S.A.', 'Korekta roczna'),
  item(3, '3/SP/03/2026', '730-1', 16_000_000, 'Alfa sp. z o.o.', 'Usługa'),
  item(4, '4/SP/04/2026', '730-1', -500_000, 'Gamma', 'Zwrot'),
];

class FakeWorker extends EventTarget {
  readonly sent: { methods: SampleMethod[] }[] = [];
  postMessage(data: { id: number; accounts: string[]; methods: SampleMethod[] }): void {
    this.sent.push(data);
    const chosen = items.filter((i) => data.accounts.includes(i.account));
    const population = { accounts: data.accounts, accountsWithoutItems: [], items: chosen, entryCount: chosen.length, sum: addGr(...chosen.map((i) => i.amount)) } as Population;
    const response = sampleResponse({ type: 'select-sample', ...data }, population);
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: response })));
  }
}

async function render() {
  const worker = new FakeWorker();
  TestBed.configureTestingModule({
    imports: [SampleMethods],
    providers: [{ provide: ENGINE_WORKER_FACTORY, useValue: () => worker as unknown as Worker }],
  });
  const fixture = TestBed.createComponent(SampleMethods);
  fixture.componentRef.setInput('accounts', ['700-1', '730-1']);
  await fixture.whenStable();
  const page = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  const choose = async (selector: string, value: string, event = 'input') => {
    const field = page.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
    field.value = value;
    field.dispatchEvent(new Event(event));
    await settle();
  };
  const method = (value: string) => choose('#sample-method', value, 'change');
  const add = async () => {
    page.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await settle();
  };
  return { page, worker, fixture, settle, choose, method, add };
}

const text = (page: HTMLElement) => (page.textContent ?? '').replace(/\s+/g, ' ');
const rows = (page: HTMLElement) =>
  [...page.querySelectorAll('.preview tbody tr')].map((r) => [...r.children].map((c) => (c.textContent ?? '').replace(/\s+/g, ' ').trim()).join(' | '));

describe('SampleMethods', () => {
  it('starts with an empty sample and shows a hint', async () => {
    const { page } = await render();
    expect(text(page)).toContain('Próba jest pusta.');
    expect(page.querySelector('.preview')).toBeNull();
  });

  it('AC-16: a custom method requires a name and a justification', async () => {
    const { page, method, choose, add } = await render();
    await method('custom');
    await choose('input[value="list"]', 'list', 'change');
    await choose('#sample-list', '2/SP/02/2026');
    await add();
    expect(text(page)).toContain('Wpisz nazwę metody.');
    expect(document.activeElement?.id).toBe('sample-name');
    await choose('#sample-name', 'Korekty');
    await add();
    expect(text(page)).toContain('Wpisz uzasadnienie metody.');
    expect(page.querySelector('.preview')).toBeNull();
    await choose('#sample-justification', 'Ryzyko korekt na koniec roku.');
    await add();
    expect(rows(page)).toEqual(['1 | 2/SP/02/2026 | 700-1 | 2026-02-10 | FV/2 | 50 000,00 zł | 1. Metoda własna „Korekty”']);
    expect(page.querySelector('.quote')?.textContent).toContain('Ryzyko korekt na koniec roku.');
  });

  it('AC-16: a rule selects by counterparty and amount; an unknown pasted item is named', async () => {
    const { page, method, choose, add } = await render();
    await method('characteristics');
    await add();
    expect(text(page)).toContain('Wypełnij co najmniej jeden warunek reguły.');
    await choose('#sample-rule-counterparty', 'alfa');
    await choose('#sample-rule-minAmountGr', '170 000,00');
    await add();
    expect(rows(page).map((r) => r.split(' | ')[1])).toEqual(['1/SP/01/2026']);
    expect(text(page)).toContain('kontrahent: „alfa”; kwota od 170 000,00 zł');
    await method('custom');
    await choose('#sample-name', 'Lista');
    await choose('#sample-justification', 'Wskazane przez zarząd.');
    await choose('input[value="list"]', 'list', 'change');
    await choose('#sample-list', '9/SP/09/2026');
    await add();
    expect(text(page)).toContain('Tych pozycji nie ma w zbiorze: 9/SP/09/2026.');
  });

  it('AC-17: combined methods test an item once and keep every reason, the parameters and the algorithm version', async () => {
    const { page, worker, method, choose, add } = await render();
    await choose('#sample-intervalGr', '100 000,00');
    await choose('#sample-startGr', '37 000,00');
    await add();
    await method('threshold');
    await choose('#sample-thresholdGr', '150 000,00');
    await add();
    expect(worker.sent.at(-1)?.methods).toEqual([
      { method: 'mus', intervalGr: 10_000_000, startGr: 3_700_000 },
      { method: 'threshold', thresholdGr: 15_000_000 },
    ]);
    expect(rows(page).map((r) => r.split(' | ').at(-1))).toEqual([
      '1. Dobór według wartości (MUS) (2 trafienia); 2. Dobór od progu',
      '1. Dobór według wartości (MUS)',
      '1. Dobór według wartości (MUS); 2. Dobór od progu',
    ]);
    expect(text(page)).toContain('Algorytm: mus/1.');
    expect(text(page)).toContain('Algorytm: threshold/1.');
    expect(text(page)).toContain('Poza metodą: 1 pozycja z kwotą ujemną lub zerową, razem -5 000,00 zł.');
    expect(text(page)).toContain('Próba: 3 pozycje z 4 w zbiorze, razem 410 000,00 zł.');
  });

  it('AC-18: purposive methods are marked „nie przenosić na cały zbiór”; removing them clears the mark', async () => {
    const { page, method, choose, add, settle } = await render();
    await choose('#sample-intervalGr', '100 000,00');
    await choose('#sample-startGr', '37 000,00');
    await add();
    expect(text(page)).not.toContain('przenosić na cały zbiór');
    await method('characteristics');
    await choose('#sample-rule-descriptionContains', 'korekta');
    await add();
    expect(page.querySelectorAll('.methods .status-not-checked')).toHaveLength(1);
    expect(text(page)).toContain('Próba zawiera metody oznaczone „nie przenosić na cały zbiór”.');
    page.querySelector<HTMLButtonElement>('button[aria-label="Usuń metodę 2"]')!.click();
    await settle();
    expect(text(page)).not.toContain('przenosić na cały zbiór');
  });

  it('a wrong parameter keeps the previous sample and points at the field', async () => {
    const { page, choose, add } = await render();
    await choose('#sample-intervalGr', '100 000,00');
    await choose('#sample-startGr', '200 000,00');
    await add();
    expect(text(page)).toContain('Wpisz kwotę większą od 0,00 i nie większą niż interwał.');
    expect(document.activeElement?.id).toBe('sample-startGr');
    expect(page.querySelector('.preview')).toBeNull();
  });

  it('new accounts clear the sample chosen from the previous population', async () => {
    const { page, fixture, choose, add } = await render();
    await choose('#sample-intervalGr', '100 000,00');
    await choose('#sample-startGr', '37 000,00');
    await add();
    expect(page.querySelector('.preview')).not.toBeNull();
    fixture.componentRef.setInput('accounts', ['700-1']);
    await fixture.whenStable();
    expect(page.querySelector('.preview')).toBeNull();
    expect(text(page)).toContain('Próba jest pusta.');
  });
});
