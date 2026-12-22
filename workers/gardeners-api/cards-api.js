/**
 * Card routes of the tango-garden-gardeners Worker.
 *
 *   GET    /card/<slug>                        public card page (or the "opened" page)
 *   GET    /gardeners-area/api/cards           list of cards and drafts, for the editor
 *   GET    /gardeners-area/api/cards/<slug>    one card, to edit it
 *   PUT    /gardeners-area/api/cards/<slug>    publish (create or replace)
 *   DELETE /gardeners-area/api/cards/<slug>    remove; the link then shows the "opened" page
 *   POST   /gardeners-area/api/cards/<slug>/send   email the invoice and/or the card
 *   GET, PUT, DELETE /gardeners-area/api/card-drafts/<id>   an unpublished draft
 *
 * A draft is stored apart (`draft:<id>`, the id made by the editor), so it has no
 * public page and no invoice; publishing it (PUT card with `draft: id`) removes it.
 * Cards live in the KV namespace bound as CARDS, key `card:<slug>`, with the
 * title, names and date as metadata so the list needs no extra reads. Invoices
 * are kept apart (`invoice:TG-GIFTCARD-001`, numbered by `invoice-seq:giftcard`)
 * and outlive their card. Emails go through the Apps Script mailer
 * (apps-script/CardMailer.gs; secrets CARD_MAIL_URL and CARD_MAIL_SECRET). The API needs
 * the same Access check as the dashboard; writes must also come from the site
 * itself (Origin), so another page can't post with the signed-in cookie.
 */
import { verifyAccess } from './access.js';
import { EXAMPLE_CARDS, PAGE_HEADERS, SLUG_RE, cardPage, gonePage, isExample, tidyDraft, validateCard } from './cards.js';
import { cardEmail, invoiceDiffers, invoiceDocument, invoiceEmail, invoiceFacts } from '../../src/lib/card-emails.js';

const API = '/gardeners-area/api/cards';
const DRAFTS = '/gardeners-area/api/card-drafts/';
const key = (slug) => `card:${slug}`;
const draftKey = (id) => `draft:${id}`;
const DRAFT_ID_RE = /^[a-f0-9-]{36}$/;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex',
    },
  });
}

const html = (body, status) => new Response(body, { status, headers: PAGE_HEADERS });

async function publicCard(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return html(gonePage(), 405);
  const [slug, file, extra] = url.pathname.slice('/card/'.length).replace(/\/$/, '').split('/');
  // The example cards always open, whatever is (or isn't) in the storage.
  if (slug && !file && isExample(slug)) return html(cardPage(EXAMPLE_CARDS[slug]), 200);
  const valid = SLUG_RE.test(slug ?? '') && !extra && env.CARDS;
  // The images the card email shows: the card's front and its QR code
  // (drawn by the editor and stored when the card email is sent).
  if (file && IMAGES.includes(file)) {
    const png = valid ? await env.CARDS.get(imageKey(slug, file), 'arrayBuffer') : null;
    return png
      ? new Response(png, {
          headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=3600', 'x-robots-tag': 'noindex' },
        })
      : new Response('Not found', { status: 404, headers: { 'x-robots-tag': 'noindex' } });
  }
  const card = valid && !file ? await env.CARDS.get(key(slug), 'json') : null;
  return card ? html(cardPage(card), 200) : html(gonePage(valid ? slug : ''), 404);
}

const IMAGES = ['qr.png', 'front.png'];
const imageKey = (slug, file) => `${file.replace('.png', '')}:${slug}`;

