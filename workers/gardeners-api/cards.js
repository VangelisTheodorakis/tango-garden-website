/**
 * Personal flip cards: /card/<slug>.
 *
 * One module for both sides: the Worker renders public card pages from it, and
 * the editor in /gardeners-area/cards imports it for a preview that is exactly
 * what goes live. Styles and the flip script are static files of the site
 * (/assets/card/card.css, /assets/card/card.js), because the CSP allows no
 * inline styles or scripts.
 *
 * Everything a person types is escaped here; nothing is ever inserted raw.
 */

import { PRODUCTS } from '../../src/lib/card-emails.js';
import { waLink } from '../../src/data/giftCards.js';

export { PRODUCTS };
export const SITE = 'https://tangogarden.de';
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const FONTS = ['mixed', 'caveat', 'inter'];
export const FONT_LABELS = {
  mixed: 'Handwritten + easy-read message',
  caveat: 'All handwritten',
  inter: 'All in the site font',
};

/** The card's language: its own small words, its button's page and the card email. The invoice stays English. */
export const LANGS = { en: 'English', de: 'Deutsch' };
const WORDS = {
  en: { tap: 'Tap to open', open: 'Open the card', close: 'Close the card', details: 'See your gift', classes: 'See our classes' },
  de: { tap: 'Zum Öffnen tippen', open: 'Karte öffnen', close: 'Karte schließen', details: 'Dein Geschenk ansehen', classes: 'Unsere Kurse ansehen' },
};
const langOf = (v) => (v === 'de' ? 'de' : 'en');
export const cardWords = (lang) => WORDS[langOf(lang)];

/** Field limits. The card scales its text, but only so far. */
const LIMITS = {
  kicker: 40,
  title: 60,
  greeting: 80,
  message: 1200,
  ask: 120,
  signoff: 60,
  signature: 60,
  footer: 80,
  // The order: who gives it, who gets it, where the emails go. Private:
  // never shown on the public card page.
  senderName: 60,
  recipientName: 60,
  invoiceEmail: 120,
  cardEmail: 120,
};

const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;

export const cardUrl = (slug) => `${SITE}/card/${slug}`;

export const EMPTY_CARD = {
  slug: '',
  kicker: '',
  title: '',
  greeting: '',
  message: '',
  ask: '',
  signoff: '',
  signature: '',
  footer: '',
  font: 'mixed',
  /** 'en' or 'de'; cards from before this option are English. */
  lang: 'en',
  detailsLabel: 'See your gift',
  detailsUrl: '/pages/you-ve-got-tango',
  senderName: '',
  recipientName: '',
  /** A key of PRODUCTS: a gift card slug, plus "-student" at the student price, or a private or special class. */
  product: '',
  /** Invoice amount in euros, e.g. "52.50"; empty = the gift's price. */
  amount: '',
  /** Length in minutes of a private or special class, e.g. "90"; empty = the usual one. */
  duration: '',
  paid: true,
  invoiceEmail: '',
  cardEmail: '',
};

/** @typedef {typeof EMPTY_CARD} Card */

const str = (v) => (typeof v === 'string' ? v : '').replace(/\r\n?/g, '\n').trim();

/**
 * Checks and tidies a card coming from the editor.
 * @returns {{ card: Card } | { error: string }}
 */
export function validateCard(input) {
  if (!input || typeof input !== 'object') return { error: 'No card data.' };
  const card = /** @type {Card} */ ({ ...EMPTY_CARD });
  card.slug = str(input.slug).toLowerCase();
  if (!SLUG_RE.test(card.slug) || card.slug.length > 60) {
    return { error: 'The address may only use a–z, 0–9 and single dashes (max 60), e.g. for-my-jini.' };
  }
  if (isExample(card.slug)) return { error: `/card/${card.slug} is our example card. Choose another address.` };
  for (const [key, max] of Object.entries(LIMITS)) {
    card[key] = str(input[key]);
    if (card[key].length > max) return { error: `"${key}" is too long (max ${max} characters).` };
  }
  if (!card.title) return { error: 'The card needs a title for its front.' };
  if (!card.message) return { error: 'The card needs a message.' };
  card.font = FONTS.includes(input.font) ? input.font : 'mixed';
  card.lang = langOf(input.lang);
  card.product = input.product && Object.hasOwn(PRODUCTS, input.product) ? input.product : '';
  card.paid = true; // the link goes out only once the gift is paid
  // Every card is a sold gift: who bought it, for whom, which gift, where the invoice goes.
  // The card email is optional (the card can be handed over in person).
  if (!card.senderName) return { error: 'Add who bought the gift (From).' };
  if (!card.recipientName) return { error: 'Add who the gift is for (For).' };
  if (!card.product) return { error: 'Choose the gift.' };
  const amount = invoiceAmount(input.amount);
  if (amount === null) return { error: 'The custom amount must be a number from 1 to 1000 euros, e.g. 52.50.' };
  card.amount = amount;
  const { minutes, price } = PRODUCTS[card.product];
  const duration = minutes === undefined ? '' : classDuration(input.duration);
  if (duration === null) return { error: 'The duration must be between 15 minutes and 10 hours.' };
  card.duration = duration;
  if (!amount && price === null) return { error: 'A special class has no fixed price: add the custom amount.' };
  if (!amount && duration && Number(duration) !== minutes) return { error: 'Add the custom amount for this duration.' };
  if (!card.invoiceEmail) return { error: 'Add the invoice email.' };
  for (const key of ['invoiceEmail', 'cardEmail']) {
    card[key] = card[key].toLowerCase();
    if (card[key] && !EMAIL_RE.test(card[key])) return { error: `"${card[key]}" doesn't look like an email address.` };
  }
  Object.assign(card, giftLink(card.product, card.lang));
  return { card };
}

