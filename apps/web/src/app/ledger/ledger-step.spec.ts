import { TestBed } from '@angular/core/testing';
import { toGr, type IsoDate, type LedgerCheck, type LedgerControlReport } from '@audytor/engine';
import { ENGINE_WORKER_FACTORY } from '../engine/engine-client';
import type { LedgerResponse, LedgerSummary } from '../engine/ledger-import';
import { LedgerStep } from './ledger-step';

const passed = (id: LedgerCheck['id']): LedgerCheck => ({ id, result: 'passed', notCheckedReason: null, findings: [] });

/** Wynik kontroli `JPK_KR_2026_niekompletny.xml` (liczby z `test-data/expected/control.json`). */
const incomplete: LedgerControlReport = {
  checks: [
    {
      id: 'line-count',
      result: 'failed',
      notCheckedReason: null,
      findings: [{ code: 'count-mismatch', journalNo: null, account: null, expected: 585, actual: 584, differenceGr: null }],
    },
    {
      id: 'credit-sum',
      result: 'failed',
      notCheckedReason: null,
      findings: [
        { code: 'sum-mismatch', journalNo: null, account: null, expected: 1642634712, actual: 1640329269, differenceGr: toGr(2305443) },
        { code: 'unbalanced', journalNo: '1/SP/07/2026', account: null, expected: 2305443, actual: 0, differenceGr: toGr(2305443) },
      ],
    },
    {
      id: 'account-turnover',
      result: 'failed',
      notCheckedReason: null,
      findings: [{ code: 'turnover-credit', journalNo: null, account: '730-1', expected: 100, actual: 0, differenceGr: toGr(100) }],
    },
  ],
  result: 'failed',
  journalNos: ['1/SP/07/2026'],
  accounts: ['730-1'],
};

const notChecked: LedgerControlReport = {
  checks: [passed('line-count'), { id: 'number-gaps', result: 'not-checked', notCheckedReason: 'unknown-numbering', findings: [] }],
  result: 'not-checked',
  journalNos: [],
  accounts: [],
};

const periodMismatch: LedgerControlReport = {
  checks: [
    passed('booking-period'),
    {
      id: 'file-period',
      result: 'failed',
      notCheckedReason: null,
      findings: [
        {
          code: 'period-mismatch',
          journalNo: null,
          account: null,
          expected: null,
          actual: null,
          differenceGr: null,
          period: {
            engagement: { start: '2025-01-01' as IsoDate, end: '2025-12-31' as IsoDate },
            file: { start: '2026-01-01' as IsoDate, end: '2026-12-31' as IsoDate },
            differing: ['start', 'end'],
            evidence: [],
          },
        },
      ],
    },
  ],
  result: 'failed',
  journalNos: [],
  accounts: [],
};

function summary(report: LedgerControlReport): LedgerSummary {
  return {
    source: { name: 'JPK.xml', sha256: 'a'.repeat(64), kind: 'jpk-kr' },
    header: { systemCode: 'JPK_KR (1)', schemaVersion: '1-0', periodStart: '2026-01-01' as IsoDate, periodEnd: '2026-12-31' as IsoDate, currency: 'PLN', entityName: null, entityNip: null },
    entryCount: 226,
    lineRecords: 584,
    report,
    skippedRows: [],
    accounts: [],
    accountsSource: 'zois',
  };
}

type Final<T> = T extends { type: 'ledger-imported' | 'import-failed' } ? Omit<T, 'id'> : never;
type FinalResponse = Final<LedgerResponse>;

/** Atrapa Workera: zgłasza postęp, a odpowiedź wysyła dopiero po `finish`. */
class FakeWorker extends EventTarget {
  readonly sent: { type: string; id: number }[] = [];
  postMessage(data: { type: string; id: number }): void {
    this.sent.push(data);
    if (data.type === 'import-ledger') this.emit({ type: 'import-progress', id: data.id, bytesRead: 512, totalBytes: 2048 });
  }
  /** Odpowiedź na ostatnie żądanie importu (po zmianie okresu zlecenia import jest powtarzany). */
  finish(response: FinalResponse): void {
    const last = this.sent.filter((m) => m.type !== 'abort-import').at(-1)!;
    this.emit({ ...response, id: last.id } as LedgerResponse);
  }
  private emit(data: LedgerResponse): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}