/** A PNG sent by the editor, as base64, or '' if it isn't one we accept. */
const pngInput = (v) =>
  typeof v === 'string' && v.length < 1_200_000 && /^[A-Za-z0-9+/=]+$/.test(v) && v.startsWith('iVBOR') ? v : '';

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export async function handleCards(request, env, url) {
  if (url.pathname.startsWith('/card/')) return publicCard(request, env, url);

  if (!(await verifyAccess(request, env))) return json({ error: 'unauthorized' }, 401);
  if (!env.CARDS) return json({ error: 'Card storage (KV namespace CARDS) is not set up yet.' }, 503);

  if (url.pathname.startsWith(DRAFTS)) return handleDraft(request, env, url);

  const rest = url.pathname.slice(API.length);
  if (rest === '' || rest === '/') {
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405);
    const [cards, drafts] = await Promise.all([listKeys(env, 'card:', 'slug'), listKeys(env, 'draft:', 'id')]);
    return json({ cards, drafts });
  }

  const [slug, action] = rest.replace(/^\//, '').replace(/\/$/, '').split('/');
  if (!SLUG_RE.test(slug ?? '')) return json({ error: 'invalid address' }, 400);
  if (action && action !== 'send') return json({ error: 'not found' }, 404);

  if (request.method === 'GET' && !action) {
    const card = await env.CARDS.get(key(slug), 'json');
    return card ? json({ card }) : json({ error: 'not found' }, 404);
  }

  const allowed = action ? ['POST'] : ['PUT', 'DELETE'];
  if (!allowed.includes(request.method)) return json({ error: 'method not allowed' }, 405);
  if (request.headers.get('origin') !== url.origin) return json({ error: 'forbidden' }, 403);

  if (request.method === 'DELETE') {
    // The card goes; an invoice issued for it stays (invoice:<number>), as it must be kept.
    await env.CARDS.delete(key(slug));
    for (const file of IMAGES) await env.CARDS.delete(imageKey(slug, file));
    return json({ deleted: slug });
  }

  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: 'The request is not valid JSON.' }, 400);
  }

  if (action === 'send') return sendEmails(env, slug, input);

  const result = validateCard(input);
  if ('error' in result) return json({ error: result.error }, 400);
  if (result.card.slug !== slug) return json({ error: 'The address does not match the card.' }, 400);
  // Keep what only the Worker writes: the issued invoice and when emails went out.
  const before = await env.CARDS.get(key(slug), 'json');
  const card = {
    ...result.card,
    ...(before?.invoice ? { invoice: before.invoice } : {}),
    ...(before?.sent ? { sent: before.sent } : {}),
    updated: new Date().toISOString(),
  };
  card.published = before?.published ?? before?.updated ?? card.updated; // first publication
  await saveCard(env, card);
  if (DRAFT_ID_RE.test(input.draft ?? '')) await env.CARDS.delete(draftKey(input.draft));
  return json({ card });
}

/** Everything under a key prefix, from the metadata, newest first. */
async function listKeys(env, prefix, name) {
  const items = [];
  let cursor;
  do {
    const page = await env.CARDS.list({ prefix, cursor });
    for (const k of page.keys) items.push({ ...(k.metadata ?? {}), [name]: k.name.slice(prefix.length) });
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return items.sort((a, b) => String(b.updated ?? '').localeCompare(String(a.updated ?? '')));
}

async function handleDraft(request, env, url) {
  const id = url.pathname.slice(DRAFTS.length);
  if (!DRAFT_ID_RE.test(id)) return json({ error: 'not found' }, 404);
  if (request.method === 'GET') {
    const card = await env.CARDS.get(draftKey(id), 'json');
    return card ? json({ card }) : json({ error: 'This draft no longer exists.' }, 404);
  }
  if (!['PUT', 'DELETE'].includes(request.method)) return json({ error: 'method not allowed' }, 405);
  if (request.headers.get('origin') !== url.origin) return json({ error: 'forbidden' }, 403);
  if (request.method === 'DELETE') {
    await env.CARDS.delete(draftKey(id));
    return json({ deleted: id });
  }
  const result = tidyDraft(await request.json().catch(() => null));
  if ('error' in result) return json({ error: result.error }, 400);
  const card = { ...result.card, updated: new Date().toISOString() };
  const metadata = {};
  for (const k of ['title', 'updated', 'senderName', 'recipientName', 'product', 'amount', 'duration']) metadata[k] = card[k] || undefined;
  if (card.lang === 'de') metadata.lang = 'de';
  await env.CARDS.put(draftKey(id), JSON.stringify(card), { metadata });
  return json({ draft: { id, ...metadata } });
}

function saveCard(env, card) {
  return env.CARDS.put(key(card.slug), JSON.stringify(card), {
    metadata: {
      title: card.title,
      updated: card.updated,
      published: card.published,
      senderName: card.senderName || undefined,
      recipientName: card.recipientName || undefined,
      product: card.product || undefined,
      lang: card.lang === 'de' ? 'de' : undefined,
      amount: card.amount || undefined,
      duration: card.duration || undefined,
      invoice: card.invoice?.number,
      sent: card.sent,
    },
  });
}

/** Today in Cologne, as YYYY-MM-DD. */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());

/**
 * The card's invoice: the one already issued, a corrected version of it if the
 * card now says something else (same number, dated today, naming what it replaces;
 * kept as invoice:<number>:corrected-<n>, the original stays as it was), or a new one with the next
 * gift card number (TG-GIFTCARD-001, one running count). Each invoice is also kept on its own
 * (invoice:<number>), so deleting the card never deletes the invoice.
 * KV has no transactions; at a few cards a week, two invoices in the same
 * second are not a real risk.
 */
