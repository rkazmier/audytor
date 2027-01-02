import { expect, test, type Page } from '@playwright/test';
import { capture } from './capture';

/** Zlecenie na 2026, księgi JPK_KR_PD z kontrolą zaliczoną i przejście do kroku „Przychody i próba”. */
async function openRevenueStep(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Nazwa jednostki').fill('Przykład sp. z o.o.');
  await page.getByLabel('Okres od').fill('2026-01-01');
  await page.getByLabel('Okres do').fill('2026-12-31');
  await page.getByLabel('Wersja KSB').fill('KSB 2024');
  await page.getByLabel('Biegły rewident wykonujący test').fill('Anna Przykładowa');
  await page.getByRole('button', { name: 'Dalej: księgi' }).click();
  await page.locator('input[type="file"]').first().setInputFiles('test-data/1_Ksiegi/JPK_KR_PD_2026.xml');
  await page.getByRole('button', { name: 'Dalej: przychody i próba' }).click();
  await expect(page.getByRole('heading', { name: 'Przychody i próba', level: 1 })).toBeVisible();
}

const statement = (page: Page) => page.getByLabel('Kwota przychodów ze sprawozdania');

test('przychody: pusty, bez wybranych kont', async ({ page }) => {
  await openRevenueStep(page);
  await expect(page.getByText('Nie wybrano kont.')).toBeVisible();
  await capture(page, 'przychody-pusty');
});

test('przychody: gotowe, konta zgodne ze sprawozdaniem (AC-12, AC-56, AC-57)', async ({ page }) => {
  await openRevenueStep(page);
  await page.getByLabel('700-1', { exact: true }).check();
  await page.getByLabel('730-1', { exact: true }).check();
  await statement(page).fill('7 236 646,34');
  await statement(page).press('Tab');
  await expect(page.getByText('Zbiór: 127 pozycji w 126 zapisach, razem 7 236 646,34 zł.')).toBeVisible();
  await expect(page.getByText('Zaliczone: wybrane konta składają się')).toBeVisible();
  await page.getByLabel('Istotność ogólna').fill('200 000,00');
  await page.getByLabel('Istotność wykonawcza').fill('150 000,00');
  await page.getByLabel('Próg błędów jawnie nieistotnych').fill('5 000,00');
  await page.getByRole('button', { name: 'Zapisz progi' }).click();
  await expect(page.getByText('Progi zapisane.')).toBeVisible();
  await capture(page, 'przychody-gotowe');
});

test('przychody: błąd, różnica i decyzja biegłego (AC-58)', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-01-02T10:00:00'));
  await openRevenueStep(page);
  await page.getByLabel('700-1', { exact: true }).check();
  await statement(page).fill('7 236 646,34');
  await statement(page).press('Tab');
  await expect(page.getByRole('row', { name: /Różnica/ })).toContainText('3 614 849,54 zł');
  await page.getByLabel('Istotność wykonawcza').fill('x');
  await page.getByRole('button', { name: 'Zapisz progi' }).click();
  await expect(page.getByText('Wpisz kwotę w złotych').first()).toBeVisible();
  await capture(page, 'przychody-blad');
  await page.getByLabel('Uzasadnienie dalszej pracy').fill('Konto 730-1 jednostka ujęła w innej pozycji sprawozdania.');
  await page.getByRole('button', { name: 'Zatwierdź decyzję' }).click();
  await expect(page.getByText('Decyzja zatwierdzona: Anna Przykładowa')).toBeVisible();
  await capture(page, 'przychody-decyzja');
});

/**
 * Podmienia odpowiedź Workera tylko dla liczenia zbioru: `hold` — brak odpowiedzi (liczenie trwa),
 * `fail` — błąd Workera. Wczytanie ksiąg działa bez zmian.
 */
async function interceptRevenue(page: Page, mode: 'hold' | 'fail'): Promise<void> {
  await page.addInitScript((m) => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, ...args: Parameters<Worker['postMessage']>) {
      if ((args[0] as { type?: string } | null)?.type !== 'reconcile-revenue') return post.apply(this, args);
      if (m === 'fail') setTimeout(() => this.dispatchEvent(new Event('error')));
    } as Worker['postMessage'];
  }, mode);
}

