import { TestBed } from '@angular/core/testing';
import { serializeProfile, type MappingProfile } from '@audytor/engine';
import type { SheetPreview } from '../engine/ledger-import';
import { ExcelMapping } from './excel-mapping';

/** Jak `Przychody_2026_do_czyszczenia.xlsx`: tytuł, nagłówki w wierszu 3, konto w kolumnie „Treść”. */
const header = ['Nr zapisu', 'Nr dowodu', 'Treść', 'Data księgowania', 'Kwota Ma'];
const sheet: SheetPreview = {
  name: 'Wydruk z konta',
  rows: [
    { row: 1, cells: ['Wydruk przychodów'] },
    { row: 2, cells: [] },
    { row: 3, cells: header },
    { row: 4, cells: ['1/SP/01/2026', 'FS/1/01/2026', '700-1 | Sprzedaż', '2026-01-04', 100] },
  ],
  columnCount: 5,
  proposal: {
    profile: {
      version: 1,
      name: 'Wydruk z konta',
      sheet: 'Wydruk z konta',
      headerRow: 3,
      columns: {
        journalNo: { column: 'A', header: 'Nr zapisu' },
        documentNo: { column: 'B', header: 'Nr dowodu' },
        bookingDate: { column: 'D', header: 'Data księgowania' },
        credit: { column: 'E', header: 'Kwota Ma' },
      },
    },
    missing: ['account'],
  },
};

async function render() {
  const fixture = TestBed.createComponent(ExcelMapping);
  fixture.componentRef.setInput('fileName', 'Przychody.xlsx');
  fixture.componentRef.setInput('sheets', [sheet]);
  const confirmed: MappingProfile[] = [];
  fixture.componentInstance.confirm.subscribe((p) => confirmed.push(p));
  await fixture.whenStable();
  const page = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  const set = async (selector: string, value: string) => {
    const element = page.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
    element.value = value;
    element.dispatchEvent(new Event('change'));
    await settle();
  };
  const submit = () => page.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
  return { page, confirmed, settle, set, submit };
}

describe('ExcelMapping', () => {
  it('AC-6: shows the sheet preview and the system proposal, and needs the missing column', async () => {
    const { page, confirmed, settle, submit } = await render();
    expect(page.querySelector('.is-header')?.textContent).toContain('Nr zapisu');
    expect(page.textContent).toContain('Propozycja systemu');
    submit();
    await settle();
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('Wskaż kolumny: Konto.');
    expect(confirmed).toEqual([]);
  });

  it('AC-7: the account can be a part of a cell; the confirmed profile keeps it', async () => {
    const { confirmed, settle, set, submit } = await render();
    await set('select[name="col-account"]', 'C');
    await set('input[name="sep-account"]', '|');
    submit();
    await settle();
    expect(confirmed[0]?.columns.account).toEqual({ column: 'C', header: 'Treść', part: { separator: '|', index: 0 } });
    expect(confirmed[0]?.headerRow).toBe(3);
  });

  it('AC-8: a saved profile file is loaded again; a broken one is rejected with the reason', async () => {
    const { page, confirmed, settle, submit } = await render();
    const profile: MappingProfile = {
      ...sheet.proposal!.profile,
      name: 'Wydruk FK',
      columns: { ...sheet.proposal!.profile.columns, account: { column: 'C', header: 'Treść', part: { separator: '|', index: 0 } } },
    };
    const picker = page.querySelector<HTMLInputElement>('input[type="file"]')!;
    const choose = async (text: string) => {
      Object.defineProperty(picker, 'files', { value: [new File([text], 'profil.json')], configurable: true });
      picker.dispatchEvent(new Event('change'));
      await settle();
    };
    await choose('{"version":2}');
    expect(page.textContent).toContain('Nie można użyć profilu: Nieznana wersja profilu.');
    await choose(serializeProfile(profile));
    expect(page.textContent).toContain('Wczytano profil „Wydruk FK”');
    submit();
    await settle();
    expect(confirmed).toEqual([profile]);
  });
});
