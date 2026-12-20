import { expect, test } from '@playwright/test';

/** The warning before unsaved work is lost, in both Gardeners' Area editors. */
const EDITORS = [
  { name: 'cards', path: '/gardeners-area/cards', open: '#ce-new', title: '#ce-editor [name=title]', back: '#ce-back', list: '#ce-list' },
  { name: 'events', path: '/gardeners-area/emails', open: '#pe-new', title: '#pe-editor [name=title]', back: '#pe-to-list', list: '#pe-list' },
];

for (const { name, path, open, title, back, list } of EDITORS) {
  test.describe(`unsaved changes, ${name}`, () => {
    const popup = (page) => page.getByRole('dialog', { name: 'You have unsaved changes' });
    const calendar = (page) => page.locator('.ga-nav [data-page=calendar]');

    test.beforeEach(async ({ page }) => {
      await page.goto(path);
      await page.locator(open).click();
    });

    test('asks before a link leaves, and stays or goes', async ({ page }) => {
      await page.locator(title).fill('Half written');
      await calendar(page).click();
      await popup(page).getByRole('button', { name: 'Keep editing' }).click();
      await expect(page.locator(title)).toHaveValue('Half written');
      await calendar(page).click();
      await page.keyboard.press('Escape');
      await expect(popup(page)).toBeHidden();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await calendar(page).click();
      await popup(page).getByRole('button', { name: 'Leave without saving' }).click();
      await expect(page).toHaveURL(/#calendar$/); // our popup only, not the browser's as well
    });

    test('asks before going back to the list, then no longer', async ({ page }) => {
      await page.locator(title).fill('Half written');
      await page.locator(back).click();
      await popup(page).getByRole('button', { name: 'Leave without saving' }).click();
      await expect(page.locator(list)).toBeVisible();
      await calendar(page).click();
      await expect(page).toHaveURL(/#calendar$/);
    });

    test('says nothing when nothing was changed', async ({ page }) => {
      await calendar(page).click();
      await expect(page).toHaveURL(/#calendar$/);
    });

    test("the browser asks when the tab is closed", async ({ page }) => {
      await page.locator(title).fill('Half written');
      const asked = page.waitForEvent('dialog');
      await page.close({ runBeforeUnload: true });
      const dialog = await asked;
      expect(dialog.type()).toBe('beforeunload');
      await dialog.accept();
    });
  });
}

// Saving is switched off on localhost, so these run the built pages under the real
// address. Every request is answered here: nothing reaches the live site.
test.describe('unsaved changes, after saving', () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (!url.pathname.includes('/api/')) return route.fulfill({ response: await route.fetch({ url: baseURL + url.pathname }) });
      if (req.method() !== 'PUT') return route.fulfill(url.pathname.split('/').length > 4 ? { status: 404, json: { error: 'not found' } } : { json: { cards: [], drafts: [], events: [] } });
      const body = req.postDataJSON();
      return route.fulfill({ json: { event: body, draft: body, card: body } });
    });
  });
  // The last page may still be loading when a test ends.
  test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));
  const leave = async (page) => {
    await page.locator('.ga-nav [data-page=calendar]').click();
    await expect(page).toHaveURL(/#calendar$/);
  };

  test('a saved event leaves without a question, a later change asks again', async ({ page }) => {
    await page.goto('https://tangogarden.de/gardeners-area/emails');
    await page.locator('#pe-new').click();
    for (const [name, value] of Object.entries({ title: 'Pop-up', slug: 'pop-up', start: '19:00', end: '21:00', place: 'Studio', address: 'Street 1, Köln' })) {
      await page.locator(`#pe-form [name=${name}]`).fill(value);
    }
    await page.locator('#pe-form [name=date]').evaluate((el) => {
      el.value = '2027-05-08';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.locator('#pe-form [type=submit]').click();
    await expect(page.locator('#pe-dialog-msg')).toContainText('Event saved');
    await page.locator('#pe-dialog').getByRole('button', { name: 'OK' }).click();
    await page.locator('#pe-form [name=place]').fill('Garden');
    await page.locator('.ga-nav [data-page=calendar]').click();
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await page.locator('#pe-form [name=place]').fill('Studio');
    await leave(page); // changed back: nothing to lose
  });

  test('a saved card draft leaves without a question', async ({ page }) => {
    await page.goto('https://tangogarden.de/gardeners-area/cards');
    await page.locator('#ce-new').click();
    await page.locator('#ce-editor [name=title]').fill('For Ana');
    await page.locator('#ce-save-draft').click();
    await expect(page.locator('#ce-done-msg')).toContainText('Draft saved');
    await page.locator('#ce-done').getByRole('button', { name: 'OK' }).click();
    await leave(page);
  });
});
