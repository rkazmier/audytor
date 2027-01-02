import { expect, test } from '@playwright/test';
import { capture } from './capture';

const workerScript = /worker/;

test('start: silnik gotowy', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText(/Silnik gotowy, wersja/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Nowe zlecenie' })).toBeVisible();
  await capture(page, 'start-gotowe');
});

test('start: wczytywanie', async ({ page }) => {
  await page.route(workerScript, () => {
    // Bez odpowiedzi: silnik pozostaje w trakcie uruchamiania.
  });
  await page.goto('/');
  await expect(page.getByText('Uruchamianie silnika…')).toBeVisible();
  await capture(page, 'start-wczytywanie');
});

test('start: błąd silnika', async ({ page }) => {
  await page.route(workerScript, (route) => route.abort());
  await page.goto('/');
  await expect(page.getByText(/Nie udało się uruchomić silnika/)).toBeVisible();
  await capture(page, 'start-blad');
});
