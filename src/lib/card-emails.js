/**
 * Emails sent when a personal card (/card/<slug>) is published from the
 * Gardeners' Area: the invoice for the buyer (with a PDF invoice) and the card
 * email for the recipient (with the QR code). Pure functions, rendered by the
 * tango-garden-gardeners Worker; Apps Script (apps-script/CardMailer.gs) sends
 * them from bookings@, like the registration confirmation (src/lib/email.js),
 * whose look they share.
 *
 * The invoice is a simplified invoice (Kleinbetragsrechnung, § 33 UStDV: every
 * gift card is under €250) from a small business (§ 19 UStG, no VAT).
 */
import { YEARS_TO_START, giftCards } from '../data/giftCards.js';
import { classPages } from '../data/classPages.js';

export const SELLER = {
  name: 'Evangelos Theodorakis',
  business: 'Tango Garden',
  street: 'Domagkstraße 6',
  city: '51063 Köln',
  country: 'Germany',
  email: 'hello@tangogarden.de',
  web: 'tangogarden.de',
};

const SITE = 'https://tangogarden.de';

/**
 * What can go on an invoice: each gift card at the normal price (key = its slug)
 * and at the student price (key = slug + "-student"). `gift` is the gift card's slug, `label` the short name in the editor's dropdown.
 * Plus a private class, for one person or a couple: not a gift card on the
 * site, only sold through a personal card; prices from the private classes page.
 * `url`: where the card's "See your gift" button goes, when not the gift's part of You've Got Tango.
 * @type {Record<string, { gift: string, name: string, label: string, price: number, url?: string }>}
 */
export const PRODUCTS = Object.fromEntries([
  ...giftCards.flatMap((g) => {
    const name = `${g.en.title}, ${g.en.subtitle}`;
    const student = ', student / 28 or under';
    return [
      [g.slug, { gift: g.slug, name, label: g.en.subtitle, price: g.price }],
      [`${g.slug}-student`, { gift: g.slug, name: `${name}${student}`, label: g.en.subtitle + student, price: g.reduced }],
    ];
  }),
  ...privateClasses(),
]);

function privateClasses() {
  const rows = classPages.find((c) => c.slug === 'private-classes').table.rows;
  const price = (label) => Number(rows.find((r) => r.label === label).general.price.replace(/[^\d.]/g, ''));
  const url = '/pages/private-classes';
  return [
    ['private-class', { gift: 'private-class', name: 'Private Class (60 minutes), one person', label: 'Private class, one person', price: price('One person'), url }],
    ['private-class-couple', { gift: 'private-class', name: 'Private Class (60 minutes), couple', label: 'Private class, couple', price: price('Couple'), url }],
  ];
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const euro = (n) => `€${Number(n).toFixed(2)}`;

/** "28 November 2026" from "2026-11-28". */
export function longDate(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, d))
  );
}

