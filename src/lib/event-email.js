/**
 * Participant email for a one-off event (a pop-up class, a collaboration):
 * the confirmation that goes to everyone who signed up, BCC, from bookings@.
 *
 * Shared by the editor page (/gardeners-area/emails, live preview) and the
 * tango-garden-gardeners Worker (workers/gardeners-api/events-api.js), which
 * renders the final email and hands it to the Apps Script mailer to become a
 * Gmail draft. Same look as the ESN × Tango Garden email of Dec 2026.
 *
 * Images are hosted, not embedded: the logo from the site, the event banner
 * from the Worker (/event/<slug>/banner.jpg). Embedded cid: images were
 * dropped or swapped around by Gmail; hosted ones stay where they are.
 * The calendar file is hosted too (/event/<slug>.ics), so a new event needs
 * no site commit.
 *
 * Pure functions only: no DOM, no fetch.
 */

export const SITE = 'https://tangogarden.de';
export const LOGO_URL = `${SITE}/assets/email/tango-garden-logo.png`;
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_RECIPIENTS = 450;
/** Emails per request to the mailer (MAX_SEND in CardMailer.gs). */
export const MAX_SEND = 20;

export const DEFAULT_CHECKLIST = [
  'Arrive 10 minutes early so we can start on time.',
  'Wear comfortable clothes and clean socks or indoor shoes with smooth soles.',
  "Can't make it? Please let us know at least 24 hours before, so someone from the waiting list can take your spot.",
  'Bring an open mind and leave perfection at the door.',
];

export const eventIcsUrl = (slug) => `${SITE}/event/${slug}.ics`;
export const eventBannerUrl = (slug, version = '') =>
  `${SITE}/event/${slug}/banner.jpg${version ? `?v=${encodeURIComponent(version)}` : ''}`;

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function utcDate(iso) {
  if (!DATE_RE.test(String(iso ?? ''))) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : d;
}

