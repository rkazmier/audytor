import { TestBed } from '@angular/core/testing';
import { handleRequest } from '@audytor/engine';
import { App } from './app';
import { ENGINE_WORKER_FACTORY } from './engine/engine-client';

/** Atrapa Workera: przekazuje komunikat do prawdziwego silnika w tym samym wątku. */
class InlineEngineWorker extends EventTarget {
  constructor(private readonly fail = false) {
    super();
  }
  postMessage(data: unknown): void {
    queueMicrotask(() => {
      if (this.fail) this.dispatchEvent(new Event('error'));
      else this.dispatchEvent(new MessageEvent('message', { data: handleRequest(data) }));
    });
  }
}

async function render(fail = false): Promise<HTMLElement> {
  TestBed.configureTestingModule({
    imports: [App],
    providers: [{ provide: ENGINE_WORKER_FACTORY, useValue: () => new InlineEngineWorker(fail) as unknown as Worker }],
  });
  const fixture = TestBed.createComponent(App);
  await fixture.whenStable();
  return fixture.nativeElement as HTMLElement;
}

describe('App', () => {
  it('shows the Polish start page with an empty order', async () => {
    const page = await render();
    expect(page.querySelector('h1')?.textContent).toContain('Nowe zlecenie');
    expect(page.textContent).toContain('Nie ma jeszcze zlecenia');
  });

  it('requires the order data before the ledger step', async () => {
    const page = await render();
    const submit = page.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    submit.click();
    await vi.waitFor(() => expect(page.querySelectorAll('.field-error')).toHaveLength(5));
    expect(page.querySelector('app-ledger-step')).toBeNull();

    const values = { entityName: 'Przykład sp. z o.o.', periodStart: '2026-01-01', periodEnd: '2026-12-31', ksbVersion: 'KSB 2024', auditor: 'Anna Przykładowa' };
    for (const [key, value] of Object.entries(values)) {
      const input = page.querySelector<HTMLInputElement>(`#order-${key}`)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    }
    submit.click();
    await vi.waitFor(() => expect(page.querySelector('app-ledger-step')?.hasAttribute('hidden')).toBe(false));
    expect(page.querySelector('header')?.textContent).toContain('Przykład sp. z o.o., 2026-01-01 – 2026-12-31');
  });

  it('pings the engine through the worker and shows its version', async () => {
    const page = await render();
    await vi.waitFor(() =>
      expect(page.querySelector('[role="status"]')?.textContent?.trim()).toBe('Silnik gotowy, wersja 0.1.0.'),
    );
  });

  it('shows an error with advice when the worker fails', async () => {
    const page = await render(true);
    await vi.waitFor(() => expect(page.querySelector('[role="status"]')?.textContent).toContain('Odśwież stronę'));
  });
});