const STYLE = `
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; background-color: #F5F1E8; -webkit-font-smoothing: antialiased; }
        img { border: 0; height: auto; outline: none; text-decoration: none; }
        .email-wrapper { width: 100% !important; max-width: 600px; margin: 0 auto; background-color: #ffffff; }
        .header { background: linear-gradient(135deg, #2D5016 0%, #5a8a2d 100%); padding: 30px 20px; text-align: center; color: white; }
        .header .logo { max-width: 180px; height: auto; margin-bottom: 12px; }
        .header h1 { font-size: 26px; font-weight: 700; line-height: 1.2; }
        .content { padding: 20px; }
        .welcome-message { background: #F5F1E8; border-radius: 8px; padding: 20px; margin-bottom: 20px; text-align: center; }
        .welcome-message h2 { font-size: 22px; color: #2D5016; margin-bottom: 10px; font-weight: 700; }
        .welcome-message p { font-size: 16px; color: #333; }
        .event-details { background: white; border: 2px solid #F5F1E8; border-radius: 8px; padding: 20px; margin-bottom: 20px; }
        .section-title { font-size: 12px; text-transform: uppercase; letter-spacing: 1.5px; color: #2D5016; font-weight: 600; margin-bottom: 15px; }
        .event-info-grid { display: table; width: 100%; }
        .event-info-row { display: table-row; }
        .event-info-label { display: table-cell; padding: 8px 0; font-size: 14px; color: #718096; width: 38%; }
        .event-info-value { display: table-cell; padding: 8px 0; font-size: 15px; color: #2D5016; font-weight: 600; }
        .cta { text-align: center; margin: 24px 0; }
        .cta a { display: inline-block; background: #2D5016; color: white !important; text-decoration: none; padding: 14px 28px; border-radius: 30px; font-size: 16px; font-weight: 700; }
        .info-section { background: #F5F1E8; border-radius: 8px; padding: 20px; margin-bottom: 15px; }
        .info-section p { font-size: 15px; line-height: 1.6; }
        .info-section a { color: #2D5016; font-weight: 600; }
        .next-steps { background: linear-gradient(135deg, #2D5016 0%, #5a8a2d 100%); color: white; border-radius: 12px; padding: 25px 20px; margin: 20px 0; }
        .next-steps h2 { font-size: 22px; margin-bottom: 15px; }
        .next-steps ul { list-style: none; padding: 0; margin: 0; }
        .next-steps li { margin-bottom: 12px; padding-left: 25px; position: relative; font-size: 15px; line-height: 1.5; }
        .next-steps li:last-child { margin-bottom: 0; }
        .next-steps li::before { content: "✓"; position: absolute; left: 0; font-weight: bold; }
        .next-steps a { color: #ffffff; font-weight: 600; }
        .wide { border-radius: 0 !important; margin: 0 !important; }
        .welcome-message.wide { padding: 24px 20px; }
        .card-front { text-align: center; padding-top: 24px; }
        .card-front img { display: block; width: 100%; max-width: 600px; height: auto; }
        .qr { text-align: center; margin: 8px 0 8px; }
        .qr img { width: 180px; height: 180px; border-radius: 8px; }
        .qr p { font-size: 15px; color: #2D5016; font-weight: 600; margin: 10px 0 6px; }
        .footer { background-color: #2D5016; color: #cbd5c0; text-align: center; padding: 25px 20px; font-size: 14px; }
        .footer p { margin: 0 0 10px 0; line-height: 1.6; }
        .footer a { color: #7CAA2D; text-decoration: none; }
        @media screen and (max-width: 480px) {
            .header { padding: 25px 15px; }
            .content { padding: 15px; }
            .welcome-message, .event-details, .info-section { padding: 15px; }
            .event-info-grid, .event-info-row, .event-info-label, .event-info-value { display: block; width: 100%; }
            .event-info-label { padding-bottom: 0; }
        }`;

