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
  it('shows the Polish start page', async () => {
    const page = await render();
    expect(page.querySelector('h1')?.textContent).toContain('Test przychodów');
    expect(page.textContent).toContain('Nie ma jeszcze żadnego zlecenia');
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