/**
 * A draft may be unfinished: nothing is required and nothing is refused but an
 * empty one. The real checks (validateCard) run when it is published.
 * @returns {{ card: Card } | { error: string }}
 */
export function tidyDraft(input) {
  const card = /** @type {Card} */ ({ ...EMPTY_CARD });
  for (const [key, max] of Object.entries({ ...LIMITS, slug: 60, amount: 8, duration: 8 })) card[key] = str(input?.[key]).slice(0, max);
  if (!Object.keys(LIMITS).some((key) => card[key])) return { error: 'This draft is still empty.' };
  card.font = FONTS.includes(input.font) ? input.font : 'mixed';
  card.lang = langOf(input.lang);
  card.product = input.product && Object.hasOwn(PRODUCTS, input.product) ? input.product : '';
  return { card };
}

/**
 * A custom invoice amount from the editor: "52,5" → "52.50"; '' when left
 * empty (the gift's price is used); null when it isn't a sensible amount.
 */
export function invoiceAmount(v) {
  const s = str(typeof v === 'number' ? String(v) : v).replace(/^€\s*/, '').replace(',', '.');
  if (!s) return '';
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= 1000 ? n.toFixed(2) : null;
}

/** A class length in minutes: "90"; '' when left empty; null when it isn't a sensible one. */
export function classDuration(v) {
  const s = str(typeof v === 'number' ? String(v) : v);
  if (!s) return '';
  return /^\d{1,3}$/.test(s) && Number(s) >= 15 && Number(s) <= 600 ? String(Number(s)) : null;
}

/** The button under the opened card: that gift's part of the You've Got Tango page (a private class: its own page; a special class: all classes), in the card's language. */
export function giftLink(product, lang = 'en') {
  return product
    ? {
        detailsLabel: product === 'special-class' ? cardWords(lang).classes : cardWords(lang).details,
        detailsUrl:
          (langOf(lang) === 'de' ? '/de' : '') +
          (PRODUCTS[product]?.url ?? `/pages/you-ve-got-tango#${PRODUCTS[product]?.gift ?? product}`),
      }
    : { detailsLabel: '', detailsUrl: '' };
}

const example = (card) => ({ ...EMPTY_CARD, product: 'class-pass', signature: 'Leo', ...card, ...giftLink('class-pass', card.lang) });

/**
 * The cards we show people who ask what a digital card looks like. Part of the
 * code, not of the card storage, so their links always work: they can't be
 * deleted or replaced. No fixed date on them, so they never go stale.
 */