const fmt = (iso, opts) => {
  const d = utcDate(iso);
  return d ? new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...opts }).format(d) : '';
};
/** "Sunday, 13 December 2026" */
export const longDate = (iso) => fmt(iso, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
/** "Sun 13 Dec" */
export const shortDate = (iso) => fmt(iso, { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
/** "13 December" */
const dayMonth = (iso) => fmt(iso, { day: 'numeric', month: 'long' });

export const defaultSubject = (ev) =>
  `You're in: ${ev.title || 'your Tango Garden event'}${ev.date ? `, ${shortDate(ev.date)}` : ''}`;

export const defaultIntro = (ev) =>
  `Thanks for registering! We're really looking forward to dancing with you${ev.date ? ` on ${dayMonth(ev.date)}` : ''}. ` +
  // Ticket lists often have one email for two tickets: the second guest only hears from us through the buyer.
  'Bought a ticket for a friend? Please pass this email on to them.';

/** One-off "Add to Google Calendar" link (no repeat rule). */
export function googleCalendarLink(ev) {
  if (!utcDate(ev.date) || !TIME_RE.test(ev.start ?? '') || !TIME_RE.test(ev.end ?? '')) return '';
  const stamp = (t) => `${ev.date.replace(/-/g, '')}T${t.replace(':', '')}00`;
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: ev.title,
    dates: `${stamp(ev.start)}/${stamp(ev.end)}`,
    ctz: 'Europe/Berlin',
    location: ev.address || ev.place,
    details: calendarDetails(ev),
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

const calendarDetails = (ev) =>
  `${ev.title}. No partner needed, come as you are.${ev.whatsapp ? ` Event chat: ${ev.whatsapp}` : ''}`;

/** The shape buildIcs() (src/lib/ics.js) expects, for /event/<slug>.ics. */
export function icsInput(ev) {
  return {
    course: {
      slug: `event-${ev.slug}`,
      title: ev.title,
      description: calendarDetails(ev),
      location: ev.address || ev.place,
      mapsUrl: ev.mapsUrl || undefined,
      timezone: 'Europe/Berlin',
    },
    events: [{ date: ev.date, time: `${ev.start} – ${ev.end}` }],
  };
}

const utm = (slug) =>
  `${SITE}/?utm_source=email&utm_medium=participant-email&utm_campaign=${encodeURIComponent(slug || 'event')}`;

const FONT = "-apple-system,BlinkMacSystemFont,&#39;Segoe UI&#39;,Roboto,&#39;Helvetica Neue&#39;,Arial,sans-serif";
const LABEL = 'margin:0 0 10px 0;font-size:12px;letter-spacing:1.5px;text-transform:uppercase;font-weight:600;color:#2d5016';
const BUTTON = 'display:inline-block;font-weight:600;color:#ffffff;text-decoration:none';

const row = (icon, label, value) =>
  `<tr><td width="32%" valign="top" style="padding:8px 0;font-size:14px;color:#718096">${icon} ${label}</td>` +
  `<td valign="top" style="padding:8px 0;font-size:15px;font-weight:600;color:#2d5016">${value}</td></tr>`;

/**
 * Apps Script's GmailApp turns every character outside the Basic Multilingual
 * Plane (emoji such as 📅) into "?". As HTML entities they arrive intact; in
 * the subject and plain text, where entities don't work, they are left out.
 */
const ASTRAL = /[\u{10000}-\u{10FFFF}]/gu;
export const entityEmoji = (s) => s.replace(ASTRAL, (c) => `&#x${c.codePointAt(0).toString(16).toUpperCase()};`);
export const dropEmoji = (s) =>
  s.replace(/[\u{10000}-\u{10FFFF}]️?[ \t]?/gu, '').replace(/[ \t]+$/gm, '').trim();

/** The given (already escaped) text as a link to the event's directions, if it has one. */
const mapsLink = (ev, html) =>
  ev.mapsUrl
    ? `<a href="${esc(ev.mapsUrl)}" target="_blank" style="color:#2d5016;text-decoration:underline">${html}</a>`
    : html;

/** Keeps short phrases together ("UniSport Köln", "Wall 1"): spaces become no-break, commas still wrap. */
const nowrapParts = (s) => esc(s).split(', ').map((p) => p.replace(/ /g, '&nbsp;')).join(', ');

/**
 * @param {object} ev  a validated event (see validateEvent)
 * @param {{ bannerUrl?: string }} [opts]  bannerUrl overrides the hosted banner (the editor preview uses a data: URL)
 * @returns {{ subject: string, html: string, text: string }}
 */
export function eventEmail(ev, opts = {}) {
  const subject = dropEmoji(ev.subject || defaultSubject(ev));
  const intro = ev.intro || defaultIntro(ev);
  const checklist = (ev.checklist?.length ? ev.checklist : DEFAULT_CHECKLIST).filter(Boolean);
  const bannerUrl = opts.bannerUrl ?? (ev.banner ? eventBannerUrl(ev.slug, ev.banner) : '');
  const gcal = googleCalendarLink(ev);
  const ics = eventIcsUrl(ev.slug);
  const time = ev.start && ev.end ? `${ev.start} – ${ev.end}` : '';

  const details = [
    ev.date && row('📅', 'Date', esc(longDate(ev.date))),
    time && row('🕖', 'Time', esc(time)),
    // Linked as a whole to the directions link: otherwise Gmail links only the
    // street it recognises ("Girlitzweg 30") to a Maps search of its own.
    ev.place && row('📍', 'Location', mapsLink(ev, nowrapParts(ev.place))),
    ev.price && row('💶', 'Price', esc(ev.price)),
  ]
    .filter(Boolean)
    .join('\n');

  const whatsapp = ev.whatsapp
    ? `
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:15px">
<tr><td align="center" bgcolor="#F5F1E8" style="background-color:#f5f1e8;border-radius:8px;padding:20px">
<p style="${LABEL}">💬 Join the event chat</p>
<p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#333333">We&#39;ve set up a WhatsApp group for everyone joining. We&#39;ll share last-minute updates there, and it&#39;s an easy way to say hi before we meet.</p>
<table cellpadding="0" cellspacing="0" border="0" align="center"><tr><td bgcolor="#2D5016" style="background-color:#2d5016;border-radius:6px">
<a href="${esc(ev.whatsapp)}" target="_blank" style="${BUTTON};padding:12px 22px;font-size:15px">Join the WhatsApp group</a>
</td></tr></table>
<p style="margin:12px 0 0 0;font-size:13px;line-height:1.5;color:#718096">Joining is optional. Please note that other members of the group can see your phone number.</p>
</td></tr>
</table>`
    : '';

  const calendar = gcal
    ? `
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:15px">
<tr><td bgcolor="#F5F1E8" style="background-color:#f5f1e8;border-radius:8px;padding:20px">
<p style="${LABEL.replace('0 0 10px 0', '0 0 12px 0')}">📅 Add it to your calendar</p>
<table cellpadding="0" cellspacing="0" border="0"><tr>
<td bgcolor="#2D5016" style="background-color:#2d5016;border-radius:6px">
<a href="${esc(gcal)}" target="_blank" style="${BUTTON};padding:10px 18px;font-size:14px">Google Calendar</a>
</td>
<td width="10" style="width:10px;font-size:0;line-height:0">&nbsp;</td>
<td bgcolor="#2D5016" style="background-color:#2d5016;border-radius:6px">
<a href="${esc(ics)}" target="_blank" style="${BUTTON};padding:10px 18px;font-size:14px">Apple / Outlook</a>
</td>
</tr></table>
</td></tr>
</table>`
    : '';

  const ticks = checklist
    .map((item, i) => {
      const pad = i === checklist.length - 1 ? '0' : '0 0 12px 0';
      return (
        `<tr><td width="25" valign="top" style="padding:${pad};font-size:15px;font-weight:bold;color:#ffffff">✓</td>` +
        `<td valign="top" style="padding:${pad};font-size:15px;line-height:1.5;color:#ffffff">${esc(item)}</td></tr>`
      );
    })
    .join('\n');

  const where = ev.mapsUrl
    ? `<br><a href="${esc(ev.mapsUrl)}" target="_blank" style="color:#2d5016;font-weight:600;text-decoration:none">Get Directions</a>`
    : '';

  const html = `<table width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F5F1E8" style="background-color:#f5f1e8">
<tr><td align="center" style="padding:0">
<table width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:600px;background-color:#ffffff;font-family:${FONT};color:#333333">

<tr><td align="center" bgcolor="#3F6B1F" style="background-color:#3f6b1f;padding:30px 20px">
<img src="${esc(LOGO_URL)}" alt="Tango Garden" width="120" style="display:block;width:120px;max-width:120px;height:auto;border:0;margin:0 auto 12px auto">
<p style="margin:0;font-size:26px;line-height:1.2;font-weight:700;color:#ffffff">See you on the dance floor</p>
</td></tr>
${
  bannerUrl
    ? `
<tr><td align="center" style="padding:16px 20px 0 20px">
<img src="${esc(bannerUrl)}" alt="${esc(ev.title)}" width="560" style="display:block;width:100%;max-width:560px;height:auto;border:0;margin:0 auto">
</td></tr>
`
    : ''
}
<tr><td style="padding:20px">

<table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:20px">
<tr><td align="center" bgcolor="#F5F1E8" style="background-color:#f5f1e8;border-radius:8px;padding:20px">
<p style="margin:0 0 10px 0;font-size:22px;font-weight:700;color:#2d5016">Your spot is confirmed</p>
<p style="margin:0;font-size:16px;line-height:1.6;color:#333333">${esc(intro)}</p>
</td></tr>
</table>

<table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:20px;border:2px solid #f5f1e8;border-radius:8px">
<tr><td style="padding:20px">
<p style="margin:0 0 15px 0;padding-bottom:15px;border-bottom:1px solid #e2e8f0;text-align:center;font-size:20px;font-weight:700;color:#2d5016">${esc(ev.title)}</p>
<p style="${LABEL}">Event Details</p>
<table width="100%" cellpadding="0" cellspacing="0" border="0">
${details}
</table>
</td></tr>
</table>
${whatsapp}
${calendar}

<table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0">
<tr><td bgcolor="#3F6B1F" style="background-color:#3f6b1f;border-radius:12px;padding:25px 20px;color:#ffffff">
<p style="margin:0 0 15px 0;font-size:22px;font-weight:700;color:#ffffff">Before you come</p>
<table width="100%" cellpadding="0" cellspacing="0" border="0">
${ticks}
</table>
</td></tr>
</table>

<table width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td bgcolor="#F5F1E8" style="background-color:#f5f1e8;border-radius:8px;padding:20px">
<p style="${LABEL}">📍 Where to find us</p>
<p style="margin:0;font-size:15px;line-height:1.6;color:#333333"><strong>${mapsLink(ev, esc(ev.address || ev.place))}</strong>${where}</p>
</td></tr>
</table>

</td></tr>

<tr><td align="center" bgcolor="#2D5016" style="background-color:#2d5016;padding:25px 20px;font-size:14px;line-height:1.6;color:#cbd5c0">
<p style="margin:0 0 10px 0;color:#cbd5c0"><strong>Tango Garden</strong><br><a href="${esc(utm(ev.slug))}" target="_blank" style="color:#9cc94a;text-decoration:none">tangogarden.de</a></p>
<p style="margin:0 0 10px 0;color:#cbd5c0">Questions? Just reply to this email or write to <a href="mailto:hello@tangogarden.de" style="color:#9cc94a;text-decoration:none">hello@tangogarden.de</a></p>
<p style="margin:0;color:#cbd5c0">See you in the garden,<br><strong>Kristina, Vangelis &amp; The Tango Garden Team</strong></p>
</td></tr>

</table>
</td></tr>
</table>
`;

  const text = [
    'Your spot is confirmed!',
    '',
    intro,
    '',
    ev.title,
    ev.date ? `Date: ${longDate(ev.date)}` : null,
    time ? `Time: ${time}` : null,
    ev.address || ev.place ? `Location: ${ev.address || ev.place}` : null,
    ev.mapsUrl ? `Directions: ${ev.mapsUrl}` : null,
    ev.price ? `Price: ${ev.price}` : null,
    '',
    ...(ev.whatsapp
      ? [
          `Join the event chat on WhatsApp: ${ev.whatsapp}`,
          'Joining is optional. Please note that other members of the group can see your phone number.',
          '',
        ]
      : []),
    ...(gcal ? ['Add it to your calendar:', `Google Calendar: ${gcal}`, `Apple Calendar / Outlook: ${ics}`, ''] : []),
    'Before you come:',
    ...checklist.map((c) => `- ${c}`),
    '',
    'Questions? Just reply to this email or write to hello@tangogarden.de',
    '',
    'See you in the garden,',
    'Kristina, Vangelis & The Tango Garden Team',
    SITE,
  ]
    .filter((l) => l !== null)
    .join('\n');

  return { subject, html: entityEmoji(html), text: dropEmoji(text) };
}

const LIMITS = {
  title: 120,
  subject: 150,
  intro: 600,
  place: 120,
  address: 200,
  price: 40,
  mapsUrl: 300,
  whatsapp: 200,
};

const httpsUrl = (v) => {
  try {
    const u = new URL(v);
    return u.protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * @typedef {{
 *   slug: string, title: string, subject: string, intro: string,
 *   date: string, start: string, end: string, place: string, address: string,
 *   mapsUrl: string, price: string, whatsapp: string, checklist: string[]
 * }} EventData
 */

/**
 * Checks and trims what the editor sends. Never trusts the client: the
 * Worker runs this before storing.
 * @param {any} input
 * @returns {{ event: EventData, error?: undefined } | { error: string, event?: undefined }}
 */
export function validateEvent(input) {
  const v = (k) => (typeof input?.[k] === 'string' ? input[k].trim() : '');
  const ev = {
    slug: v('slug').toLowerCase(),
    title: v('title'),
    subject: v('subject'),
    intro: v('intro'),
    date: v('date'),
    start: v('start'),
    end: v('end'),
    place: v('place'),
    address: v('address'),
    mapsUrl: v('mapsUrl'),
    price: v('price'),
    whatsapp: v('whatsapp'),
    checklist: (Array.isArray(input?.checklist) ? input.checklist : String(input?.checklist ?? '').split('\n'))
      .map((s) => String(s).trim())
      .filter(Boolean),
  };
  if (!ev.title) return { error: 'Add the event title.' };
  if (!SLUG_RE.test(ev.slug) || ev.slug.length > 60) return { error: 'The link needs lowercase letters, numbers and dashes.' };
  if (!utcDate(ev.date)) return { error: 'Add a valid date.' };
  if (!TIME_RE.test(ev.start) || !TIME_RE.test(ev.end)) return { error: 'Add start and end time as HH:MM.' };
  if (ev.end <= ev.start) return { error: 'The end time must be after the start time.' };
  if (!ev.place) return { error: 'Add the location.' };
  for (const [k, max] of Object.entries(LIMITS)) {
    if (ev[k].length > max) return { error: `"${k}" is too long (at most ${max} characters).` };
  }
  if (ev.mapsUrl && !httpsUrl(ev.mapsUrl)) return { error: 'The directions link must start with https://' };
  if (ev.whatsapp && !/^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]+$/.test(ev.whatsapp)) {
    return { error: 'The WhatsApp link should look like https://chat.whatsapp.com/…' };
  }
  if (ev.checklist.length > 8 || ev.checklist.some((c) => c.length > 200)) {
    return { error: '"Before you come" takes up to 8 lines of up to 200 characters.' };
  }
  return { event: ev };
}

const EMAIL_RE = /^[^\s@<>"',;:()]+@[^\s@<>"',;:()]+\.[a-z]{2,}$/i;
export const isEmail = (s) => EMAIL_RE.test(String(s ?? ''));

/**
 * Every email address found in the given strings (spreadsheet cells, pasted
 * text), lowercased, without duplicates, in the order they first appear.
 * @param {string[] | string} input
 * @returns {string[]}
 */
export function extractEmails(input) {
  const seen = new Set();
  for (const s of Array.isArray(input) ? input : [input]) {
    for (const m of String(s ?? '').matchAll(/[^\s@<>"',;:()[\]]+@[^\s@<>"',;:()[\]]+\.[a-z]{2,}/gi)) {
      const email = m[0].replace(/^mailto:/i, '').replace(/\.+$/, '').toLowerCase();
      if (isEmail(email)) seen.add(email);
    }
  }
  return [...seen];
}
