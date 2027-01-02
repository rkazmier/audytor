import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { proceedAfterControl, type ControlOverride, type IsoDate, type MappingProfile } from '@audytor/engine';
import { pl } from '../../i18n/pl';
import { EngineClient } from '../engine/engine-client';
import type { LedgerSummary, SheetPreview } from '../engine/ledger-import';
import { ExcelMapping } from './excel-mapping';

type State =
  | { readonly kind: 'empty' }
  | { readonly kind: 'reading'; readonly name: string; readonly read: number; readonly total: number }
  | { readonly kind: 'aborted' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'mapping'; readonly file: File; readonly sheets: readonly SheetPreview[]; readonly error: string | null }
  | { readonly kind: 'ready'; readonly ledger: LedgerSummary; readonly decision: ControlOverride | null };

/** Wczytanie ksiąg JPK lub Excela z postępem i przerwaniem, wynik kontroli i decyzja biegłego (AC-5 – AC-11). */
@Component({
  selector: 'app-ledger-step',
  imports: [ExcelMapping],
  templateUrl: './ledger-step.html',
  styleUrl: './ledger-step.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LedgerStep {
  readonly auditor = input.required<string>();
  /** Okres badania ze zlecenia: dla Excela, który nie podaje okresu ksiąg (kontrola dat księgowania). */
  readonly periodStart = input.required<string>();
  readonly periodEnd = input.required<string>();
  protected readonly t = pl;
  protected readonly state = signal<State>({ kind: 'empty' });
  protected readonly justification = signal('');
  protected readonly decisionError = signal<string | null>(null);
  private readonly client = inject(EngineClient);
  private abort: (() => void) | null = null;

  protected async read(event: Event): Promise<void> {
    const picker = event.target as HTMLInputElement;
    const file = picker.files?.[0];
    picker.value = '';
    if (!file) return;
    this.justification.set('');
    this.decisionError.set(null);
    const excel = /\.xlsx$/i.test(file.name);
    await this.run(file, excel ? { type: 'read-workbook', file } : { type: 'import-ledger', file }, (message) =>
      this.state.set({ kind: 'error', message }),
    );
  }

  /** Import Excela według potwierdzonego profilu; błąd wraca do kreatora. */
  protected async importExcel(profile: MappingProfile): Promise<void> {
    const state = this.state();
    if (state.kind !== 'mapping') return;
    const period = { start: this.periodStart() as IsoDate, end: this.periodEnd() as IsoDate };
    await this.run(state.file, { type: 'import-excel', file: state.file, profile, period }, (error) =>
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
      if (response.type === 'ledger-imported') this.state.set({ kind: 'ready', ledger: response.ledger, decision: null });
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
