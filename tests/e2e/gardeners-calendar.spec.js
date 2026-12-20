import { expect, test } from '@playwright/test';

/**
 * The calendar of the Gardeners' Area. On localhost it runs on the real date
 * feeds, in memory, so these tests never reach Google.
 */
const nav = (page, name) => page.getByRole('navigation', { name: "Gardeners' Area" }).getByRole('link', { name });

test("every Gardeners' Area page has the same buttons, in the same place", async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 700 });
  const places = new Set();
  for (const name of ['Dashboard', 'Calendar', 'Cards', 'Event confirmations', 'Calendar', 'Dashboard']) {
    await (page.url() === 'about:blank' ? page.goto('/gardeners-area') : nav(page, name).click());
    await expect(nav(page, name)).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.ga-nav [aria-current]')).toHaveCount(1);
    await expect(page.locator('#gc:visible')).toHaveCount(name === 'Calendar' ? 1 : 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    places.add(JSON.stringify(await nav(page, 'Cards').boundingBox()));
  }
  expect([...places]).toHaveLength(1);
  await page.goBack();
  await expect(nav(page, 'Calendar')).toHaveAttribute('aria-current', 'page');
});

test.describe("Gardeners' Area calendar", () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-02-01T12:00:00+01:00'));
    await page.goto('/gardeners-area');
    await nav(page, 'Calendar').click();
    await expect(page.locator('#gc-status')).toContainText('Demo');
  });

  const day = (page, date) => page.locator('.gc-cell:visible').filter({ has: page.getByRole('button', { name: `${date}: add an entry` }) });

  test('swaps the numbers for the calendar and back', async ({ page }) => {
    await expect(page).toHaveURL(/#calendar$/);
    await expect(page.locator('#gd-visits')).toBeHidden();
    await expect(page.locator('#gc-title')).toHaveText('February 2027');
    await page.reload();
    await expect(page.locator('#gc')).toBeVisible();
    await nav(page, 'Dashboard').click();
    await expect(page).toHaveURL(/gardeners-area$/);
    await expect(page.locator('#gc')).toBeHidden();
    await expect(page.locator('#gd-visits')).toBeVisible();
    await expect(page.locator('#gd-trend svg')).toBeVisible();
  });

  test('warns about the classes on Weiberfastnacht', async ({ page }) => {
    const cell = day(page, 'Thursday 4 February');
    await expect(cell).toContainText('Weiberfastnacht');
    await expect(cell.locator('.gc-entry')).toHaveCount(2);
    await expect(cell.getByRole('img', { name: 'On Weiberfastnacht' })).toHaveCount(2);
    await expect(page.locator('#gc-clash-list')).toContainText('Weiberfastnacht');
  });

  test('shows the year and opens a month from it', async ({ page }) => {
    await page.getByRole('button', { name: 'Year', exact: true }).click();
    await expect(page.locator('.gc-mini')).toHaveCount(12);
    // The switch shows the view, and is not one of the dashboard's period buttons.
    await expect(page.locator('#gc [data-view=year]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#gc [data-view=month]')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('[data-days="28"]')).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: /^April 2027, 2 entries/ }).click();
    await expect(page.locator('#gc-title')).toHaveText('April 2027');
  });

  test('website dates can be read but not changed', async ({ page }) => {
    await day(page, 'Thursday 4 February').locator('.gc-entry').first().click();
    await expect(page.locator('#gc-source')).toContainText("website's own dates");
    await expect(page.locator('#gc-save')).toBeHidden();
    await expect(page.locator('#gc-delete')).toBeHidden();
    await expect(page.locator('#gc-form [name=title]')).toBeDisabled();
  });

  test('adds a series, changes later dates and deletes one', async ({ page }) => {
    await page.locator('#gc-add').click();
    const form = page.locator('#gc-form');
    await form.locator('[name=date]').fill('2027-02-02');
    await page.locator('#gc-save').click();
    await expect(page.locator('#gc-error')).toContainText('title');
    await form.locator('[name=title]').fill('Technique class');
    await form.locator('[name=repeat]').selectOption('weekly');
    await expect(form.locator('[name=until]')).toBeHidden();
    await form.locator('[name=times]').fill('3');
    await expect(page.locator('#gc-hint')).toContainText('3 dates, the last one on 16 February');
    await form.locator('[name=ends]').selectOption('until');
    await form.locator('[name=until]').fill('2027-02-23');
    await expect(page.locator('#gc-hint')).toContainText('4 dates');
    await expect(page.locator('#gc-hint')).toContainText('Veilchendienstag');
    await page.locator('#gc-save').click();
    await expect(page.locator('#gc-dialog')).toBeHidden();
    const mine = page.locator('.gc-entry:visible', { hasText: 'Technique' });
    await expect(mine).toHaveCount(4);

    await mine.nth(2).click();
    await form.locator('[name=title]').fill('Technique lab');
    await expect(page.locator('#gc-scope-title')).toHaveText('Date 3 of 4 in this series');
    await expect(form.locator('[name=count]')).toBeHidden();
    await form.getByText('Change this and all later dates').click();
    await expect(form.locator('[name=count]')).toHaveValue('2');
    await page.locator('#gc-save').click();
    await expect(page.locator('.gc-entry:visible', { hasText: 'Technique lab' })).toHaveCount(2);

    await mine.nth(1).click();
    await page.locator('#gc-delete').click();
    await expect(page.locator('#gc-delete')).toHaveText('Really delete only Tue 9 Feb?');
    await page.locator('#gc-delete').click();
    await expect(mine).toHaveCount(3);
    await expect(page.locator('#gc-done')).toContainText('Deleted: Technique class, Tue, 9 February 2027.');

    // Move the series from Tuesday to Wednesday, with one date less.
    await mine.nth(0).click();
    await form.getByText('Change this and all later dates').click();
    await form.locator('[name=date]').fill('2027-02-03');
    await form.locator('[name=count]').fill('2');
    await expect(page.locator('#gc-hint')).toContainText('2 dates, the last one on 17 February');
    await expect(page.locator('#gc-hint')).toContainText('The last date of the series will be deleted.');
    await page.locator('#gc-save').click();
    await expect(mine).toHaveCount(2);
    await expect(day(page, 'Wednesday 3 February')).toContainText('Technique class');
  });

  test('plans a date, shows where it went and confirms it', async ({ page }) => {
    const form = page.locator('#gc-form');
    await page.locator('#gc-add').click();
    await form.locator('[name=title]').fill('Summer milonga');
    await form.locator('[name=date]').fill('2027-06-12');
    await form.getByText('Planned, not confirmed yet').click();
    await page.locator('#gc-save').click();
    await expect(page.locator('#gc-done')).toContainText('Added: Summer milonga, Sat, 12 June 2027.');
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(page.locator('#gc-title')).toHaveText('June 2027');
    const mine = page.locator('.gc-entry:visible', { hasText: 'Summer milonga' });
    await expect(mine).toContainText('(planned)');
    await expect(mine).toHaveClass(/is-planned/);
    // In the year the pale day has a dark number.
    await page.locator('[data-view=year]').click();
    await expect(page.locator('.gc-mini-num.is-planned')).toHaveText('12');
    await expect(page.locator('.gc-mini-num.is-planned')).not.toHaveCSS('color', 'rgb(255, 255, 255)');
    await page.locator('[data-view=month]').click();
    await mine.click();
    await form.getByText('Planned, not confirmed yet').click();
    await page.locator('#gc-save').click();
    await expect(mine).not.toContainText('planned');
  });

  test('never calls a month empty while it is loading or failed to load', async ({ page }) => {
    let answer;
    await page.route('**/assets/data/practicas.json', (route) => new Promise((done) => (answer = done)).then(() => route.abort()));
    await page.reload();
    await page.locator('#gc-next').click();
    await page.locator('#gc-next').click();
    await page.locator('#gc-next').click();
    await page.locator('#gc-next').click();
    await page.locator('#gc-next').click();
    await page.locator('#gc-next').click();
    await page.locator('#gc-next').click();
    await expect(page.locator('#gc-title')).toHaveText('September 2027');
    await expect(page.locator('.gc-none')).toHaveCount(0);
    answer();
    await expect(page.locator('#gc-status')).toContainText("Couldn't load");
    await expect(page.locator('.gc-none')).toHaveCount(0);
  });

  test('fits the screen from 320px, in both views and the form', async ({ page }) => {
    for (const width of [320, 375, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      if (width >= 768) {
        const tops = await page.locator('.ga-nav > *').evaluateAll((all) => all.map((b) => Math.round(b.getBoundingClientRect().top)));
        expect(new Set(tops).size, `header buttons on one line at ${width}px`).toBe(1);
      }
      for (const view of ['Month', 'Year']) {
        await page.getByRole('button', { name: view, exact: true }).click();
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(over, `${view} at ${width}px`).toBeLessThanOrEqual(0);
      }
      await page.locator('#gc-add').click();
      const over = await page.locator('#gc-dialog').evaluate((d) => d.scrollWidth - d.clientWidth);
      expect(over, `form at ${width}px`).toBeLessThanOrEqual(0);
      await page.locator('#gc-close').click();
    }
  });
});