export const EXAMPLE_CARDS = {
  example: example({
    slug: 'example',
    lang: 'en',
    kicker: 'Example card',
    title: 'For Anna',
    greeting: 'Dear Anna,',
    message:
      "You always say you'd love to dance one day. So here is a little push: four tango classes, starting from the very first step.\n\n" +
      'No partner needed, no experience needed. Just bring yourself and comfortable shoes.',
    ask: 'Shall we dance?',
    signoff: 'With love,',
    footer: 'Thursdays · Tango Garden',
  }),
  beispiel: example({
    slug: 'beispiel',
    lang: 'de',
    kicker: 'Beispielkarte',
    title: 'Für Anna',
    greeting: 'Liebe Anna,',
    message:
      'du sagst immer, dass du gern einmal tanzen würdest. Hier kommt ein kleiner Schubs: vier Tangostunden, ganz von Anfang an.\n\n' +
      'Du brauchst weder Tanzpartner:in noch Vorkenntnisse. Bring einfach dich und bequeme Schuhe mit.',
    ask: 'Tanzen wir?',
    signoff: 'Alles Liebe,',
    footer: 'Donnerstags · Tango Garden',
  }),
};
export const isExample = (slug) => Object.hasOwn(EXAMPLE_CARDS, slug);

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Blank lines split paragraphs; single line breaks stay line breaks. */
function paragraphs(text) {
  return String(text ?? '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<span class="tgc-p tgc-body">${escapeHtml(p).replace(/\n/g, '<br />')}</span>`)
    .join('');
}

const line = (cls, text) => (text ? `<span class="tgc-p ${cls}">${escapeHtml(text)}</span>` : '');

/**
 * The card itself: a button with two faces, then the details link (hidden
 * until the card has been opened once). Wrap it in .tgc-stage.
 */
export function cardMarkup(card) {
  const c = { ...EMPTY_CARD, ...card };
  const font = FONTS.includes(c.font) ? c.font : 'mixed';
  const words = cardWords(c.lang);
  const details =
    c.detailsUrl && c.detailsLabel
      ? `<p class="tgc-after" hidden><a class="tgc-details" href="${escapeHtml(c.detailsUrl)}">${escapeHtml(c.detailsLabel)}</a></p>`
      : '';
  return (
    `<button class="tgc-card tgc-font-${font}" type="button" aria-pressed="false" aria-label="${words.open}" data-open="${words.open}" data-close="${words.close}">` +
    `<span class="tgc-inner">` +
    `<span class="tgc-face tgc-front">` +
    `<img class="tgc-logo" src="/assets/logo-icon.svg" alt="" width="80" height="80" />` +
    (c.kicker ? `<span class="tgc-kicker">${escapeHtml(c.kicker)}</span>` : '') +
    `<span class="tgc-title" aria-hidden="true">${escapeHtml(c.title)}</span>` +
    `<span class="tgc-hint">${words.tap}</span>` +
    `</span>` +
    `<span class="tgc-face tgc-back" aria-hidden="true">` +
    line('tgc-greeting', c.greeting) +
    paragraphs(c.message) +
    line('tgc-ask', c.ask) +
    line('tgc-signoff', c.signoff) +
    line('tgc-signature', c.signature) +
    (c.footer ? `<span class="tgc-foot">${escapeHtml(c.footer)}</span>` : '') +
    `</span>` +
    `</span>` +
    `</button>` +
    details
  );
}

function page({ title, body, extraHead = '', lang = 'en' }) {
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>${escapeHtml(title)} | Tango Garden</title>
<link rel="icon" type="image/svg+xml" href="/assets/logo-icon.svg" />
<link rel="preload" href="/fonts/caveat-latin-400.woff2" as="font" type="font/woff2" crossorigin />
<link rel="stylesheet" href="/assets/card/card.css" />
${extraHead}</head>
<body class="tgc-page">
<main class="tgc-main">
<a class="tgc-home" href="${lang === 'de' ? '/de' : '/'}"><img src="/assets/logo-icon.svg" alt="" width="36" height="36" /><span>Tango Garden</span></a>
${body}
</main>
</body>
</html>`;
}

/** The public page for one card. */
export function cardPage(card) {
  return page({
    title: card.title,
    lang: langOf(card.lang),
    extraHead: '<script src="/assets/card/card.js" defer></script>\n',
    body: `<h1 class="tgc-vh">${escapeHtml(card.title)}</h1>\n<div class="tgc-stage">${cardMarkup(card)}</div>`,
  });
}

/** What a removed (or never existing) card's link shows: printed QR codes outlive their cards. */
export function gonePage(slug = '') {
  // In case a card was deleted too early: a way to reach us, naming the card.
  const help = waLink(
    slug && SLUG_RE.test(slug)
      ? `Hi! My card tangogarden.de/card/${slug} says it has been opened, but I think something's wrong.`
      : "Hi! My Tango Garden card says it has been opened, but I think something's wrong."
  );
  return page({
    title: 'This card has been opened',
    body: `<div class="tgc-gone">
<h1>This card has been opened</h1>
<p>This little card has done its job. See you on the dance floor.</p>
<p><a class="tgc-details" href="/">Visit Tango Garden</a></p>
<hr class="tgc-gone-line" />
<p class="tgc-help">Think something's wrong with your card? Let us know.</p>
<p><a class="tgc-details tgc-help-link" href="${escapeHtml(help)}" target="_blank" rel="noopener">💬 Message us on WhatsApp</a></p>
</div>`,
  });
}

/** Security headers for card pages (the site's _headers file does not cover Worker responses). */
export const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-cache',
  'x-robots-tag': 'noindex, nofollow',
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; " +
    "connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
};
