import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import {
  proceedAfterControl,
  type ControlOverride,
  type DatePeriod,
  type IsoDate,
  type LedgerControlReport,
  type MappingProfile,
} from '@audytor/engine';
import { pl } from '../../i18n/pl';
import { EngineClient } from '../engine/engine-client';
import type { LedgerSummary, SheetPreview } from '../engine/ledger-import';
import { ExcelMapping } from './excel-mapping';

/** Żądanie importu z okresem zlecenia; powtarzamy je po zmianie okresu (AC-75). */
type ImportBody = Exclude<Parameters<EngineClient['importLedger']>[0], { type: 'read-workbook' }>;

/** Poprzedni wynik kontroli i decyzja, unieważnione zmianą okresu zlecenia; zostają w historii (AC-75). */
export interface ControlHistoryEntry {
  readonly fileName: string;
  readonly period: DatePeriod;
  readonly report: LedgerControlReport;
  readonly decision: ControlOverride | null;
}

type State =
  | { readonly kind: 'empty' }
  | { readonly kind: 'reading'; readonly name: string; readonly read: number; readonly total: number }
  | { readonly kind: 'aborted' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'mapping'; readonly file: File; readonly sheets: readonly SheetPreview[]; readonly error: string | null }
  | {
      readonly kind: 'ready';
      readonly ledger: LedgerSummary;
      readonly decision: ControlOverride | null;
      readonly file: File;
      readonly body: ImportBody;
    };

const samePeriod = (a: DatePeriod, b: DatePeriod): boolean => a.start === b.start && a.end === b.end;

/**
 * Wczytanie ksiąg JPK lub Excela z postępem i przerwaniem, wynik kontroli i decyzja biegłego (AC-5 – AC-11).
 * Zmiana okresu zlecenia po wczytaniu ksiąg powtarza kontrolę i unieważnia decyzję (AC-75).
 */
@Component({
  selector: 'app-ledger-step',
  imports: [ExcelMapping],
  templateUrl: './ledger-step.html',
  styleUrl: './ledger-step.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LedgerStep {
  readonly auditor = input.required<string>();
  /** Okres zlecenia: porównanie z okresem pliku (AC-73), a dla Excela z datami księgowania (AC-74). */
  readonly periodStart = input.required<string>();
  readonly periodEnd = input.required<string>();
  /** Księgi, na których można oprzeć próbę (kontrola zaliczona albo decyzja biegłego); `null` w pozostałych stanach. */
  readonly ready = output<LedgerSummary | null>();
  readonly next = output<void>();
  protected readonly t = pl;
  protected readonly state = signal<State>({ kind: 'empty' });
  protected readonly history = signal<readonly ControlHistoryEntry[]>([]);
  /** Kontrola powtórzona po zmianie okresu zlecenia; komunikat znika przy wyborze innego pliku. */
  protected readonly rechecked = signal(false);
  private readonly period = computed<DatePeriod>(
    () => ({ start: this.periodStart() as IsoDate, end: this.periodEnd() as IsoDate }),
    { equal: samePeriod },
  );
  protected readonly justification = signal('');
  protected readonly decisionError = signal<string | null>(null);
  private readonly client = inject(EngineClient);
  private abort: (() => void) | null = null;

  constructor() {
    effect(() => {
      const period = this.period();
      untracked(() => this.recheck(period));
    });
    effect(() => {
      const s = this.state();
      const usable = s.kind === 'ready' && (s.ledger.report.result === 'passed' || s.decision !== null) ? s.ledger : null;
      untracked(() => this.ready.emit(usable));
    });
  }

  /** Nowy okres zlecenia: poprzedni wynik i decyzja trafiają do historii, kontrola jest wykonywana ponownie. */
  private recheck(period: DatePeriod): void {
    const state = this.state();
    if (state.kind !== 'ready' || samePeriod(state.body.period, period)) return;
    const { ledger, decision, file, body } = state;
    this.history.update((h) => [...h, { fileName: ledger.source.name, period: body.period, report: ledger.report, decision }]);
    this.justification.set('');
    this.decisionError.set(null);
    this.rechecked.set(true);
    void this.run(file, { ...body, period }, (message) => this.state.set({ kind: 'error', message }));
  }

  protected async read(event: Event): Promise<void> {
    const picker = event.target as HTMLInputElement;
    const file = picker.files?.[0];
    picker.value = '';
    if (!file) return;
    this.justification.set('');
    this.decisionError.set(null);
    this.rechecked.set(false);
    const excel = /\.xlsx$/i.test(file.name);
    const body = excel ? ({ type: 'read-workbook', file } as const) : ({ type: 'import-ledger', file, period: this.period() } as const);
    await this.run(file, body, (message) => this.state.set({ kind: 'error', message }));
  }

  /** Import Excela według potwierdzonego profilu; błąd wraca do kreatora. */
  protected async importExcel(profile: MappingProfile): Promise<void> {
    const state = this.state();
    if (state.kind !== 'mapping') return;
    await this.run(state.file, { type: 'import-excel', file: state.file, profile, period: this.period() }, (error) =>
      this.state.set({ ...state, error }),
    );
  }

  private async run(file: File, body: Parameters<EngineClient['importLedger']>[0], fail: (message: string) => void): Promise<void> {
    this.state.set({ kind: 'reading', name: file.name, read: 0, total: file.size });
    const job = this.client.importLedger(body, ({ bytesRead }) =>
      this.state.set({ kind: 'reading', name: file.name, read: bytesRead, total: file.size }),
    );
    this.abort = job.abort;
    try {
      const response = await job.response;
      if (response.type === 'ledger-imported' && body.type !== 'read-workbook') {
        const period = this.period();
        // Okres zmieniony w trakcie wczytywania: wynik dla starego okresu nie może być gotowy (AC-75).
        // Nikt go nie widział ani nie zatwierdził, więc nie trafia do historii; kontrolę powtarzamy od razu.
        // Czekamy na nowe wczytanie, żeby `finally` nie wyzerował jego przerwania.
        if (samePeriod(body.period, period)) this.state.set({ kind: 'ready', ledger: response.ledger, decision: null, file, body });
        else await this.run(file, { ...body, period }, fail);
      }
      else if (response.type === 'workbook-read') this.state.set({ kind: 'mapping', file, sheets: response.sheets, error: null });
      else if (response.type === 'import-failed' && response.error.code === 'aborted') this.state.set({ kind: 'aborted' });
      else if (response.type === 'import-failed') fail(pl.ledger.error(file.name, response.error));
      else if (response.type === 'excel-failed') fail(pl.ledger.excelError(file.name, response.error));
      else fail(pl.ledger.workerError);
    } catch {
      this.state.set({ kind: 'error', message: pl.ledger.workerError });
    } finally {
      this.abort = null;
    }
  }

  protected stop(): void {
    this.abort?.();
  }

  protected decide(event: Event): void {
    event.preventDefault();
    const state = this.state();
    if (state.kind !== 'ready') return;
    const override = { by: this.auditor(), at: new Date().toLocaleString('pl-PL'), justification: this.justification().trim() };
    const result = proceedAfterControl(state.ledger.report, override);
    if (!result.ok) {
      this.decisionError.set(pl.control.justificationRequired);
      document.getElementById('justification')?.focus();
      return;
    }
    this.decisionError.set(null);
    this.state.set({ ...state, decision: result.value.override });
  }

  protected typed(event: Event): void {
    this.justification.set((event.target as HTMLTextAreaElement).value);
  }
}
