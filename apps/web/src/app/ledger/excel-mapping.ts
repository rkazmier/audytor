import { ChangeDetectionStrategy, Component, OnInit, computed, input, output, signal } from '@angular/core';
import {
  EXCEL_FIELDS,
  REQUIRED_FIELDS,
  columnIndex,
  columnLetter,
  missingFields,
  parseProfile,
  serializeProfile,
  type ColumnSource,
  type ExcelField,
  type MappingProfile,
} from '@audytor/engine';
import { pl } from '../../i18n/pl';
import type { SheetPreview } from '../engine/ledger-import';

type Columns = Partial<Record<ExcelField, ColumnSource>>;

/** Rzędy podglądu nad i pod wierszem nagłówków. */
const ABOVE = 4;
const BELOW = 5;

/**
 * Kreator mapowania kolumn Excela (AC-6 – AC-8): podgląd arkusza, propozycja systemu do potwierdzenia,
 * zapis i wczytanie profilu JSON. Sprawdzenie profilu na pliku robi silnik przy imporcie.
 */
@Component({
  selector: 'app-excel-mapping',
  templateUrl: './excel-mapping.html',
  styleUrl: './excel-mapping.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ExcelMapping implements OnInit {
  readonly fileName = input.required<string>();
  readonly sheets = input.required<readonly SheetPreview[]>();
  /** Błąd importu z silnika, np. zły nagłówek albo nieczytelna wartość. */
  readonly error = input<string | null>(null);
  readonly confirm = output<MappingProfile>();

  protected readonly t = pl;
  protected readonly fields = EXCEL_FIELDS;
  protected readonly sheetName = signal('');
  protected readonly headerRow = signal(1);
  protected readonly columns = signal<Columns>({});
  protected readonly name = signal('');
  protected readonly note = signal<{ text: string; error: boolean } | null>(null);
  protected readonly showMissing = signal(false);

  protected readonly sheet = computed(() => this.sheets().find((s) => s.name === this.sheetName()) ?? this.sheets()[0]!);
  protected readonly letters = computed(() => Array.from({ length: this.sheet().columnCount }, (_, i) => columnLetter(i)));
  protected readonly preview = computed(() =>
    this.sheet().rows.filter((r) => r.row >= this.headerRow() - ABOVE && r.row <= this.headerRow() + BELOW),
  );
  protected readonly profile = computed<MappingProfile>(() => ({
    version: 1,
    name: this.name().trim() || this.sheet().name,
    sheet: this.sheet().name,
    headerRow: this.headerRow(),
    columns: this.columns(),
  }));
  protected readonly missingKeys = computed(() => missingFields(this.profile()));
  protected readonly missing = computed(() =>
    this.missingKeys().map((f) => (REQUIRED_FIELDS.includes(f) ? pl.mapping.fields[f] : pl.mapping.side)),
  );

  ngOnInit(): void {
    this.useSheet((this.sheets().find((s) => s.proposal) ?? this.sheets()[0]!).name);
  }

  protected useSheet(name: string): void {
    const proposal = this.sheets().find((s) => s.name === name)?.proposal;
    this.sheetName.set(name);
    this.headerRow.set(proposal?.profile.headerRow ?? 1);
    this.columns.set(proposal?.profile.columns ?? {});
    this.name.set(proposal?.profile.name ?? name);
  }

  protected required(field: ExcelField): boolean {
    return REQUIRED_FIELDS.includes(field);
  }

  protected proposed(field: ExcelField): boolean {
    const column = this.sheet().proposal?.profile.columns[field]?.column;
    return column !== undefined && column === this.columns()[field]?.column && this.columns()[field]?.part === undefined;
  }

  protected cell(row: number, letter: string): string {
    const cell = this.sheet().rows.find((r) => r.row === row)?.cells[columnIndex(letter)];
    return String(cell ?? '').trim();
  }

  protected setHeaderRow(value: string): void {
    const row = Math.max(1, Math.min(Number(value) || 1, this.sheet().rows.length || 1));
    this.headerRow.set(row);
    this.columns.update((columns) =>
      Object.fromEntries(Object.entries(columns).map(([f, s]) => [f, { ...s, header: this.cell(row, s.column) }])),
    );
  }

  protected setColumn(field: ExcelField, column: string): void {
    this.columns.update(({ [field]: previous, ...rest }) =>
      column === '' ? rest : { ...rest, [field]: { ...previous, column, header: this.cell(this.headerRow(), column) } },
    );
  }

  /** Część tekstu komórki: separator i numer części od 1 (w profilu od 0). */
  protected setPart(field: ExcelField, separator: string, part: string): void {
    const source = this.columns()[field];
    if (!source) return;
    const whole = { column: source.column, header: source.header };
    const index = Math.max(0, (Number(part) || 1) - 1);
    this.columns.update((c) => ({ ...c, [field]: separator === '' ? whole : { ...whole, part: { separator, index } } }));
  }

  protected save(): void {
    const url = URL.createObjectURL(new Blob([serializeProfile(this.profile())], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `profil-${this.profile().name}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  protected async load(event: Event): Promise<void> {
    const picker = event.target as HTMLInputElement;
    const file = picker.files?.[0];
    picker.value = '';
    if (!file) return;
    const result = parseProfile(await file.text());
    if (!result.ok) return this.note.set({ text: pl.mapping.profileError(result.error.detail), error: true });
    const profile = result.value;
    if (!this.sheets().some((s) => s.name === profile.sheet)) {
      return this.note.set({ text: pl.mapping.profileSheet(profile.sheet), error: true });
    }
    this.sheetName.set(profile.sheet);
    this.headerRow.set(profile.headerRow);
    this.columns.set(profile.columns);
    this.name.set(profile.name);
    this.note.set({ text: pl.mapping.profileLoaded(profile.name), error: false });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.showMissing.set(true);
    const [first] = this.missingKeys();
    if (first === undefined) return this.confirm.emit(this.profile());
    document.querySelector<HTMLSelectElement>(`select[name="col-${first}"]`)?.focus();
  }
}