async function render() {
  const worker = new FakeWorker();
  TestBed.configureTestingModule({
    imports: [LedgerStep],
    providers: [{ provide: ENGINE_WORKER_FACTORY, useValue: () => worker as unknown as Worker }],
  });
  const fixture = TestBed.createComponent(LedgerStep);
  fixture.componentRef.setInput('auditor', 'Anna Przykładowa');
  fixture.componentRef.setInput('periodStart', '2026-01-01');
  fixture.componentRef.setInput('periodEnd', '2026-12-31');
  await fixture.whenStable();
  const page = fixture.nativeElement as HTMLElement;
  const picker = page.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(picker, 'files', { value: [{ name: 'JPK.xml', size: 2048 }] });
  picker.dispatchEvent(new Event('change'));
  await fixture.whenStable();
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  return { page, worker, settle, fixture };
}

const button = (page: HTMLElement, text: string) =>
  [...page.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!;

describe('LedgerStep', () => {
  it('AC-5: shows progress and aborts reading on request', async () => {
    const { page, worker, settle } = await render();
    expect(page.querySelector('progress')?.value).toBe(512);
    expect(page.textContent).toContain('Wczytywanie pliku „JPK.xml”');
    button(page, 'Przerwij').click();
    expect(worker.sent.at(-1)).toEqual({ type: 'abort-import', id: 1 });
    worker.finish({ type: 'import-failed', error: { code: 'aborted' } });
    await settle();
    expect(page.textContent).toContain('Wczytywanie przerwane');
  });

  it('AC-5: wrong format, wrong version and damaged XML have separate messages', async () => {
    const errors = [
      [{ code: 'wrong-format', detail: '' }, 'to nie jest JPK_KR ani JPK_KR_PD'],
      [{ code: 'unsupported-version', found: 'JPK_KR (1) 2-0' }, 'nieobsługiwaną wersję: JPK_KR (1) 2-0'],
      [{ code: 'malformed-xml', line: 7, column: 3, detail: '' }, 'uszkodzony: błąd XML w wierszu 7'],
    ] as const;
    for (const [error, text] of errors) {
      TestBed.resetTestingModule();
      const { page, worker, settle } = await render();
      worker.finish({ type: 'import-failed', error });
      await settle();
      expect(page.querySelector('[role="alert"]')?.textContent).toContain(text);
    }
  });

  it('AC-10: lists the problems with the entry, the account and the difference, and needs a justified decision', async () => {
    const { page, worker, settle } = await render();
    worker.finish({ type: 'ledger-imported', ledger: summary(incomplete) });
    await settle();
    const text = page.textContent ?? '';
    expect(text).toContain('Suma kontrolna: 585, w pliku: 584.');
    expect(text).toContain('różnica 23 054,43 zł');
    expect(text).toContain('Zapis 1/SP/07/2026');
    expect(text).toContain('Konto 730-1');
    expect(text).toContain('Dalsza praca wymaga Twojej decyzji z uzasadnieniem');

    button(page, 'Zatwierdź decyzję').click();
    await settle();
    expect(page.textContent).toContain('Wpisz uzasadnienie');
    expect(page.textContent).not.toContain('Decyzja zatwierdzona');

    const justification = page.querySelector('textarea')!;
    justification.value = 'Jednostka przesłała brakujący wiersz; różnica wyjaśniona.';
    justification.dispatchEvent(new Event('input'));
    button(page, 'Zatwierdź decyzję').click();
    await settle();
    expect(page.textContent).toContain('Decyzja zatwierdzona: Anna Przykładowa');
    expect(page.textContent).toContain('różnica wyjaśniona');
  });

  it('AC-11: a check that cannot run is "niesprawdzone", not passed, and also needs a decision', async () => {
    const { page, worker, settle } = await render();
    worker.finish({ type: 'ledger-imported', ledger: summary(notChecked) });
    await settle();
    const row = [...page.querySelectorAll('tbody tr')].find((r) => r.textContent?.includes('Luki w numeracji'))!;
    expect(row.textContent).toContain('Niesprawdzone');
    expect(row.textContent).toContain('Numery zapisów nie mają postaci „liczba/seria”.');
    expect(page.querySelector('textarea')).not.toBeNull();
  });

  it('AC-73: sends the engagement period, shows both periods and the mismatch as a point', async () => {
    const { page, worker, settle } = await render();
    expect(worker.sent[0]).toMatchObject({ type: 'import-ledger', period: { start: '2026-01-01', end: '2026-12-31' } });
    worker.finish({ type: 'ledger-imported', ledger: summary(periodMismatch) });
    await settle();
    const facts = page.querySelector('.facts')?.textContent ?? '';
    expect(facts).toContain('Okres w pliku');
    expect(facts).toContain('Okres zlecenia');
    const row = [...page.querySelectorAll('tbody tr')].find((r) => r.textContent?.includes('Okres pliku zgodny z okresem zlecenia'))!;
    expect(row.textContent).toContain('Błąd');
    expect(row.querySelector('li')?.textContent).toBe(
      'Okres zlecenia: 2025-01-01 – 2025-12-31.\nOkres w pliku: 2026-01-01 – 2026-12-31.\nRóżnią się obie daty.',
    );
    expect(page.querySelector('textarea')).not.toBeNull();
  });

  it('AC-75: a new engagement period reruns the control, voids the decision and keeps both in the history', async () => {
    const { page, worker, settle, fixture } = await render();
    worker.finish({ type: 'ledger-imported', ledger: summary(incomplete) });
    await settle();
    const justification = page.querySelector('textarea')!;
    justification.value = 'Różnica wyjaśniona przez jednostkę.';
    justification.dispatchEvent(new Event('input'));
    button(page, 'Zatwierdź decyzję').click();
    await settle();

    fixture.componentRef.setInput('periodStart', '2025-01-01');
    fixture.componentRef.setInput('periodEnd', '2025-12-31');
    await settle();
    expect(worker.sent.at(-1)).toMatchObject({ type: 'import-ledger', period: { start: '2025-01-01', end: '2025-12-31' } });
    worker.finish({ type: 'ledger-imported', ledger: summary(periodMismatch) });
    await settle();

    expect(page.textContent).toContain('kontrola została wykonana ponownie');
    expect(page.querySelector('textarea')).not.toBeNull();
    const history = page.querySelector('.history')?.textContent ?? '';
    expect(history).toContain('JPK.xml, okres zlecenia 2026-01-01 – 2026-12-31: Błąd.');
    expect(history).toContain('Decyzja zatwierdzona: Anna Przykładowa');
    expect(history).toContain('Różnica wyjaśniona przez jednostkę.');

    fixture.componentRef.setInput('periodStart', '2025-01-01');
    await settle();
    expect(worker.sent.filter((m) => m.type === 'import-ledger')).toHaveLength(2);
  });

  it('AC-75: a period changed while reading reruns the import; the stale result is never ready', async () => {
    const { page, worker, settle, fixture } = await render();
    fixture.componentRef.setInput('periodStart', '2025-01-01');
    fixture.componentRef.setInput('periodEnd', '2025-12-31');
    await settle();
    worker.finish({ type: 'ledger-imported', ledger: summary(incomplete) });
    await settle();

    const imports = worker.sent.filter((m) => m.type === 'import-ledger');
    expect(imports).toHaveLength(2);
    expect(imports[1]).toMatchObject({ period: { start: '2025-01-01', end: '2025-12-31' } });
    expect(page.querySelector('progress')).not.toBeNull();
    expect(page.textContent).not.toContain('Suma kontrolna');

    button(page, 'Przerwij').click();
    expect(worker.sent.at(-1)).toEqual({ type: 'abort-import', id: imports[1]!.id });
    worker.finish({ type: 'import-failed', error: { code: 'aborted' } });
    await settle();
    expect(page.textContent).toContain('Wczytywanie przerwane');
    expect(page.querySelector('.history')).toBeNull();
  });

  it('a passed control needs no decision', async () => {
    const { page, worker, settle } = await render();
    worker.finish({ type: 'ledger-imported', ledger: summary({ ...notChecked, checks: [passed('line-count')], result: 'passed' }) });
    await settle();
    expect(page.textContent).toContain('Wszystkie kontrole zaliczone.');
    expect(page.querySelector('textarea')).toBeNull();
  });
});