test('przychody: wczytywanie, silnik liczy zbiór', async ({ page }) => {
  await interceptRevenue(page, 'hold');
  await openRevenueStep(page);
  await page.getByLabel('700-1', { exact: true }).check();
  await expect(page.getByText('Liczenie zbioru dla wybranych kont…')).toBeVisible();
  await capture(page, 'przychody-wczytywanie');
});

test('przychody: błąd silnika przy liczeniu zbioru', async ({ page }) => {
  await interceptRevenue(page, 'fail');
  await openRevenueStep(page);
  await page.getByLabel('700-1', { exact: true }).check();
  await expect(page.getByText('Silnik nie policzył zbioru.')).toBeVisible();
  await capture(page, 'przychody-blad-silnika');
});

test('przychody: niesprawdzone, bez kwoty ze sprawozdania (AC-59)', async ({ page }) => {
  await openRevenueStep(page);
  await page.getByLabel('700-1', { exact: true }).check();
  await page.getByLabel('730-1', { exact: true }).check();
  await expect(page.getByText('Niesprawdzone: nie wpisano kwoty ze sprawozdania.')).toBeVisible();
  await capture(page, 'przychody-niesprawdzone');
});

/** Zbiór z kont 700-1 i 730-1 zgodny ze sprawozdaniem; dalej dobór próby. */
async function openSampling(page: Page): Promise<void> {
  await openRevenueStep(page);
  await page.getByLabel('700-1', { exact: true }).check();
  await page.getByLabel('730-1', { exact: true }).check();
  await statement(page).fill('7 236 646,34');
  await statement(page).press('Tab');
  await expect(page.getByText('Próba jest pusta.')).toBeVisible();
}

test('próba: gotowe, MUS i metoda własna (AC-16, AC-17, AC-18)', async ({ page }) => {
  await openSampling(page);
  await page.getByLabel('Interwał').fill('100 000,00');
  await page.getByLabel('Start', { exact: true }).fill('37 000,00');
  await page.getByRole('button', { name: 'Dodaj metodę do próby' }).click();
  await expect(page.getByText('Wybrano: 68 pozycji. Algorytm: mus/1.')).toBeVisible();
  await page.getByLabel('Metoda doboru').selectOption({ label: 'Metoda własna' });
  await page.getByLabel('Nazwa metody').fill('Korekty roku');
  await page.getByLabel('Uzasadnienie metody').fill('Ryzyko korekt przychodów na koniec roku.');
  await page.getByLabel('Wklejona lista').check();
  await page.getByLabel('Lista pozycji').fill('11/SP/08/2026');
  await page.getByRole('button', { name: 'Dodaj metodę do próby' }).click();
  await expect(page.getByText('Metody w próbie (2)')).toBeVisible();
  await expect(page.getByText('Próba zawiera metody oznaczone „nie przenosić na cały zbiór”.')).toBeVisible();
  await expect(page.getByText('Próba: 69 pozycji z 127 w zbiorze')).toBeVisible();
  await page.getByRole('heading', { name: 'Dobór próby' }).scrollIntoViewIfNeeded();
  await capture(page, 'proba-gotowe');
});

test('próba: błąd parametru metody', async ({ page }) => {
  await openSampling(page);
  await page.getByLabel('Interwał').fill('100 000,00');
  await page.getByLabel('Start', { exact: true }).fill('200 000,00');
  await page.getByRole('button', { name: 'Dodaj metodę do próby' }).click();
  await expect(page.getByText('Wpisz kwotę większą od 0,00 i nie większą niż interwał.')).toBeVisible();
  await expect(page.getByLabel('Start', { exact: true })).toBeFocused();
  await capture(page, 'proba-blad');
});

test('próba: pusty, bez metod', async ({ page }) => {
  await openSampling(page);
  await page.getByRole('heading', { name: 'Dobór próby' }).scrollIntoViewIfNeeded();
  await capture(page, 'proba-pusty');
});
