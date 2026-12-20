import { expect, test } from '@playwright/test';

/**
 * Uploading a sign-up list in Event confirmations. Sending is switched off on
 * localhost, so the built page runs under the real address with every request
 * answered here: nothing reaches the live site, and no email is ever sent.
 */
const EVENT = { slug: 'pop-up', title: 'Pop-up', date: '2027-05-08', start: '19:00', end: '21:00', place: 'Studio', checklist: ['Arrive early.'], updated: 'v1' };

test.describe('sending event confirmations', () => {
  let sends;
  let known;
  let failSend;
  test.beforeEach(async ({ page, baseURL }) => {
    sends = [];
    known = ['ana@example.com'];
    failSend = false;
    await page.clock.install({ time: new Date('2027-04-01T12:00:00+02:00') });
    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (!url.pathname.includes('/api/')) return route.fulfill({ response: await route.fetch({ url: baseURL + url.pathname }) });
      const last = url.pathname.split('/').pop();
      const body = req.method() === 'GET' ? null : req.postDataJSON();
      if (last === 'events') return route.fulfill({ json: { events: [EVENT] } });
      if (last === 'test') return route.fulfill({ json: { ok: true, to: 'team@tangogarden.de' } });
      if (last === 'sent-counts') return route.fulfill({ json: { counts: {} } });
      if (last === 'check') {
        return route.fulfill({ json: { fresh: body.recipients.filter((r) => !known.includes(r)), contacted: body.recipients.filter((r) => known.includes(r)) } });
      }
      if (last === 'send') {
        if (failSend) return route.fulfill({ status: 502, json: { error: 'The mailer could not do it.' } });
        sends.push(body);
        return route.fulfill({ json: { sent: body.recipients, skipped: [], failed: [] } });
      }
      return route.fulfill({ json: { event: EVENT } });
    });
    await page.goto('https://tangogarden.de/gardeners-area/emails');
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
  });
  test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

  const upload = (page, addresses) =>
    page.locator('#pe-sheet').setInputFiles({ name: 'list.csv', mimeType: 'text/csv', buffer: Buffer.from(`Name,Email\n${addresses.map((a) => `X,${a}`).join('\n')}`) });
  const message = (page) => page.locator('#pe-dialog-msg');
  const sendButton = (page) => page.locator('#pe-send');

  test('an upload only fills the list; Send N emails sends to the new ones', async ({ page }) => {
    await upload(page, ['ana@example.com', 'new@uni.de']);
    await expect(page.locator('#pe-status')).toContainText('1 already got this email, 1 is new.');
    await expect(sendButton(page)).toHaveText('Send 1 email');
    await page.clock.runFor(30000);
    expect(sends).toEqual([]);
    await sendButton(page).click();
    await expect(message(page)).toHaveText('Sent to 1 person.');
    expect(sends).toEqual([{ recipients: ['new@uni.de'], again: false, updated: 'v1' }]);
    await page.locator('#pe-dialog').getByRole('button', { name: 'OK' }).click();
    await expect(sendButton(page)).toHaveText('No one new');
  });

  test('typed addresses work the same, and nothing goes while typing', async ({ page }) => {
    await page.locator('#pe-recipients').fill('new@uni.de\nnext@uni.de');
    await page.locator('#pe-form [name=place]').click();
    await page.clock.runFor(30000);
    expect(sends).toEqual([]);
    await expect(sendButton(page)).toHaveText('Send 2 emails');
    await sendButton(page).click();
    await expect(message(page)).toHaveText('Sent to 2 people.');
    expect(sends[0].recipients).toEqual(['new@uni.de', 'next@uni.de']);
  });

  test('Send to me sends only the test, to me', async ({ page }) => {
    await page.locator('#pe-recipients').fill('new@uni.de');
    await page.getByRole('button', { name: 'Send to me' }).click();
    await expect(message(page)).toHaveText('Test email sent to team@tangogarden.de, with [TEST] in the subject.');
    expect(sends).toEqual([]);
  });

  test('no one new: nothing is sent', async ({ page }) => {
    await page.locator('#pe-recipients').fill('ana@example.com');
    await sendButton(page).click();
    await expect(message(page)).toContainText('No one new');
    expect(sends).toEqual([]);
  });

  test('people who already got it only with the box ticked', async ({ page }) => {
    await page.locator('#pe-recipients').fill('ana@example.com');
    await page.locator('#pe-again').check();
    await sendButton(page).click();
    await expect(message(page)).toHaveText('Sent to 1 person.');
    expect(sends[0].again).toBe(true);
    await expect(page.locator('#pe-again')).not.toBeChecked();
  });

  test('the popup keeps one size from saving to sent', async ({ page }) => {
    await page.locator('#pe-recipients').fill('new@uni.de');
    const size = async () => {
      const { width, height } = await page.locator('#pe-dialog').boundingBox();
      return `${Math.round(width)}x${Math.round(height)}`;
    };
    let release;
    await page.route('**/send', (route) => new Promise((r) => (release = r)).then(() => route.fallback()));
    await sendButton(page).click();
    await expect(message(page)).toContainText('Sending: 0 of 1');
    const busy = await size();
    release();
    await expect(message(page)).toHaveText('Sent to 1 person.');
    expect(await size()).toBe(busy);
  });

  test('a long list goes in parts, and an error says what is certain', async ({ page }) => {
    await upload(page, Array.from({ length: 45 }, (_, i) => `p${i}@example.com`));
    await sendButton(page).click();
    await expect(message(page)).toHaveText('Sent to 45 people.');
    expect(sends.map((s) => s.recipients.length)).toEqual([20, 20, 5]);
    await page.locator('#pe-dialog').getByRole('button', { name: 'OK' }).click();
    failSend = true;
    await page.locator('#pe-recipients').fill('late@example.com');
    await sendButton(page).click();
    await expect(message(page)).toContainText('Sent to 0 people for sure');
  });
});
