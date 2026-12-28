import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { pl } from '../i18n/pl';
import { EngineClient } from './engine/engine-client';

type EngineState = { kind: 'loading' } | { kind: 'ready'; version: string } | { kind: 'error' };

@Component({
  selector: 'app-root',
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
  private readonly client = inject(EngineClient);

  async ngOnInit(): Promise<void> {
    try {
      const response = await this.client.request({ type: 'ping' });
      this.engine.set(response.type === 'pong' ? { kind: 'ready', version: response.engineVersion } : { kind: 'error' });
    } catch {
      this.engine.set({ kind: 'error' });
    }
  }
}