/** `lead`: blocks as wide as the header, before the padded content. */
function shell({ title, heading, body, lead = '', lang = 'en' }) {
  const mail = '<a href="mailto:hello@tangogarden.de">hello@tangogarden.de</a>';
  const foot =
    lang === 'de'
      ? { country: 'Köln', questions: `Fragen? Antworte einfach auf diese E-Mail oder schreib an ${mail}`, bye: 'Bis bald im Garten,', team: 'Vangelis &amp; das Tango-Garden-Team' }
      : { country: 'Cologne, Germany', questions: `Questions? Just reply to this email or write to ${mail}`, bye: 'See you in the garden,', team: 'Vangelis &amp; The Tango Garden Team' };
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${esc(title)}</title>
    <style>${STYLE}
    </style>
</head>
<body>
    <div class="email-wrapper">
        <div class="header">
            <img src="${SITE}/images/email-logo.png" alt="Tango Garden" class="logo" width="180">
            <h1>${esc(heading)}</h1>
        </div>
${lead}        <div class="content">
${body}
        </div>
        <div class="footer">
            <p><strong>Tango Garden</strong><br>Thürmchenswall 21, 50668 ${foot.country}</p>
            <p>${foot.questions}</p>
            <p>${foot.bye}<br><strong>${foot.team}</strong></p>
        </div>
    </div>
</body>
</html>`;
}

const row = (label, value) => `                    <div class="event-info-row">
                        <div class="event-info-label">${label}</div>
                        <div class="event-info-value">${value}</div>
                    </div>`;

/** The line on the invoice, e.g. "Gift card: Garden Practica, 2-Practica Pass (for Jini)". */
export function invoiceLine(invoice) {
  return `Gift card: ${invoice.productName}${invoice.recipient ? ` (for ${invoice.recipient})` : ''}`;
}

const paymentNote = (invoice) =>
  invoice.paid
    ? 'Paid. Thank you!'
    : 'Payment due: in cash at a class or a practica, or by PayPal. Just reply to this email if you have a question.';

/**
 * The invoice email to the buyer. The PDF (invoiceDocument) is attached by the mailer.
 * @param {{ number: string, date: string, buyer: string, recipient?: string, productName: string, amount: number, paid: boolean }} invoice
 */
export function invoiceEmail(invoice) {
  const subject = `Your Tango Garden invoice ${invoice.number}`;
  const html = shell({
    title: subject,
    heading: 'Thank you for giving tango',
    body: `            <div class="welcome-message">
                <h2>${invoice.buyer ? `Thank you, ${esc(invoice.buyer)}!` : 'Thank you!'}</h2>
                <p>Giving someone a little more tango in their life is one of our favourite kinds of gift. ${
                  invoice.recipient ? `We can't wait to welcome ${esc(invoice.recipient)} in the garden.` : "We can't wait to welcome them in the garden."
                }</p>
            </div>
            <div class="event-details">
                <div class="section-title">Invoice</div>
                <div class="event-info-grid">
${row('&#x1F9FE; Number', esc(invoice.number))}
${row('&#x1F4C5; Date', esc(longDate(invoice.date)))}
${row('&#x1F381; Gift', esc(invoice.productName))}
${row('&#x1F4B6; Amount', esc(euro(invoice.amount)))}
                </div>
            </div>
            <div class="info-section"><p>&#x1F4CE; Your invoice is attached as a PDF${invoice.paid ? ', already marked as paid.' : `. ${esc(paymentNote(invoice))}`}</p></div>
            <div class="next-steps">
                <h2>What happens next</h2>
                <ul>
${giftSteps(invoice).map((s) => `                    <li>${s}</li>`).join('\n')}
                </ul>
            </div>`,
  });
  return { subject, html };
}

/** The friendly "what happens next" lines for the buyer (HTML, already escaped). */
function giftSteps(invoice) {
  const who = invoice.recipient ? esc(invoice.recipient) : 'they';
  const whose = invoice.recipient ? `${esc(invoice.recipient)}'s` : 'The';
  const gift = giftCards.find((g) => g.slug === PRODUCTS[invoice.product]?.gift);
  const steps = [];
  if (invoice.card) {
    const url = `${SITE}/card/${invoice.card}`;
    steps.push(`${whose} card is ready: <a href="${esc(url)}" target="_blank" rel="noopener">${esc(url.replace('https://', ''))}</a>`);
  }
  if (PRODUCTS[invoice.product]?.gift === 'private-class') {
    steps.push(
      `The class is 60 minutes with Vangelis or Kristina, at a time and place that suit ${who === 'they' ? 'them' : who}: just message us on WhatsApp to book it.`
    );
  } else if (gift) {
    steps.push(
      gift.kind === 'classes' && gift.visits === 1
        ? `The pass is for one class, on any Thursday that suits ${who === 'they' ? 'them' : who}.`
        : gift.kind === 'classes'
        ? `The pass starts with ${who === 'they' ? 'their' : `${who}'s`} first class; the ${gift.visits} classes then run on ${gift.visits} Thursdays in a row.`
        : `The pass starts with the first practica; from then on there are ${gift.weeks} weeks for the ${gift.visits} practicas.`
    );
  }
  const has = who === 'they' ? 'they have' : `${who} has`;
  steps.push(
    PRODUCTS[invoice.product]?.gift === 'private-class'
      ? `There's no rush: ${has} up to ${YEARS_TO_START} years to book the class. Every level is welcome, from complete beginners on.`
      : `There's no rush: ${has} up to ${YEARS_TO_START} years to come for the first time. No partner and no experience needed.`
  );
  steps.push('Questions about the gift, or something to change? Just reply to this email.');
  return steps;
}

