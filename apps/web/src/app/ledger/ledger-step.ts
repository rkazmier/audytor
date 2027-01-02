import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { proceedAfterControl, type ControlOverride } from '@audytor/engine';
import { pl } from '../../i18n/pl';
import { EngineClient } from '../engine/engine-client';
import type { LedgerSummary } from '../engine/ledger-import';

type State =
  | { readonly kind: 'empty' }
  | { readonly kind: 'reading'; readonly name: string; readonly read: number; readonly total: number }
  | { readonly kind: 'aborted' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly ledger: LedgerSummary; readonly decision: ControlOverride | null };

/** Wczytanie ksiąg JPK z postępem i przerwaniem, wynik kontroli i decyzja biegłego (AC-5, AC-10, AC-11). */
@Component({
  selector: 'app-ledger-step',
  templateUrl: './ledger-step.html',
  styleUrl: './ledger-step.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LedgerStep {
  readonly auditor = input.required<string>();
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
    this.state.set({ kind: 'reading', name: file.name, read: 0, total: file.size });
    this.justification.set('');
    this.decisionError.set(null);
    const job = this.client.importLedger(file, ({ bytesRead }) =>
      this.state.set({ kind: 'reading', name: file.name, read: bytesRead, total: file.size }),
    );
    this.abort = job.abort;
    try {
      const response = await job.response;
      if (response.type === 'ledger-imported') this.state.set({ kind: 'ready', ledger: response.ledger, decision: null });
      else if (response.type === 'import-failed' && response.error.code === 'aborted') this.state.set({ kind: 'aborted' });
      else if (response.type === 'import-failed') this.state.set({ kind: 'error', message: pl.ledger.error(file.name, response.error) });
      else this.state.set({ kind: 'error', message: pl.ledger.workerError });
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