async function invoiceFor(env, card) {
  if (card.invoice) {
    if (!invoiceDiffers(card.invoice, card)) return card.invoice;
    const { number, date, correction = 0 } = card.invoice;
    const corrected = { ...newInvoice(card, number), corrects: date, correction: correction + 1 };
    await env.CARDS.put(`invoice:${number}:corrected-${corrected.correction}`, JSON.stringify(corrected));
    return corrected;
  }
  const seqKey = 'invoice-seq:giftcard';
  const next = Number((await env.CARDS.get(seqKey)) ?? 0) + 1;
  await env.CARDS.put(seqKey, String(next));
  const invoice = newInvoice(card, `TG-GIFTCARD-${String(next).padStart(3, '0')}`);
  await env.CARDS.put(`invoice:${invoice.number}`, JSON.stringify(invoice));
  return invoice;
}

/** An invoice to one of TEST_EMAILS (wrangler.toml) is a test: always TG-GIFTCARD-123, never stored. */
const TEST_INVOICE = 'TG-GIFTCARD-123';
const isTestEmail = (env, email) =>
  String(env.TEST_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .includes(String(email).toLowerCase());

function newInvoice(card, number) {
  return {
    number,
    date: today(),
    ...invoiceFacts(card),
    duration: card.duration || undefined,
    paid: card.paid,
    email: card.invoiceEmail,
    card: card.slug,
  };
}

/**
 * POST /gardeners-area/api/cards/<slug>/send  { invoice: bool, card: bool, qrPng?: base64 }
 * Renders the emails and hands them to the Apps Script mailer, which sends
 * them from bookings@ (copies stay in its Sent folder).
 */
async function sendEmails(env, slug, input) {
  if (!env.CARD_MAIL_URL || !env.CARD_MAIL_SECRET) {
    return json({ error: 'Email sending is not set up yet (CARD_MAIL_URL / CARD_MAIL_SECRET).' }, 503);
  }
  const card = await env.CARDS.get(key(slug), 'json');
  if (!card) return json({ error: 'Publish the card first.' }, 404);

  const messages = [];
  let issued = null;
  if (input.invoice) {
    if (!card.product) return json({ error: 'Choose the gift for the invoice first.' }, 400);
    if (!card.invoiceEmail) return json({ error: 'Add the email address for the invoice first.' }, 400);
    // A test invoice stays off the card too, so a later real send gets a real number.
    const invoice = isTestEmail(env, card.invoiceEmail)
      ? newInvoice(card, TEST_INVOICE)
      : (card.invoice = await invoiceFor(env, card));
    issued = invoice.number;
    messages.push({
      kind: 'invoice',
      to: card.invoiceEmail,
      ...invoiceEmail(invoice),
      pdf: { name: `Tango-Garden-Invoice-${invoice.number}${invoice.corrects ? '-corrected' : ''}.pdf`, html: invoiceDocument(invoice) },
    });
  }
  if (input.card) {
    if (!card.cardEmail) return json({ error: 'Add the email address for the card first.' }, 400);
    const png = pngInput(input.qrPng);
    const front = pngInput(input.frontPng);
    // Shown in the body from our own site, /card/<slug>/front.png and qr.png
    // (an embedded cid: image didn't show in Gmail); the QR is also attached.
    if (png) await env.CARDS.put(imageKey(slug, 'qr.png'), base64ToBytes(png));
    if (front) await env.CARDS.put(imageKey(slug, 'front.png'), base64ToBytes(front));
    messages.push({
      kind: 'card',
      to: card.cardEmail,
      ...cardEmail(card, { qr: !!png, front: !!front, version: Date.now().toString(36) }),
      attachments: png ? [{ name: `qr-${slug}.png`, mimeType: 'image/png', base64: png }] : [],
    });
  }
  if (!messages.length) return json({ error: 'Nothing to send.' }, 400);

  // Save the invoice number before sending, so a failed send never reuses it.
  if (card.invoice) await saveCard(env, card);

  const res = await fetch(env.CARD_MAIL_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ secret: env.CARD_MAIL_SECRET, messages }),
  });
  const answer = await res.json().catch(() => ({}));
  if (!res.ok || !answer.ok) {
    console.error('mailer', res.status, answer);
    return json({ error: `The mailer didn't send: ${answer.error ?? `answer ${res.status}`}.` }, 502);
  }

  const now = new Date().toISOString();
  card.sent = { ...(card.sent ?? {}) };
  for (const m of messages) card.sent[m.kind] = now;
  await saveCard(env, card);
  return json({ sent: messages.map((m) => m.kind), invoice: issued ?? card.invoice?.number ?? null, card });
}
