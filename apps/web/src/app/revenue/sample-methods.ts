import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { parseAmount, type CombineError, type Gr, type SampleMethod, type SampleMethodName, type SelectionRule } from '@audytor/engine';
import { pl } from '../../i18n/pl';
import { EngineClient } from '../engine/engine-client';
import type { SamplePreview } from '../engine/ledger-import';

const METHODS: readonly SampleMethodName[] = ['mus', 'threshold', 'systematic', 'random', 'characteristics', 'custom'];
/** Pola reguły (AC-16); nazwy jak w `SelectionRule`, błąd silnika `rule.<pole>` wskazuje pole formularza. */
const RULE_FIELDS = ['accounts', 'counterparty', 'periodFrom', 'periodTo', 'minAmountGr', 'maxAmountGr', 'descriptionContains', 'documentKinds'] as const;
type Form = Record<string, string>;
type FieldKind = 'text' | 'int' | 'amount' | 'date' | 'long';
const KINDS: Record<string, FieldKind> = {
  size: 'int', step: 'int', start: 'int', intervalGr: 'amount', startGr: 'amount', thresholdGr: 'amount',
  'rule.periodFrom': 'date', 'rule.periodTo': 'date', 'rule.minAmountGr': 'amount', 'rule.maxAmountGr': 'amount',
  justification: 'long', list: 'long',
};
const RULE = RULE_FIELDS.map((field) => `rule.${field}`);
const PARAMETERS: Record<Exclude<SampleMethodName, 'custom'>, readonly string[]> = {
  random: ['seed', 'size'],
  systematic: ['step', 'start'],
  mus: ['intervalGr', 'startGr'],
  threshold: ['thresholdGr'],
  characteristics: RULE,
};

/** Pole formularza po nazwie pola z błędu silnika, np. `rule.periodFrom` → `sample-rule-periodFrom`. */
const fieldId = (field: string): string => `sample-${field.replace('.', '-')}`;
const list = (text: string | undefined): string[] =>
  (text ?? '').split(/[,;\n]/).map((v) => v.trim()).filter((v) => v !== '');

/**
 * Dobór próby (AC-16 – AC-18): biegły dodaje metody z parametrami, silnik łączy je w jedną próbę.
 * Parametry sprawdza silnik; formularz zamienia tylko tekst na liczby i kwoty w groszach.
 */
