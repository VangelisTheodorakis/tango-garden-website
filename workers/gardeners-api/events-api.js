/**
 * Event-confirmation routes of the tango-garden-gardeners Worker.
 *
 *   GET    /event/<slug>.ics                        public calendar file of the event
 *   GET    /event/<slug>/banner.jpg                 public banner image the email shows
 *   GET    /gardeners-area/api/events               list, for the editor
 *   GET    /gardeners-area/api/events/sent-counts   how many got each event's email so far (from Gmail)
 *   GET    /gardeners-area/api/events/<slug>        one event, to edit it
 *   PUT    /gardeners-area/api/events/<slug>        save (create or replace)
 *   DELETE /gardeners-area/api/events/<slug>        remove (its .ics and banner links stop working)
 *   POST   /gardeners-area/api/events/<slug>/draft  make a Gmail test draft to the signed-in team member
 *   POST   /gardeners-area/api/events/<slug>/send   email each of { recipients: [...], again, updated } (at most MAX_SEND)
 *   POST   /gardeners-area/api/events/<slug>/check  who of { recipients: [...] } already got the email
 *
 * Events live in the CARDS KV namespace (key `event:<slug>`, banner bytes
 * `event-banner:<slug>`). Participants' addresses are never stored: they come
 * with the send request, go to the Apps Script mailer (CardMailer.gs, which
 * sends from the bookings@ account and skips who already got it) and are forgotten.
 * Same Access check as the dashboard; writes must come from the site (Origin).
 */
import { buildIcs } from '../../src/lib/ics.js';
import { MAX_RECIPIENTS, MAX_SEND, SLUG_RE, eventEmail, icsInput, isEmail, validateEvent } from '../../src/lib/event-email.js';
import { verifyAccess } from './access.js';

const API = '/gardeners-area/api/events';
const key = (slug) => `event:${slug}`;
const bannerKey = (slug) => `event-banner:${slug}`;
const MAX_BANNER_BASE64 = 1_400_000; // ~1 MB of JPEG; the editor sends ~100–300 KB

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

const notFound = () => new Response('Not found', { status: 404, headers: { 'x-robots-tag': 'noindex' } });

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** A JPEG sent by the editor, as base64, or '' if it isn't one we accept. */
const jpegInput = (v) =>
  typeof v === 'string' && v.length < MAX_BANNER_BASE64 && /^[A-Za-z0-9+/=]+$/.test(v) && v.startsWith('/9j/') ? v : '';

async function publicFile(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return notFound();
  const rest = url.pathname.slice('/event/'.length);
  const ics = rest.match(/^([a-z0-9-]+)\.ics$/);
  const banner = rest.match(/^([a-z0-9-]+)\/banner\.jpg$/);
  const slug = (ics ?? banner)?.[1];
  if (!slug || !SLUG_RE.test(slug) || !env.CARDS) return notFound();

  if (banner) {
    const jpg = await env.CARDS.get(bannerKey(slug), 'arrayBuffer');
    return jpg
      ? new Response(jpg, {
          headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=3600', 'x-robots-tag': 'noindex' },
        })
      : notFound();
  }
  const ev = await env.CARDS.get(key(slug), 'json');
  if (!ev) return notFound();
  const { course, events } = icsInput(ev);
  return new Response(buildIcs(course, events, { dtstamp: new Date(ev.updated ?? Date.now()) }), {
    headers: {
      'content-type': 'text/calendar; charset=utf-8',
      'content-disposition': `inline; filename="${slug}.ics"`,
      'cache-control': 'public, max-age=300',
      'x-robots-tag': 'noindex',
    },
  });
}

export async function handleEvents(request, env, url) {
  if (url.pathname.startsWith('/event/')) return publicFile(request, env, url);

  const user = await verifyAccess(request, env);
  if (!user) return json({ error: 'unauthorized' }, 401);
  if (!env.CARDS) return json({ error: 'Storage (KV namespace CARDS) is not set up yet.' }, 503);

  const rest = url.pathname.slice(API.length);
  if (rest === '' || rest === '/') {
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405);
    const events = [];
    let cursor;
    do {
      const page = await env.CARDS.list({ prefix: 'event:', cursor });
      for (const k of page.keys) events.push({ slug: k.name.slice(6), ...(k.metadata ?? {}) });
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    events.sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
    return json({ events });
  }

  if (rest === '/sent-counts') {
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405);
    const asked = await askMailer(env, { sentCounts: true });
    if (asked.error) return json({ error: asked.error }, asked.status);
    return json({ counts: asked.answer.counts ?? {} });
  }

  const [slug, action] = rest.replace(/^\//, '').replace(/\/$/, '').split('/');
  if (!SLUG_RE.test(slug ?? '')) return json({ error: 'invalid address' }, 400);
  if (action && !['draft', 'send', 'check'].includes(action)) return json({ error: 'not found' }, 404);

  if (request.method === 'GET' && !action) {
    const ev = await env.CARDS.get(key(slug), 'json');
    return ev ? json({ event: ev }) : json({ error: 'not found' }, 404);
  }

  const allowed = action ? ['POST'] : ['PUT', 'DELETE'];
  if (!allowed.includes(request.method)) return json({ error: 'method not allowed' }, 405);
  if (request.headers.get('origin') !== url.origin) return json({ error: 'forbidden' }, 403);

  if (request.method === 'DELETE') {
    await env.CARDS.delete(key(slug));
    await env.CARDS.delete(bannerKey(slug));
    return json({ deleted: slug });
  }

  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: 'The request is not valid JSON.' }, 400);
  }

  if (action === 'draft') return makeTestDraft(env, slug, user);
  if (action === 'send') return sendEmails(env, slug, input);
  if (action === 'check') return checkContacted(env, slug, input);

  const result = validateEvent(input);
  if ('error' in result) return json({ error: result.error }, 400);
  if (result.event.slug !== slug) return json({ error: 'The link does not match the event.' }, 400);

  const before = await env.CARDS.get(key(slug), 'json');
  const ev = { ...result.event, updated: new Date().toISOString() };
  const jpeg = jpegInput(input.bannerJpeg);
  if (input.bannerJpeg && !jpeg) return json({ error: 'The banner could not be read (JPEG up to ~1 MB).' }, 400);
  if (jpeg) {
    await env.CARDS.put(bannerKey(slug), base64ToBytes(jpeg));
    ev.banner = Date.now().toString(36); // version, so clients fetch the new image
  } else if (input.removeBanner) {
    await env.CARDS.delete(bannerKey(slug));
  } else if (before?.banner) {
    ev.banner = before.banner;
  }
  if (before?.drafts) ev.drafts = before.drafts;
  await save(env, ev);
  return json({ event: ev });
}

