import { describe, expect, it, vi } from 'vitest';
import QRCode from 'qrcode';
import { EXAMPLE_CARDS, cardMarkup, cardPage, invoiceAmount, validateCard } from '../../workers/gardeners-api/cards.js';
import { qrSvg } from '../../src/lib/qr-style.js';
import { cardEmail } from '../../src/lib/card-emails.js';
import { giftCards } from '../../src/data/giftCards.js';

// The cards API sits behind the same Access check as the dashboard; that check
// has its own tests (gardeners-report.test.js). Here: signed in unless a test
// sends the "x-test-anon" header.
vi.mock('../../workers/gardeners-api/access.js', () => ({
  verifyAccess: async (request) => (request.headers.get('x-test-anon') ? null : 'team@tangogarden.de'),
}));
const { default: worker } = await import('../../workers/gardeners-api/worker.js');

const jini = {
  slug: 'for-my-jini',
  kicker: 'Day 2',
  title: 'For my Jini',
  greeting: 'Dear Jini,',
  message: 'First paragraph.\n\nSecond paragraph.',
  ask: 'Will you dance with me?',
  signoff: 'Yours,',
  signature: 'Duc',
  footer: 'Wed 2 Dec · 19:30 · Tango Garden',
  font: 'mixed',
  detailsLabel: 'See your gift',
  detailsUrl: '/pages/you-ve-got-tango#class-pass',
  senderName: 'Duc',
  recipientName: 'Jini',
  product: 'class-pass',
  invoiceEmail: 'duc@example.com',
};

/** In-memory stand-in for the CARDS KV namespace. */
function fakeKv() {
  const store = new Map();
  return {
    store,
    async get(key, type) {
      const v = store.get(key);
      return v === undefined ? null : type === 'json' ? JSON.parse(v.value) : v.value;
    },
    async put(key, value, opts = {}) {
      store.set(key, { value, metadata: opts.metadata });
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix }) {
      const keys = [...store].filter(([k]) => k.startsWith(prefix)).map(([name, v]) => ({ name, metadata: v.metadata }));
      return { keys, list_complete: true };
    },
  };
}