@Component({
  selector: 'app-sample-methods',
  imports: [NgTemplateOutlet],
  templateUrl: './sample-methods.html',
  styleUrl: './sample-methods.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SampleMethods {
  readonly accounts = input.required<readonly string[]>();
  protected readonly t = pl;
  protected readonly methodNames = METHODS;
  protected readonly sources = ['rule', 'list'] as const;
  protected readonly method = signal<SampleMethodName>('mus');
  protected readonly customSource = signal<'rule' | 'list'>('rule');
  protected readonly form = signal<Form>({});
  /** Błąd jednego pola: nazwa pola silnika i komunikat. */
  protected readonly error = signal<{ field: string; message: string } | null>(null);
  protected readonly methods = signal<readonly SampleMethod[]>([]);
  protected readonly sample = signal<SamplePreview | null>(null);
  protected readonly pending = signal(false);
  protected readonly failure = signal(false);
  /** Pola parametrów wybranej metody; metoda własna ma osobno nazwę i uzasadnienie oraz regułę albo listę. */
  protected readonly fields = computed(() => {
    const method = this.method();
    const names = method === 'custom' ? (this.customSource() === 'list' ? ['list'] : RULE) : PARAMETERS[method];
    return names.map((name) => ({ name, id: fieldId(name), kind: KINDS[name] ?? 'text' }));
  });
  private readonly client = inject(EngineClient);
  private request = 0;

  constructor() {
    // Inne konta to inny zbiór: próba dobrana z poprzedniego zbioru przestaje obowiązywać.
    effect(() => {
      this.accounts();
      untracked(() => {
        this.request++;
        this.methods.set([]);
        this.sample.set(null);
        this.pending.set(false);
        this.failure.set(false);
        this.error.set(null);
      });
    });
  }

  protected value(field: string): string {
    return this.form()[field] ?? '';
  }

  protected typed(field: string, event: Event): void {
    const text = (event.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value;
    if (field === 'method') this.method.set(text as SampleMethodName);
    else if (field === 'source') this.customSource.set(text as 'rule' | 'list');
    else this.form.update((f) => ({ ...f, [field]: text }));
    this.error.set(null);
  }

  /** Pola reguły opisuje też wspólna uwaga: błąd „brak warunku” dotyczy całej reguły. */
  protected describedBy(f: { name: string; id: string }): string {
    return f.name.startsWith('rule.') ? `${f.id}-note sample-rule-note` : `${f.id}-note`;
  }

  protected invalid(field: string): boolean {
    return this.error()?.field === field;
  }

  protected async add(event: Event): Promise<void> {
    event.preventDefault();
    const built = this.build();
    if ('field' in built) return this.showError(built.field, pl.sampling.errors[built.field] ?? pl.sampling.invalid);
    const response = await this.select([...this.methods(), built.spec]);
    if (response?.type === 'sample-failed') return this.engineError(response.error);
    this.form.set({});
  }

  protected async remove(index: number): Promise<void> {
    // Przycisk znika razem z metodą: focus wraca na wybór metody.
    document.getElementById('sample-method')?.focus();
    const methods = this.methods().filter((_, i) => i !== index);
    if (methods.length > 0) return void (await this.select(methods));
    this.request++;
    this.methods.set([]);
    this.sample.set(null);
    this.failure.set(false);
  }

  /** Nowa lista metod obowiązuje dopiero, gdy silnik ją przyjmie. */
  private async select(methods: readonly SampleMethod[]) {
    const id = ++this.request;
    this.pending.set(true);
    try {
      const response = await this.client.request({ type: 'select-sample', accounts: this.accounts(), methods });
      if (id !== this.request) return null;
      this.pending.set(false);
      if (response.type === 'sample-failed') return response;
      if (response.type !== 'sample-selected') return this.fail();
      this.failure.set(false);
      this.methods.set(methods);
      this.sample.set(response.sample);
      return response;
    } catch {
      return id === this.request ? this.fail() : null;
    }
  }

  private fail(): null {
    this.pending.set(false);
    this.sample.set(null);
    this.failure.set(true);
    return null;
  }

  private engineError(error: CombineError): void {
    if (error.code === 'unknown-items') return this.showError('list', pl.sampling.unknownItems(error.values));
    if (error.code === 'no-methods') return;
    this.showError(error.field, pl.sampling.errors[error.field] ?? pl.sampling.invalid);
  }

  private showError(field: string, message: string): void {
    this.error.set({ field, message });
    document.getElementById(fieldId(field === 'rule' ? 'rule.accounts' : field))?.focus();
  }

  /** Metoda z pól formularza albo pole, którego nie da się odczytać jako liczby lub kwoty. */
  private build(): { spec: SampleMethod } | { field: string } {
    const f = this.form();
    const int = (field: string): number | { field: string } =>
      /^\s*\d+\s*$/.test(f[field] ?? '') ? Number(f[field]) : { field };
    const gr = (field: string): Gr | { field: string } => {
      const parsed = parseAmount(f[field] ?? '');
      return parsed.ok ? parsed.value : { field };
    };
    const bad = <T,>(...values: T[]) => values.find((v): v is Extract<T, { field: string }> => typeof v === 'object' && v !== null && 'field' in v);
    switch (this.method()) {
      case 'random': {
        const size = int('size');
        return bad(size) ?? { spec: { method: 'random', seed: f['seed'] ?? '', size: size as number } };
      }
      case 'systematic': {
        const step = int('step'), start = int('start');
        return bad(step, start) ?? { spec: { method: 'systematic', step: step as number, start: start as number } };
      }
      case 'mus': {
        const intervalGr = gr('intervalGr'), startGr = gr('startGr');
        return bad(intervalGr, startGr) ?? { spec: { method: 'mus', intervalGr: intervalGr as Gr, startGr: startGr as Gr } };
      }
      case 'threshold': {
        const thresholdGr = gr('thresholdGr');
        return bad(thresholdGr) ?? { spec: { method: 'threshold', thresholdGr: thresholdGr as Gr } };
      }
      case 'characteristics':
      case 'custom': {
        const name = f['name'] ?? '', justification = f['justification'] ?? '';
        if (this.method() === 'custom' && this.customSource() === 'list') {
          return { spec: { method: 'custom', name, justification, list: list(f['list']) } };
        }
        const rule: Record<string, unknown> = {};
        for (const key of RULE_FIELDS) {
          const raw = (f[`rule.${key}`] ?? '').trim();
          if (raw === '') continue;
          if (key === 'accounts' || key === 'documentKinds') rule[key] = list(raw);
          else if (key === 'minAmountGr' || key === 'maxAmountGr') {
            const amount = gr(`rule.${key}`);
            if (typeof amount !== 'number') return amount;
            rule[key] = amount;
          } else rule[key] = raw;
        }
        return this.method() === 'custom'
          ? { spec: { method: 'custom', name, justification, rule: rule as SelectionRule } }
          : { spec: { method: 'characteristics', rule: rule as SelectionRule } };
      }
    }
  }

  protected readonly fieldId = fieldId;
}