/** The invoice itself, as a printable page for the PDF. */
export function invoiceDocument(invoice) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Invoice ${esc(invoice.number)}</title>
<style>
  body { font-family: Arial, Helvetica, sans-serif; color: #222; font-size: 11pt; line-height: 1.45; margin: 40px; }
  h1 { color: #2D5016; font-size: 22pt; margin: 0 0 4px; }
  .muted { color: #666; }
  .top { width: 100%; margin-bottom: 36px; }
  .top td { vertical-align: top; }
  .meta td { padding: 2px 14px 2px 0; }
  table.items { width: 100%; border-collapse: collapse; margin: 28px 0 12px; }
  table.items th { text-align: left; border-bottom: 2px solid #2D5016; padding: 8px 6px; color: #2D5016; }
  table.items td { border-bottom: 1px solid #ddd; padding: 10px 6px; }
  .num { text-align: right; white-space: nowrap; }
  .total td { font-weight: bold; border-bottom: 0; }
  .note { margin-top: 24px; }
  .footer { margin-top: 48px; font-size: 9pt; color: #666; border-top: 1px solid #ddd; padding-top: 10px; }
</style>
</head>
<body>
<table class="top"><tr>
  <td>
    <h1>Invoice</h1>
    <table class="meta">
      <tr><td class="muted">Invoice no.</td><td><strong>${esc(invoice.number)}</strong></td></tr>
      <tr><td class="muted">Date</td><td>${esc(longDate(invoice.date))}</td></tr>
    </table>
  </td>
  <td style="text-align:right">
    <strong>${esc(SELLER.business)}</strong><br>
    ${esc(SELLER.name)}<br>${esc(SELLER.street)}<br>${esc(SELLER.city)}<br>${esc(SELLER.country)}<br>
    <span class="muted">${esc(SELLER.email)} · ${esc(SELLER.web)}</span>
  </td>
</tr></table>

${invoice.buyer ? `<p><span class="muted">Billed to</span><br><strong>${esc(invoice.buyer)}</strong></p>` : ''}

<table class="items">
  <tr><th>Description</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Amount</th></tr>
  <tr><td>${esc(invoiceLine(invoice))}</td><td class="num">1</td><td class="num">${esc(euro(invoice.amount))}</td><td class="num">${esc(euro(invoice.amount))}</td></tr>
  <tr class="total"><td colspan="3" class="num">Total</td><td class="num">${esc(euro(invoice.amount))}</td></tr>
</table>

<p class="note">In accordance with § 19 UStG (small business regulation), no VAT is charged.</p>
<p class="note">${esc(paymentNote(invoice))}</p>

<div class="footer">${esc(SELLER.business)} · ${esc(SELLER.name)} · ${esc(SELLER.street)}, ${esc(SELLER.city)} · ${esc(SELLER.email)}</div>
</body>
</html>`;
}

/** The card email's words, in the card's language. */
const CARD_EMAIL = {
  en: {
    subjectFrom: (from) => `${from} sent you a little tango card`,
    subject: 'A little tango card for you',
    heading: 'A little tango for you',
    dear: (to) => `Dear ${to},`,
    hello: 'Hello,',
    someone: 'Someone who cares about you',
    intro: (from) => `${from} has sent you a little card from Tango Garden, with a few words written just for you.`,
    frontAlt: 'tap to open your card',
    open: 'Open your card',
    scan: 'Or scan it with your phone.',
    qrAlt: 'QR code for your card',
    know: 'A few things to know',
    quiet: "Open it when you have a quiet moment: it's made to be read slowly.",
    turn: 'Tap the card to turn it over, and tap again to close it.',
    qrAttached: "The QR code is attached too, if you'd like to print it.",
    comeBack: 'You can come back to the card any time with this email.',
  },
  de: {
    subjectFrom: (from) => `${from} hat dir eine kleine Tango-Karte geschickt`,
    subject: 'Eine kleine Tango-Karte für dich',
    heading: 'Ein bisschen Tango für dich',
    dear: (to) => `Hallo ${to},`,
    hello: 'Hallo,',
    someone: 'Jemand, dem du wichtig bist,',
    intro: (from) => `${from} hat dir eine kleine Karte von Tango Garden geschickt, mit ein paar Worten nur für dich.`,
    frontAlt: 'zum Öffnen tippen',
    open: 'Karte öffnen',
    scan: 'Oder scanne sie mit deinem Handy.',
    qrAlt: 'QR-Code für deine Karte',
    know: 'Gut zu wissen',
    quiet: 'Öffne sie in einem ruhigen Moment und lies sie ganz in Ruhe.',
    turn: 'Tippe auf die Karte, um sie umzudrehen, und noch einmal, um sie zu schließen.',
    qrAttached: 'Der QR-Code ist auch angehängt, falls du ihn ausdrucken möchtest.',
    comeBack: 'Mit dieser E-Mail kannst du die Karte jederzeit wieder öffnen.',
  },
};

/**
 * The email to the person the card is for. With `front`, the body shows the
 * card's front (/card/<slug>/front.png), linked to the card; with `qr`, its QR
 * code (/card/<slug>/qr.png), which the mailer also attaches. The Worker
 * stores both images, drawn by the editor, when it sends.
 * @param {{ slug: string, title: string, senderName?: string, recipientName?: string, lang?: string }} card
 * @param {{ qr?: boolean, front?: boolean, version?: string }} [options] version: changes on every
 *   send, so mail clients (Gmail caches images by address) never show an older image
 */
export function cardEmail(card, { qr = false, front = false, version = '' } = {}) {
  const v = version ? '?v=' + encodeURIComponent(version) : '';
  const from = (card.senderName ?? '').trim();
  const to = (card.recipientName ?? '').trim();
  const url = `${SITE}/card/${card.slug}`;
  const lang = card.lang === 'de' ? 'de' : 'en';
  const t = CARD_EMAIL[lang];
  const subject = from ? t.subjectFrom(from) : t.subject;
  const html = shell({
    title: subject,
    lang,
    heading: t.heading,
    // Greeting and card as wide as the header.
    lead: `        <div class="welcome-message wide">
            <h2>${to ? t.dear(esc(to)) : t.hello}</h2>
            <p>${t.intro(from ? esc(from) : t.someone)}</p>
        </div>
${
  front
    ? `        <div class="card-front wide"><a href="${esc(url)}" target="_blank" rel="noopener"><img src="${esc(url)}/front.png${v}" alt="${esc(card.title)}: ${t.frontAlt}" width="600" height="388"></a></div>\n`
    : ''
}`,
    body: `${
  front ? '' : `            <div class="cta"><a href="${esc(url)}" target="_blank" rel="noopener">${t.open}</a></div>\n`
}${
  qr
    ? `            <div class="qr"><p>${t.scan}</p><img src="${esc(url)}/qr.png${v}" alt="${t.qrAlt}" width="180" height="180"></div>\n`
    : ''
}            <div class="next-steps">
                <h2>${t.know}</h2>
                <ul>
                    <li>${t.quiet}</li>
                    <li>${t.turn}</li>
                    <li>${qr ? t.qrAttached : t.comeBack}</li>
                </ul>
            </div>`,
  });
  return { subject, html };
}