function save(env, ev) {
  return env.CARDS.put(key(ev.slug), JSON.stringify(ev), {
    metadata: { title: ev.title, date: ev.date, updated: ev.updated, drafts: ev.drafts },
  });
}

/** The participants in a request, tidied: { recipients } or { error }. */
function readRecipients(input) {
  const raw = Array.isArray(input.recipients) ? input.recipients : [];
  const recipients = [...new Set(raw.map((r) => String(r).trim().toLowerCase()))];
  const bad = recipients.filter((r) => !isEmail(r));
  if (bad.length) return { error: `Not an email address: ${bad.slice(0, 3).join(', ')}` };
  if (!recipients.length) return { error: 'Add the participants first.' };
  if (recipients.length > MAX_RECIPIENTS) return { error: `At most ${MAX_RECIPIENTS} participants per email.` };
  return { recipients };
}

/** Asks the Apps Script mailer: { answer }, or { error, status } in words for the editor. */
async function askMailer(env, body) {
  if (!env.CARD_MAIL_URL || !env.CARD_MAIL_SECRET) {
    return { status: 503, error: 'The mailer is not set up yet (CARD_MAIL_URL / CARD_MAIL_SECRET).' };
  }
  const res = await fetch(env.CARD_MAIL_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ secret: env.CARD_MAIL_SECRET, ...body }),
  });
  const answer = await res.json().catch(() => ({}));
  if (res.ok && answer.ok) return { answer };
  console.error('mailer', Object.keys(body)[0], res.status, answer.error);
  return {
    status: 502,
    error:
      answer.error === 'no messages'
        ? 'The mailer is an older version: publish a new version of CardMailer.gs.'
        : `The mailer could not do it: ${answer.error ?? `answer ${res.status}`}.`,
  };
}

/**
 * Splits the participants into those who already got this event's email (sent,
 * or in a draft still waiting in Gmail) and those who didn't. Gmail itself is
 * the record, so nothing is stored here.
 */
async function checkContacted(env, slug, input) {
  const { recipients, error } = readRecipients(input);
  if (error) return json({ error }, 400);
  const asked = await askMailer(env, { contacted: { slug } });
  if (asked.error) return json({ error: asked.error }, asked.status);
  const known = new Set(asked.answer.addresses);
  return json({
    fresh: recipients.filter((r) => !known.has(r)),
    contacted: recipients.filter((r) => known.has(r)),
  });
}

/** A Gmail draft of the email, with [TEST] in the subject, only to the signed-in team member. */
async function makeTestDraft(env, slug, user) {
  const ev = await env.CARDS.get(key(slug), 'json');
  if (!ev) return json({ error: 'Save the event first.' }, 404);
  const email = eventEmail(ev);
  const asked = await askMailer(env, {
    draft: { to: user, bcc: [], subject: `[TEST] ${email.subject}`, html: email.html, text: email.text },
  });
  if (asked.error) return json({ error: asked.error }, asked.status);

  ev.drafts = [...(ev.drafts ?? []), { at: new Date().toISOString(), test: true, count: 0 }].slice(-10);
  await save(env, ev);
  return json({ ok: true, to: user });
}

/**
 * Sends the email to each participant separately. The mailer skips everyone who
 * already got it (unless `again`), so a repeated request never sends twice.
 */
async function sendEmails(env, slug, input) {
  const ev = await env.CARDS.get(key(slug), 'json');
  if (!ev) return json({ error: 'Save the event first.' }, 404);
  // KV can serve an older copy for a minute after a save: never email that one.
  if (ev.updated !== input.updated) {
    return json({ error: 'The event was changed a moment ago and is not ready everywhere yet. Nothing was sent: try again in a minute.' }, 409);
  }
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
  if (ev.date < today) return json({ error: 'This event is over, so nothing was sent.' }, 409);
  const { recipients, error } = readRecipients(input);
  if (error) return json({ error }, 400);
  if (recipients.length > MAX_SEND) return json({ error: `At most ${MAX_SEND} participants at a time.` }, 400);

  const { subject, html, text } = eventEmail(ev);
  const asked = await askMailer(env, { send: { slug, to: recipients, again: input.again === true, subject, html, text } });
  if (asked.error) return json({ error: asked.error }, asked.status);
  const { sent = [], skipped = [], failed = [] } = asked.answer;
  return json({ sent, skipped, failed });
}
