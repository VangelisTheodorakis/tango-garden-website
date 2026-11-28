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
import { giftCards } from '../data/giftCards.js';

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

/** The gift cards that can go on an invoice, keyed by slug. */
export const PRODUCTS = Object.fromEntries(
  giftCards.map((g) => [g.slug, { name: `${g.en.title}, ${g.en.subtitle}`, price: g.price }])
);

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

function shell({ title, heading, body }) {
  return `<!DOCTYPE html>
<html lang="en">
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
        <div class="content">
${body}
        </div>
        <div class="footer">
            <p><strong>Tango Garden</strong><br>Thürmchenswall 21, 50668 Cologne, Germany</p>
            <p>Questions? Just reply to this email or write to <a href="mailto:hello@tangogarden.de">hello@tangogarden.de</a></p>
            <p>See you in the garden,<br><strong>Vangelis &amp; The Tango Garden Team</strong></p>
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
                <h2>${invoice.buyer ? `Thank you, ${esc(invoice.buyer)}` : 'Thank you'}</h2>
                <p>Your gift is ready${invoice.recipient ? ` for ${esc(invoice.recipient)}` : ''}. Your invoice is attached as a PDF.</p>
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
            <div class="info-section"><p>${esc(paymentNote(invoice))}</p></div>`,
  });
  return { subject, html };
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

/**
 * The email to the person the card is for. The QR code PNG is attached by the mailer.
 * @param {{ slug: string, title: string, senderName?: string, recipientName?: string }} card
 */
export function cardEmail(card) {
  const from = (card.senderName ?? '').trim();
  const to = (card.recipientName ?? '').trim();
  const url = `${SITE}/card/${card.slug}`;
  const subject = from ? `${from} sent you a little tango card` : 'A little tango card for you';
  const html = shell({
    title: subject,
    heading: 'A little tango for you',
    body: `            <div class="welcome-message">
                <h2>${to ? `Dear ${esc(to)},` : 'Hello,'}</h2>
                <p>${from ? `${esc(from)} has` : 'Someone has'} something small for you: a card from Tango Garden.</p>
            </div>
            <div class="cta"><a href="${esc(url)}" target="_blank" rel="noopener">Open your card</a></div>
            <div class="info-section"><p>The card's QR code is attached, in case you'd like to print it.</p></div>`,
  });
  return { subject, html };
}
