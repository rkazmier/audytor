import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, output, signal } from '@angular/core';
import { pl } from '../../i18n/pl';

export interface Order {
  readonly entityName: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly ksbVersion: string;
  readonly auditor: string;
}

type Key = keyof Order;

/** Dane zlecenia (SPEC-001, „Kroki pracy”): jednostka, okres, wersja KSB i osoba wykonująca test. */
@Component({
  selector: 'app-order-step',
  templateUrl: './order-step.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OrderStep {
  readonly done = output<Order>();
  protected readonly t = pl;
  protected readonly fields: readonly { key: Key; type: string; hint?: string }[] = [
    { key: 'entityName', type: 'text' },
    { key: 'periodStart', type: 'date' },
    { key: 'periodEnd', type: 'date' },
    { key: 'ksbVersion', type: 'text' },
    { key: 'auditor', type: 'text', hint: pl.order.auditorHint },
  ];
  protected readonly values = signal<Order>({ entityName: '', periodStart: '', periodEnd: '', ksbVersion: '', auditor: '' });
  protected readonly submitted = signal(false);
  protected readonly errors = computed(() => {
    const v = this.values();
    const errors: Partial<Record<Key, string>> = {};
    for (const { key } of this.fields) if (v[key].trim() === '') errors[key] = pl.order.required;
    if (!errors.periodEnd && !errors.periodStart && v.periodEnd < v.periodStart) errors.periodEnd = pl.order.periodOrder;
    return errors;
  });
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected set(key: Key, event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.values.update((v) => ({ ...v, [key]: value }));
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.submitted.set(true);
    const invalid = this.fields.find(({ key }) => this.errors()[key]);
    if (invalid) {
      this.host.nativeElement.querySelector<HTMLInputElement>(`#order-${invalid.key}`)?.focus();
      return;
    }
    const v = this.values();
    this.done.emit({ ...v, entityName: v.entityName.trim(), ksbVersion: v.ksbVersion.trim(), auditor: v.auditor.trim() });
  }
}
