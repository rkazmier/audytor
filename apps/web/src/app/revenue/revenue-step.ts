import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import {
  EMPTY_RECONCILIATION_HISTORY,
  currentReconciliation,
  parseAmount,
  recordReconciliation,
  recordReconciliationDecision,
  type Gr,
  type Thresholds,
} from '@audytor/engine';
import { pl } from '../../i18n/pl';
import { EngineClient } from '../engine/engine-client';
import { SampleMethods } from './sample-methods';
import type { LedgerSummary, RevenueResult } from '../engine/ledger-import';

type ThresholdKey = keyof Thresholds;
const THRESHOLDS: readonly ThresholdKey[] = ['overallMateriality', 'performanceMateriality', 'clearlyTrivialThreshold'];

/**
 * Krok „Przychody i próba”: wybór kont przychodów z ZOiS (AC-12), zgodność zbioru ze sprawozdaniem
 * z decyzją biegłego (AC-56 – AC-59) i trzy progi istotności zlecenia. System nie wybiera kont i nie liczy progów.
 */
@Component({
  selector: 'app-revenue-step',
  imports: [SampleMethods],
  templateUrl: './revenue-step.html',
  styleUrl: './revenue-step.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RevenueStep {
  readonly ledger = input.required<LedgerSummary>();
  readonly auditor = input.required<string>();
  protected readonly t = pl;
  protected readonly thresholdKeys = THRESHOLDS;
  protected readonly selected = signal<readonly string[]>([]);
  protected readonly amountText = signal('');
  protected readonly amountError = signal(false);
  private readonly statementAmount = signal<Gr | null>(null);
  protected readonly revenue = signal<RevenueResult | null>(null);
  protected readonly failure = signal(false);
  /** Worker liczy zbiór dla bieżącego wyboru kont. */
  protected readonly pending = signal(false);
  /** Historia wyników i decyzji (AC-60): nowy wynik unieważnia poprzednią decyzję. */
  private readonly history = signal(EMPTY_RECONCILIATION_HISTORY);
  protected readonly current = computed(() => currentReconciliation(this.history()));
  /** Wynik zgodności dotyczy tego, co widać w polach: nie w trakcie liczenia, po błędzie ani przy złej kwocie. */
  protected readonly reconciliationShown = computed(
    () => this.revenue() !== null && !this.pending() && !this.failure() && !this.amountError(),
  );
  protected readonly justification = signal('');
  protected readonly decisionError = signal<string | null>(null);
  protected readonly thresholdText = signal<Record<ThresholdKey, string>>({
    overallMateriality: '',
    performanceMateriality: '',
    clearlyTrivialThreshold: '',
  });
  protected readonly thresholdErrors = signal<Partial<Record<ThresholdKey, true>>>({});
  /** Progi zatwierdzone przez biegłego; użyje ich podsumowanie zniekształceń (AC-30, AC-31). */
  readonly thresholds = signal<Thresholds | null>(null);
  private readonly client = inject(EngineClient);
  private request = 0;

  constructor() {
    // Nowe księgi: wybór kont, kwota i historia zgodności dotyczyły innego pliku.
    effect(() => {
      this.ledger();
      untracked(() => this.reset());
    });
  }

  private reset(): void {
    this.request++;
    this.selected.set([]);
    this.revenue.set(null);
    this.failure.set(false);
    this.pending.set(false);
    this.amountText.set('');
    this.amountError.set(false);
    this.statementAmount.set(null);
    this.history.set(EMPTY_RECONCILIATION_HISTORY);
    this.justification.set('');
    this.decisionError.set(null);
  }

  protected toggle(account: string, event: Event): void {
    const on = (event.target as HTMLInputElement).checked;
    const order = this.ledger().accounts.map((a) => a.account);
    this.selected.update((list) => order.filter((a) => (a === account ? on : list.includes(a))));
    void this.reconcile();
  }

  protected amountChanged(event: Event): void {
    const text = (event.target as HTMLInputElement).value;
    this.amountText.set(text);
    if (text.trim() === '') this.statementAmount.set(null);
    else {
      const parsed = parseAmount(text);
      if (!parsed.ok) {
        // Wynik dla poprzedniej kwoty nie dotyczy tego, co jest w polu: ukryty do poprawy kwoty.
        this.request++;
        this.pending.set(false);
        this.amountError.set(true);
        return;
      }
      this.statementAmount.set(parsed.value);
    }
    this.amountError.set(false);
    void this.reconcile();
  }

  private async reconcile(): Promise<void> {
    const id = ++this.request;
    const accounts = this.selected();
    if (accounts.length === 0) {
      this.pending.set(false);
      return this.revenue.set(null);
    }
    // Przy nieczytelnej kwocie odświeżamy tylko zbiór; zgodność czeka na poprawną kwotę.
    const amountReadable = !this.amountError();
    const statementAmount = amountReadable ? this.statementAmount() : null;
    this.pending.set(true);
    try {
      const response = await this.client.request({ type: 'reconcile-revenue', accounts, statementAmount });
      if (id !== this.request) return;
      this.pending.set(false);
      if (response.type !== 'revenue-reconciled') return this.fail();
      this.failure.set(false);
      this.revenue.set(response.revenue);
      if (amountReadable) this.history.update((h) => recordReconciliation(h, response.revenue.reconciliation));
    } catch {
      if (id !== this.request) return;
      this.fail();
    }
  }

  /** Błąd Workera: wynik dla poprzedniego wyboru kont nie jest już aktualny. */
  private fail(): void {
    this.pending.set(false);
    this.revenue.set(null);
    this.failure.set(true);
  }

  protected decide(event: Event): void {
    event.preventDefault();
    const override = { by: this.auditor(), at: new Date().toLocaleString('pl-PL'), justification: this.justification().trim() };
    const result = recordReconciliationDecision(this.history(), override);
    if (!result.ok) {
      this.decisionError.set(pl.control.justificationRequired);
      document.getElementById('statement-justification')?.focus();
      return;
    }
    this.decisionError.set(null);
    this.justification.set('');
    this.history.set(result.value);
  }

  protected typed(event: Event): void {
    this.justification.set((event.target as HTMLTextAreaElement).value);
  }

  protected thresholdTyped(key: ThresholdKey, event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.thresholdText.update((v) => ({ ...v, [key]: value }));
  }

  protected saveThresholds(event: Event): void {
    event.preventDefault();
    const values: Partial<Record<ThresholdKey, Gr>> = {};
    const errors: Partial<Record<ThresholdKey, true>> = {};
    for (const key of THRESHOLDS) {
      const parsed = parseAmount(this.thresholdText()[key]);
      if (parsed.ok && parsed.value >= 0) values[key] = parsed.value;
      else errors[key] = true;
    }
    this.thresholdErrors.set(errors);
    const invalid = THRESHOLDS.find((key) => errors[key]);
    if (invalid) {
      this.thresholds.set(null);
      document.getElementById(`threshold-${invalid}`)?.focus();
      return;
    }
    this.thresholds.set(values as Thresholds);
  }
}
