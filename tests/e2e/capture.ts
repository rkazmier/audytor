import { expect, type Page } from '@playwright/test';

/** Najmniejszy wspierany ekran oraz ten sam ekran przy powiększeniu 200% (DESIGN.md, „Layout”). */
const views = [
  { suffix: '1280', width: 1280, height: 800 },
  { suffix: 'zoom200', width: 640, height: 400 },
] as const;

/**
 * Zapisuje zrzuty ekranu do `screenshots/` i pilnuje, żeby strona nie przewijała się w poziomie.
 * Nazwa: `<ekran>-<stan>`, małe litery bez polskich znaków, np. `ksiegi-blad`.
 */
export async function capture(page: Page, name: string): Promise<void> {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) throw new Error(`Niedozwolona nazwa zrzutu: ${name}`);
  const original = page.viewportSize();
  for (const view of views) {
    await page.setViewportSize({ width: view.width, height: view.height });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `screenshots/${name}-${view.suffix}.png`, fullPage: true, animations: 'disabled' });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `${name}-${view.suffix}: strona przewija się w poziomie`).toBeLessThanOrEqual(0);
  }
  if (original) await page.setViewportSize(original);
}
