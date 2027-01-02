import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { capture } from './capture';

const ledgers = 'test-data/1_Ksiegi/';

async function openLedgerStep(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Nazwa jednostki').fill('Przykład sp. z o.o.');
  await page.getByLabel('Okres od').fill('2026-01-01');
  await page.getByLabel('Okres do').fill('2026-12-31');
  await page.getByLabel('Wersja KSB').fill('KSB 2024');
  await page.getByLabel('Biegły rewident wykonujący test').fill('Anna Przykładowa');
  await page.getByRole('button', { name: 'Dalej: księgi' }).click();
  await expect(page.getByRole('heading', { name: 'Księgi' })).toBeVisible();
}

const choose = (page: Page, file: string | { name: string; mimeType: string; buffer: Buffer }) =>
  page.locator('input[type="file"]').setInputFiles(file);

test('zlecenie: pusty formularz', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Nie ma jeszcze zlecenia.')).toBeVisible();
  await capture(page, 'zlecenie-pusty');
});

test('zlecenie: błąd, brak danych', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Dalej: księgi' }).click();
  await expect(page.getByText('Uzupełnij to pole.').first()).toBeVisible();
  await expect(page.getByLabel('Nazwa jednostki')).toBeFocused();
  await capture(page, 'zlecenie-blad');
});

test('księgi: pusty', async ({ page }) => {
  await openLedgerStep(page);
  await expect(page.getByText('Wybierz plik JPK_KR albo JPK_KR_PD')).toBeVisible();
  await capture(page, 'ksiegi-pusty');
});

test('księgi: wczytywanie i przerwanie (AC-5)', async ({ page }, testInfo) => {
  // Duży plik (księgi z długim odstępem po deklaracji XML), żeby postęp był widoczny.
  const original = readFileSync(ledgers + 'JPK_KR_2026.xml');
  const at = original.indexOf('?>') + 2;
  const path = testInfo.outputPath('JPK_KR_2026_duzy.xml');
  writeFileSync(path, Buffer.concat([original.subarray(0, at), Buffer.alloc(200 * 1024 * 1024, 0x20), original.subarray(at)]));
  await openLedgerStep(page);
  await choose(page, path);
  await expect(page.getByText('Wczytywanie pliku „JPK_KR_2026_duzy.xml”…')).toBeVisible();
  await capture(page, 'ksiegi-wczytywanie');
  await page.getByRole('button', { name: 'Przerwij' }).click();
  await expect(page.getByText('Wczytywanie przerwane.')).toBeVisible();
  await capture(page, 'ksiegi-przerwane');
});

test('księgi: błąd formatu (AC-5)', async ({ page }) => {
  await openLedgerStep(page);
  await choose(page, 'test-data/2_Faktury_PDF/dok_001.pdf');
  await expect(page.getByRole('alert')).toContainText('to nie jest JPK_KR ani JPK_KR_PD');
  await capture(page, 'ksiegi-blad');
});

test('księgi: gotowe, kontrola zaliczona lub niesprawdzona', async ({ page }) => {
  await openLedgerStep(page);
  await choose(page, ledgers + 'JPK_KR_PD_2026.xml');
  await expect(page.getByRole('heading', { name: 'Wynik kontroli ksiąg' })).toBeVisible();
  await capture(page, 'ksiegi-gotowe');
});

test('księgi: niekompletne, problemy i decyzja biegłego (AC-10)', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-01-02T10:00:00'));
  await openLedgerStep(page);
  await choose(page, ledgers + 'JPK_KR_2026_niekompletny.xml');
  await expect(page.getByText('Suma kontrolna: 585, w pliku: 584.')).toBeVisible();
  await expect(page.getByText(/Zapis 1\/SP\/07\/2026/).first()).toBeVisible();
  await expect(page.getByText(/Konto 730-1/).first()).toBeVisible();
  await capture(page, 'ksiegi-niekompletne');
  await page.getByRole('button', { name: 'Zatwierdź decyzję' }).click();
  await expect(page.getByText('Wpisz uzasadnienie.')).toBeVisible();
  await page.getByLabel('Uzasadnienie dalszej pracy').fill('Jednostka wyjaśniła brakujący wiersz zapisu 1/SP/07/2026.');
  await page.getByRole('button', { name: 'Zatwierdź decyzję' }).click();
  await expect(page.getByText(/Decyzja zatwierdzona: Anna Przykładowa/)).toBeVisible();
  await capture(page, 'ksiegi-decyzja');
});
