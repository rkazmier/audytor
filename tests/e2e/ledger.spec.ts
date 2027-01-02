import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { capture } from './capture';

const ledgers = 'test-data/1_Ksiegi/';

async function openLedgerStep(page: Page, start = '2026-01-01', end = '2026-12-31'): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Nazwa jednostki').fill('Przykład sp. z o.o.');
  await page.getByLabel('Okres od').fill(start);
  await page.getByLabel('Okres do').fill(end);
  await page.getByLabel('Wersja KSB').fill('KSB 2024');
  await page.getByLabel('Biegły rewident wykonujący test').fill('Anna Przykładowa');
  await page.getByRole('button', { name: 'Dalej: księgi' }).click();
  await expect(page.getByRole('heading', { name: 'Księgi' })).toBeVisible();
}

const choose = (page: Page, file: string | { name: string; mimeType: string; buffer: Buffer }) =>
  page.locator('input[type="file"]').first().setInputFiles(file);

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
  await expect(page.getByText('Wybierz plik JPK_KR, JPK_KR_PD (XML) albo księgi z Excela')).toBeVisible();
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

test('księgi: okres pliku inny niż okres zlecenia i zmiana okresu (AC-73, AC-75)', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-01-02T10:00:00'));
  await openLedgerStep(page, '2025-01-01', '2025-12-31');
  await choose(page, ledgers + 'JPK_KR_2026.xml');
  const row = page.getByRole('row', { name: /Okres pliku zgodny z okresem zlecenia/ });
  await expect(row).toContainText('Błąd');
  await expect(row).toContainText('Okres zlecenia: 2025-01-01 – 2025-12-31.');
  await expect(row).toContainText('Okres w pliku: 2026-01-01 – 2026-12-31.');
  await capture(page, 'ksiegi-okres-niezgodny');
  await page.getByLabel('Uzasadnienie dalszej pracy').fill('Zlecenie wpisane omyłkowo na 2025 r.');
  await page.getByRole('button', { name: 'Zatwierdź decyzję' }).click();

  await page.getByRole('button', { name: '1. Zlecenie' }).click();
  await page.getByLabel('Okres od').fill('2026-01-01');
  await page.getByLabel('Okres do').fill('2026-12-31');
  await page.getByRole('button', { name: 'Dalej: księgi' }).click();
  await expect(page.getByText('Wszystkie kontrole zaliczone.')).toBeVisible();
  await expect(page.getByText(/kontrola została wykonana ponownie/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Historia kontroli (1)' })).toBeVisible();
  await capture(page, 'ksiegi-okres-zmieniony');
});

test('księgi z Excela: kreator z propozycją i wynik kontroli (AC-6)', async ({ page }) => {
  await openLedgerStep(page);
  await choose(page, ledgers + 'Ksiegi_2026.xlsx');
  await expect(page.getByRole('heading', { name: 'Mapowanie kolumn' })).toBeVisible();
  await expect(page.getByText('Propozycja systemu').first()).toBeVisible();
  await capture(page, 'ksiegi-excel-mapowanie');
  await page.getByRole('button', { name: 'Wczytaj księgi według mapowania' }).click();
  await expect(page.getByText('226 zapisów, 585 wierszy')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Pominięte wiersze arkusza (1)' })).toBeVisible();
  await expect(page.getByRole('row', { name: /Okres pliku zgodny z okresem zlecenia/ })).toContainText('Format nie podaje okresu.');
  await capture(page, 'ksiegi-excel-gotowe');
});

test('księgi z Excela: brak konta, część komórki, pominięte wiersze i profil (AC-7, AC-8)', async ({ page }, testInfo) => {
  await openLedgerStep(page);
  await choose(page, ledgers + 'Przychody_2026_do_czyszczenia.xlsx');
  await page.getByRole('button', { name: 'Wczytaj księgi według mapowania' }).click();
  await expect(page.getByRole('alert')).toContainText('Wskaż kolumny: Konto.');
  await expect(page.getByLabel('Kolumna: Konto')).toBeFocused();
  await capture(page, 'ksiegi-excel-brak-kolumny');

  await page.getByLabel('Kolumna: Konto').selectOption('C');
  await page.getByLabel('Separator części: Konto').fill('|');
  await page.getByLabel('Separator części: Konto').blur();
  await page.getByLabel('Kolumna: Opis').selectOption('C');
  await page.getByLabel('Separator części: Opis').fill('|');
  await page.getByLabel('Separator części: Opis').blur();
  await page.getByLabel('Nr części: Opis').fill('2');
  await page.getByLabel('Nr części: Opis').blur();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Zapisz profil' }).click();
  const profile = testInfo.outputPath('profil.json');
  await (await download).saveAs(profile);

  await page.getByRole('button', { name: 'Wczytaj księgi według mapowania' }).click();
  await expect(page.getByText('127 wierszy')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'OGÓŁEM | 7 236 646,34' })).toBeVisible();
  await capture(page, 'ksiegi-excel-pominiete');

  // Ten sam profil na innym pliku: silnik odrzuca niezgodny nagłówek.
  await choose(page, ledgers + 'Ksiegi_2026.xlsx');
  await page.locator('input[type="file"][accept^=".json"]').setInputFiles(profile);
  await expect(page.getByText('Profil dotyczy arkusza „Wydruk z konta”')).toBeVisible();
  await capture(page, 'ksiegi-excel-profil-blad');
});
