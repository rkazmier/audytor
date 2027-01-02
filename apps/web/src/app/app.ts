import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { pl } from '../i18n/pl';
import { EngineClient } from './engine/engine-client';
import type { LedgerSummary } from './engine/ledger-import';
import { LedgerStep } from './ledger/ledger-step';
import { RevenueStep } from './revenue/revenue-step';
import { OrderStep, type Order } from './order/order-step';

type EngineState = { kind: 'loading' } | { kind: 'ready'; version: string } | { kind: 'error' };
type Step = 'order' | 'ledger' | 'revenue';

@Component({
  selector: 'app-root',
  imports: [OrderStep, LedgerStep, RevenueStep],
  templateUrl: './app.html',
  styleUrl: './app.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App implements OnInit {
  protected readonly t = pl;
  protected readonly engine = signal<EngineState>({ kind: 'loading' });
  protected readonly engineText = computed(() => {
    const state = this.engine();
    if (state.kind === 'ready') return pl.engine.ready(state.version);
    return state.kind === 'loading' ? pl.engine.loading : pl.engine.error;
  });
  protected readonly order = signal<Order | null>(null);
  /** Księgi, na których można oprzeć próbę; bez nich krok „Przychody i próba” jest niedostępny. */
  protected readonly ledger = signal<LedgerSummary | null>(null);
  /** Ostatnie takie księgi: krok zostaje w pamięci (progi, wybór), gdy księgi są wczytywane ponownie. */
  protected readonly lastLedger = signal<LedgerSummary | null>(null);
  protected readonly step = signal<Step>('order');
  protected readonly steps: readonly (Step | null)[] = ['order', 'ledger', 'revenue', null, null, null];
  private readonly client = inject(EngineClient);

  async ngOnInit(): Promise<void> {
    try {
      const response = await this.client.request({ type: 'ping' });
      this.engine.set(response.type === 'pong' ? { kind: 'ready', version: response.engineVersion } : { kind: 'error' });
    } catch {
      this.engine.set({ kind: 'error' });
    }
  }

  protected available(id: Step): boolean {
    return id === 'order' || (id === 'ledger' && this.order() !== null) || (id === 'revenue' && this.ledger() !== null);
  }

  protected ledgerReady(ledger: LedgerSummary | null): void {
    this.ledger.set(ledger);
    if (ledger) this.lastLedger.set(ledger);
    if (!ledger && this.step() === 'revenue') this.step.set('ledger');
  }

  protected saveOrder(order: Order): void {
    this.order.set(order);
    this.step.set('ledger');
  }
}