const call = (env, path, init = {}) => worker.fetch(new Request(`https://tangogarden.de${path}`, init), env, {});
const put = (env, card, headers = {}) =>
  call(env, `/gardeners-area/api/cards/${card.slug}`, {
    method: 'PUT',
    headers: { origin: 'https://tangogarden.de', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(card),
  });

describe('validateCard', () => {
  it('accepts a full card and keeps its words', () => {
    const { card } = validateCard(jini);
    expect(card).toMatchObject(jini);
  });

  it('rejects addresses that are not simple slugs', () => {
    // Upper case is simply lowered; anything else that isn't a plain slug is refused.
    expect(validateCard({ ...jini, slug: 'For-My-Jini' }).card.slug).toBe('for-my-jini');
    for (const slug of ['', 'for--jini', '-jini', 'jini/../x', 'für-jini', 'jini_2']) {
      expect(validateCard({ ...jini, slug }), slug).toHaveProperty('error');
    }
  });

  it('needs a title and a message', () => {
    expect(validateCard({ ...jini, title: ' ' })).toHaveProperty('error');
    expect(validateCard({ ...jini, message: '' })).toHaveProperty('error');
  });

  it('needs the order: buyer, recipient, gift and invoice email; the card email is optional', () => {
    for (const key of ['senderName', 'recipientName', 'product', 'invoiceEmail']) {
      expect(validateCard({ ...jini, [key]: '' }), key).toHaveProperty('error');
    }
    expect(validateCard({ ...jini, product: 'not-a-gift' })).toHaveProperty('error');
    expect(validateCard({ ...jini, cardEmail: '' })).toHaveProperty('card');
  });

  it("points the button after opening at the gift's part of the You've Got Tango page", () => {
    const { card } = validateCard({ ...jini, product: 'class-1', detailsUrl: 'https://evil.example/x' });
    expect(card).toMatchObject({ detailsLabel: 'See your gift', detailsUrl: '/pages/you-ve-got-tango#class-1' });
  });

  it('falls back to the mixed font for anything unknown', () => {
    expect(validateCard({ ...jini, font: 'comic-sans' }).card.font).toBe('mixed');
  });
});

describe('card markup', () => {
  it('escapes everything a person typed', () => {
    const html = cardPage({ ...jini, title: '<script>alert(1)</script>', message: '<img src=x onerror=alert(1)>' });
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
  });

  it('turns blank lines into paragraphs', () => {
    expect(cardMarkup(jini).match(/tgc-body/g)).toHaveLength(2);
  });

  it('hides the details button until the card is opened, and drops it without a page', () => {
    expect(cardMarkup(jini)).toContain('<p class="tgc-after" hidden>');
    expect(cardMarkup({ ...jini, detailsUrl: '' })).not.toContain('tgc-after');
  });

  it('loads no inline script or style and nothing from another host', () => {
    const html = cardPage(jini);
    expect(html).not.toMatch(/<script>|<style|style="/);
    expect(html).not.toMatch(/(src|href)="(https?:)?\/\//);
  });
});

describe('card language', () => {
  it('is English unless the card says German', () => {
    expect(validateCard(jini).card.lang).toBe('en');
    expect(validateCard({ ...jini, lang: 'fr' }).card.lang).toBe('en');
    const html = cardPage(jini); // a card saved before the option existed
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('Tap to open');
  });

  it('turns the words around a German card and its gift link German', () => {
    const { card } = validateCard({ ...jini, lang: 'de' });
    expect(card).toMatchObject({ lang: 'de', detailsUrl: '/de/pages/you-ve-got-tango#class-pass' });
    expect(validateCard({ ...jini, lang: 'de', product: 'private-class' }).card.detailsUrl).toBe('/de/pages/private-classes');
    const html = cardPage(card);
    expect(html).toContain('<html lang="de">');
    expect(html).toContain('Zum Öffnen tippen');
    expect(html).toContain('Dein Geschenk ansehen');
    expect(html).toContain('class="tgc-home" href="/de"');
    expect(html).not.toMatch(/Tap to open|See your gift|Open the card|Close the card/);
  });

  it('writes the card email in the language of the card', () => {
    const { subject, html } = cardEmail({ ...jini, lang: 'de' }, { qr: true, front: true });
    expect(subject).toBe('Duc hat dir eine kleine Tango-Karte geschickt');
    expect(html).toContain('Hallo Jini,');
    expect(html).toContain('Bis bald im Garten');
    expect(html).not.toMatch(/Questions\?|See you|Dear|Tap the card/);
    expect(cardEmail(jini).html).toContain('See you in the garden');
  });
});

describe('cards Worker', () => {
  it('publishes, serves, lists and deletes a card', async () => {
    const env = { CARDS: fakeKv() };
    expect((await put(env, jini)).status).toBe(200);

    const page = await call(env, '/card/for-my-jini');
    expect(page.status).toBe(200);
    expect(page.headers.get('x-robots-tag')).toMatch(/noindex/);
    expect(page.headers.get('content-security-policy')).toMatch(/default-src 'self'/);
    const html = await page.text();
    expect(html).toContain('For my Jini');
    expect(html).toContain('<meta name="robots" content="noindex, nofollow" />');

    const list = await (await call(env, '/gardeners-area/api/cards')).json();
    expect(list.cards).toEqual([expect.objectContaining({ slug: 'for-my-jini', title: 'For my Jini' })]);

    const del = await call(env, '/gardeners-area/api/cards/for-my-jini', {
      method: 'DELETE',
      headers: { origin: 'https://tangogarden.de' },
    });
    expect(del.status).toBe(200);
    const gone = await call(env, '/card/for-my-jini');
    expect(gone.status).toBe(404);
    const text = await gone.text();
    expect(text).toContain('This card has been opened');
    // A way to tell us if the card went too early, naming the card.
    expect(text).toContain("Think something's wrong with your card? Let us know.");
    expect(text).toContain('https://wa.me/491602368723?text=');
    expect(text).toContain(encodeURIComponent('tangogarden.de/card/for-my-jini'));
  });

  it('always opens the example cards: nothing can delete or replace them', async () => {
    const env = { CARDS: fakeKv() };
    for (const [slug, card] of Object.entries(EXAMPLE_CARDS)) {
      await call(env, `/gardeners-area/api/cards/${slug}`, { method: 'DELETE', headers: { origin: 'https://tangogarden.de' } });
      expect((await put(env, { ...jini, slug })).status).toBe(400);
      for (const e of [env, {}]) {
        const res = await call(e, `/card/${slug}`);
        expect(res.status).toBe(200);
        const html = await res.text();
        expect(html).toContain(card.title);
        expect(html).toContain(card.kicker);
        expect(html).toContain(`<html lang="${card.lang}">`);
        expect(html).not.toContain('has been opened');
      }
    }
  });

  it('saves unfinished drafts, shows them only behind Access, and removes one when it is published', async () => {
    const env = { CARDS: fakeKv() };
    const id = '3f2b8c1e-0d4a-4c57-9a55-0c8f6f1b2d11';
    const path = `/gardeners-area/api/card-drafts/${id}`;
    const origin = { origin: 'https://tangogarden.de' };
    const save = (body, headers = origin) => call(env, path, { method: 'PUT', headers, body: JSON.stringify(body) });

    expect((await save({})).status).toBe(400); // nothing written yet
    expect((await save({ title: 'x' }, { ...origin, 'x-test-anon': '1' })).status).toBe(401);
    expect((await save({ title: 'x' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect(env.CARDS.store.size).toBe(0);

    // Half a card, with an email still being typed and the address already filled in.
    expect((await save({ title: 'For my Jini', slug: 'for-my-jini', invoiceEmail: 'duc@' })).status).toBe(200);
    expect((await call(env, path, { headers: { 'x-test-anon': '1' } })).status).toBe(401);
    expect((await (await call(env, path)).json()).card).toMatchObject({ title: 'For my Jini', invoiceEmail: 'duc@' });
    const list = async () => (await call(env, '/gardeners-area/api/cards')).json();
    expect(await list()).toMatchObject({ cards: [], drafts: [{ id, title: 'For my Jini' }] });
    for (const p of ['for-my-jini', id]) expect((await call(env, `/card/${p}`)).status).toBe(404);

    // A refused publish keeps the draft; a good one replaces it.
    expect((await put(env, { ...jini, message: '', draft: id })).status).toBe(400);
    expect((await list()).drafts).toHaveLength(1);
    const { card } = await (await put(env, { ...jini, draft: id })).json();
    expect(card).not.toHaveProperty('draft');
    expect(await list()).toMatchObject({ cards: [{ slug: 'for-my-jini' }], drafts: [] });

    await save({ title: 'Another' });
    await call(env, path, { method: 'DELETE', headers: origin });
    expect((await list()).drafts).toEqual([]);
  });

  it('keeps the first publication date when a card is republished', async () => {
    const env = { CARDS: fakeKv() };
    const first = (await (await put(env, jini)).json()).card;
    await new Promise((r) => setTimeout(r, 5));
    const again = (await (await put(env, { ...jini, message: 'Edited.' })).json()).card;
    expect(again.published).toBe(first.published);
    expect(again.updated > first.updated).toBe(true);
    const { cards } = await (await call(env, '/gardeners-area/api/cards')).json();
    expect(cards[0].published).toBe(first.published);
  });

  it('shows the friendly page for unknown and malformed addresses', async () => {
    const env = { CARDS: fakeKv() };
    for (const path of ['/card/nobody', '/card/Bad_Slug', '/card/']) {
      const res = await call(env, path);
      expect(res.status, path).toBe(404);
      expect(await res.text()).toContain('This card has been opened');
    }
  });

  it('keeps the API behind Access', async () => {
    const env = { CARDS: fakeKv() };
    expect((await call(env, '/gardeners-area/api/cards', { headers: { 'x-test-anon': '1' } })).status).toBe(401);
    expect((await put(env, jini, { 'x-test-anon': '1' })).status).toBe(401);
    expect(env.CARDS.store.size).toBe(0);
  });

  it('refuses writes from another site', async () => {
    const env = { CARDS: fakeKv() };
    expect((await put(env, jini, { origin: 'https://evil.example' })).status).toBe(403);
    expect(env.CARDS.store.size).toBe(0);
  });

  it('refuses invalid cards and a slug that does not match the address', async () => {
    const env = { CARDS: fakeKv() };
    expect((await put(env, { ...jini, message: '' })).status).toBe(400);
    const res = await call(env, '/gardeners-area/api/cards/someone-else', {
      method: 'PUT',
      headers: { origin: 'https://tangogarden.de' },
      body: JSON.stringify(jini),
    });
    expect(res.status).toBe(400);
  });

  it('says clearly when the KV namespace is not set up yet', async () => {
    expect((await call({}, '/gardeners-area/api/cards')).status).toBe(503);
    expect((await call({}, '/card/for-my-jini')).status).toBe(404);
  });
});

describe('qrSvg', () => {
  it('draws one dot per dark module outside the three eyes', () => {
    const url = 'https://tangogarden.de/card/for-my-jini';
    const qr = QRCode.create(url, { errorCorrectionLevel: 'M' });
    const n = qr.modules.size;
    let expected = 0;
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++) {
        const eye = (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7);
        if (qr.modules.get(r, c) && !eye) expected++;
      }
    const svg = qrSvg(url);
    expect(svg.match(/rx="0\.14"/g)).toHaveLength(expected);
    expect(svg.match(/<circle /g)).toHaveLength(3);
    expect(svg).toContain('#576D1F');
  });
});

describe('order fields', () => {
  it('checks the emails and the gift, and keeps them private', () => {
    expect(validateCard({ ...jini, invoiceEmail: 'not-an-email' })).toHaveProperty('error');
    const { card } = validateCard({ ...jini, product: 'practica-4', invoiceEmail: 'Duc@Example.com', senderName: 'Duc' });
    expect(card).toMatchObject({ product: 'practica-4', invoiceEmail: 'duc@example.com', paid: true });
    expect(validateCard({ ...jini, product: 'free-lunch' })).toHaveProperty('error');
    const html = cardPage(card);
    expect(html).not.toContain('duc@example.com');
  });
});

describe('custom invoice amount', () => {
  it('reads euros with a dot or a comma, and leaves empty for the gift price', () => {
    expect(invoiceAmount('')).toBe('');
    expect(invoiceAmount(undefined)).toBe('');
    expect(invoiceAmount('52,5')).toBe('52.50');
    expect(invoiceAmount('€ 30')).toBe('30.00');
    expect(invoiceAmount(25)).toBe('25.00');
  });
  it('refuses amounts that are not sensible', () => {
    for (const v of ['0', '0.50', '1001', '12.345', 'abc', '-5', '1e3']) expect(invoiceAmount(v)).toBeNull();
    expect(validateCard({ ...jini, amount: 'abc' })).toHaveProperty('error');
    expect(validateCard({ ...jini, amount: '45' }).card.amount).toBe('45.00');
  });
});

describe('invoice and card emails', () => {
  const order = {
    ...jini,
    senderName: 'Duc',
    recipientName: 'Jini',
    product: 'practica-4',
    invoiceEmail: 'duc@example.com',
    cardEmail: 'jini@example.com',
  };
  const mailEnv = (mailer) => {
    vi.stubGlobal('fetch', mailer);
    return { CARDS: fakeKv(), CARD_MAIL_URL: 'https://script.example/exec', CARD_MAIL_SECRET: 's3cret' };
  };
  const send = (env, slug, body) =>
    call(env, `/gardeners-area/api/cards/${slug}/send`, {
      method: 'POST',
      headers: { origin: 'https://tangogarden.de' },
      body: JSON.stringify(body),
    });

  it('sends the invoice with a PDF and the card with its QR code', async () => {
    const posted = [];
    const env = mailEnv(async (url, init) => {
      posted.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true }));
    });
    await put(env, order);
    const res = await send(env, 'for-my-jini', { invoice: true, card: true, qrPng: 'iVBORw0KGgo=', frontPng: 'iVBORw0KGgo=' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invoice).toBe('TG-GIFTCARD-001');

    const { secret, messages } = posted[0];
    expect(secret).toBe('s3cret');
    const [invoice, card] = messages;
    expect(invoice).toMatchObject({ kind: 'invoice', to: 'duc@example.com' });
    expect(invoice.pdf.name).toBe('Tango-Garden-Invoice-TG-GIFTCARD-001.pdf');
    expect(invoice.pdf.html).toContain('§ 19 UStG');
    expect(invoice.pdf.html).toContain('Domagkstraße 6');
    expect(invoice.pdf.html).toContain('€40.00');
    expect(invoice.pdf.html).toContain('Garden Practica, 4-Practica Pass (for Jini)');
    expect(card).toMatchObject({ kind: 'card', to: 'jini@example.com', subject: 'Duc sent you a little tango card' });
    expect(card.html).toContain('https://tangogarden.de/card/for-my-jini');
    expect(card.attachments[0]).toMatchObject({ name: 'qr-for-my-jini.png', mimeType: 'image/png' });
    // A new address per send (?v=…), so Gmail's image cache never shows an older image.
    expect(card.html).toMatch(/src="https:\/\/tangogarden\.de\/card\/for-my-jini\/qr\.png\?v=[a-z0-9]+"/);
    expect(card.html).toMatch(/src="https:\/\/tangogarden\.de\/card\/for-my-jini\/front\.png\?v=[a-z0-9]+"/);
    expect(card.html).not.toContain('Is there a gift');
    expect(invoice.html).toContain("Jini's card is ready");
    expect(invoice.html).toContain('16 weeks for the 4 practicas');

    // The QR image the email shows is served from the site.
    expect((await call(env, '/card/for-my-jini/front.png')).status).toBe(200);
    const qr = await call(env, '/card/for-my-jini/qr.png?v=abc');
    expect(qr.status).toBe(200);
    expect(qr.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await qr.arrayBuffer()).slice(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));

    // The invoice is kept on its own, and survives deleting the card; the QR image goes with the card.
    await call(env, '/gardeners-area/api/cards/for-my-jini', { method: 'DELETE', headers: { origin: 'https://tangogarden.de' } });
    expect(env.CARDS.store.has('invoice:TG-GIFTCARD-001')).toBe(true);
    expect((await call(env, '/card/for-my-jini/qr.png')).status).toBe(404);
    expect((await call(env, '/card/for-my-jini/front.png')).status).toBe(404);
    vi.unstubAllGlobals();
  });

  it('puts the student price on the invoice', async () => {
    const posted = [];
    const env = mailEnv(async (url, init) => {
      posted.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true }));
    });
    const saved = await (await put(env, { ...order, product: 'practica-4-student' })).json();
    expect(saved.card.detailsUrl).toBe('/pages/you-ve-got-tango#practica-4');
    expect((await send(env, 'for-my-jini', { invoice: true })).status).toBe(200);
    const [invoice] = posted[0].messages;
    const reduced = giftCards.find((g) => g.slug === 'practica-4').reduced;
    for (const html of [invoice.html, invoice.pdf.html]) {
      expect(html).toContain('Garden Practica, 4-Practica Pass, student / 28 or under');
      expect(html).toContain(`€${reduced}.00`);
      expect(html).not.toContain('€40.00');
    }
    expect(invoice.html).toContain('16 weeks for the 4 practicas');
    vi.unstubAllGlobals();
  });

  it('puts a custom amount on the invoice instead of the gift price, and lists it', async () => {
    const posted = [];
    const env = mailEnv(async (url, init) => {
      posted.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true }));
    });
    await put(env, { ...order, amount: '52,5' });
    expect((await send(env, 'for-my-jini', { invoice: true })).status).toBe(200);
    const [invoice] = posted[0].messages;
    for (const html of [invoice.html, invoice.pdf.html]) {
      expect(html).toContain('€52.50');
      expect(html).not.toContain('€40.00');
    }
    expect(JSON.parse(env.CARDS.store.get('invoice:TG-GIFTCARD-001').value).amount).toBe(52.5);
    const { cards } = await (await call(env, '/gardeners-area/api/cards')).json();
    expect(cards[0].amount).toBe('52.50');

    vi.unstubAllGlobals();
  });

  it('corrects an issued invoice when resent: same number, says what it replaces, keeps the original', async () => {
    const posted = [];
    const env = mailEnv(async (url, init) => {
      posted.push(JSON.parse(init.body).messages[0]);
      return new Response(JSON.stringify({ ok: true }));
    });
    const kept = (key) => JSON.parse(env.CARDS.store.get(key).value);
    const wrong = { ...order, product: 'private-class-couple' };
    await put(env, wrong);
    await send(env, 'for-my-jini', { invoice: true });

    // Resent unchanged (or with only other words or another address): the same invoice, not a correction.
    await put(env, { ...wrong, message: 'Edited.', invoiceEmail: 'new@example.com' });
    await send(env, 'for-my-jini', { invoice: true });
    expect(posted[1].to).toBe('new@example.com');
    expect(posted[1].pdf.html).not.toContain('orrected');

    await put(env, { ...wrong, amount: '100', duration: '90' });
    const fixed = await (await send(env, 'for-my-jini', { invoice: true })).json();
    expect(fixed.invoice).toBe('TG-GIFTCARD-001');
    expect(posted[2].subject).toBe('Your corrected Tango Garden invoice TG-GIFTCARD-001');
    expect(posted[2].pdf.name).toBe('Tango-Garden-Invoice-TG-GIFTCARD-001-corrected.pdf');
    for (const html of [posted[2].html, posted[2].pdf.html]) {
      expect(html).toContain('This corrected invoice replaces invoice TG-GIFTCARD-001 of ');
      expect(html).toContain('Private Class (90 minutes), couple');
      expect(html).toContain('€100.00');
      expect(html).not.toContain('€80.00');
    }
    expect(posted[2].html).toContain('The class is 90 minutes with');
    expect(kept('invoice:TG-GIFTCARD-001')).toMatchObject({ amount: 80 });
    expect(kept('invoice:TG-GIFTCARD-001:corrected-1')).toMatchObject({ amount: 100 });

    // Resending the corrected one doesn't correct it again; a further change does.
    await send(env, 'for-my-jini', { invoice: true });
    expect(env.CARDS.store.has('invoice:TG-GIFTCARD-001:corrected-2')).toBe(false);
    await put(env, { ...wrong, amount: '110', duration: '90' });
    await send(env, 'for-my-jini', { invoice: true });
    expect(kept('invoice:TG-GIFTCARD-001:corrected-2').amount).toBe(110);
    expect(await env.CARDS.get('invoice-seq:giftcard')).toBe('1');
    vi.unstubAllGlobals();
  });

  it('sells a special class at its own price and length', async () => {
    const posted = [];
    const env = mailEnv(async (url, init) => {
      posted.push(JSON.parse(init.body).messages[0]);
      return new Response(JSON.stringify({ ok: true }));
    });
    const special = { ...order, product: 'special-class' };
    expect((await (await put(env, special)).json()).error).toMatch(/custom amount/);
    const { card } = await (await put(env, { ...special, amount: '120', duration: '120', lang: 'de' })).json();
    expect(card).toMatchObject({ detailsUrl: '/de/pages/classes', detailsLabel: 'Unsere Kurse ansehen' });
    await send(env, 'for-my-jini', { invoice: true });
    for (const html of [posted[0].html, posted[0].pdf.html]) {
      expect(html).toContain('Special Class (2 hours)');
      expect(html).toContain('€120.00');
    }
    expect(posted[0].html).not.toContain('up to 3 years');
    vi.unstubAllGlobals();
  });

  it('takes a duration only for classes whose length can vary, and then needs its price', () => {
    const at = (o) => validateCard({ ...order, ...o });
    expect(at({ duration: '90' }).card.duration).toBe(''); // a pass has no length of its own
    expect(at({ product: 'private-class', duration: '60' }).card.duration).toBe('60');
    expect(at({ product: 'private-class', duration: '90' }).error).toMatch(/custom amount/);
    for (const duration of ['5', '601', 'abc', '1.5']) expect(at({ product: 'private-class', amount: '90', duration })).toHaveProperty('error');
    expect(at({ product: 'special-class', amount: '90' }).card.duration).toBe('');
  });

  it('sells a private class: its own price, page and next steps', async () => {
    const posted = [];
    const env = mailEnv(async (url, init) => {
      posted.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true }));
    });
    const saved = await (await put(env, { ...order, product: 'private-class-couple' })).json();
    expect(saved.card.detailsUrl).toBe('/pages/private-classes');
    expect((await send(env, 'for-my-jini', { invoice: true })).status).toBe(200);
    const [invoice] = posted[0].messages;
    for (const html of [invoice.html, invoice.pdf.html]) {
      expect(html).toContain('Private Class (60 minutes), couple');
      expect(html).toContain('€80.00');
    }
    expect(invoice.html).toContain('message us on WhatsApp to book it');
    expect(invoice.html).not.toContain('No partner');
    vi.unstubAllGlobals();
  });

  it('numbers invoices in order and keeps the number when resent or republished', async () => {
    const env = mailEnv(async () => new Response(JSON.stringify({ ok: true })));
    await put(env, order);
    await put(env, { ...order, slug: 'for-someone-else' });
    const first = await (await send(env, 'for-my-jini', { invoice: true })).json();
    const second = await (await send(env, 'for-someone-else', { invoice: true })).json();
    expect(second.invoice.slice(-3)).toBe('002');
    await put(env, { ...order, message: 'Edited.' });
    const again = await (await send(env, 'for-my-jini', { invoice: true })).json();
    expect(again.invoice).toBe(first.invoice);
    vi.unstubAllGlobals();
  });

  it('gives an invoice to a test address TG-GIFTCARD-123 and stores nothing of it', async () => {
    const posted = [];
    const env = mailEnv(async (url, init) => {
      posted.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true }));
    });
    env.TEST_EMAILS = 'tester@example.com, other@example.com';
    await put(env, { ...order, invoiceEmail: 'Tester@example.com' });
    const body = await (await send(env, 'for-my-jini', { invoice: true })).json();
    expect(body.invoice).toBe('TG-GIFTCARD-123');
    expect(posted[0].messages[0].pdf.name).toBe('Tango-Garden-Invoice-TG-GIFTCARD-123.pdf');
    expect([...env.CARDS.store.keys()].filter((k) => k.startsWith('invoice'))).toEqual([]);
    expect((await env.CARDS.get('card:for-my-jini', 'json')).invoice).toBeUndefined();
    // A real address afterwards still starts the count at 001.
    await put(env, order);
    expect((await (await send(env, 'for-my-jini', { invoice: true })).json()).invoice).toBe('TG-GIFTCARD-001');
    vi.unstubAllGlobals();
  });

  it('keeps a used invoice number even when the mailer fails', async () => {
    const env = mailEnv(async () => new Response(JSON.stringify({ ok: false, error: 'quota' })));
    await put(env, order);
    const res = await send(env, 'for-my-jini', { invoice: true });
    expect(res.status).toBe(502);
    const saved = await env.CARDS.get('card:for-my-jini', 'json');
    expect(saved.invoice.number).toMatch(/-001$/);
    expect(saved.sent).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('explains what is missing instead of sending', async () => {
    const env = mailEnv(async () => new Response(JSON.stringify({ ok: true })));
    expect((await put(env, { ...order, product: '' })).status).toBe(400);
    await put(env, { ...order, cardEmail: '' });
    expect((await send(env, 'for-my-jini', { card: true })).status).toBe(400);
    expect((await send(env, 'nobody', { card: true })).status).toBe(404);
    expect((await send({ CARDS: fakeKv() }, 'for-my-jini', { card: true })).status).toBe(503);
    vi.unstubAllGlobals();
  });

  it('escapes names in the emails', async () => {
    const { html } = cardEmail({ slug: 'x', title: 'x', senderName: '<b>Duc</b>', recipientName: 'Jini' });
    expect(html).not.toContain('<b>Duc</b>');
    expect(html).toContain('&lt;b&gt;Duc&lt;/b&gt;');
  });
});
