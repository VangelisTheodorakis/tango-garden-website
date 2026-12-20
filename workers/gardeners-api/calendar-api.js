/**
 * Calendar routes of the tango-garden-gardeners Worker (all behind Access):
 *
 *   GET    /gardeners-area/api/calendar?from=…&to=…   entries of a period
 *   POST   /gardeners-area/api/calendar               add { entry, repeat, until | times, request }
 *   GET    /gardeners-area/api/calendar/<id>          all dates of its series { dates }
 *   PATCH  /gardeners-area/api/calendar/<id>          change { entry, later, times }
 *   DELETE /gardeners-area/api/calendar/<id>[?later=1]
 *   `request`: an id of the form's; saving again after an error replaces instead of adding twice.
 *   `later`: this date and all later ones of the same series; `times`: how many
 *   of them there should be (the last ones are deleted, or new ones added).
 *
 * Google Calendar (GOOGLE_CALENDAR_ID in wrangler.toml) is the only store. The
 * calendar is shared with the GA_SA_KEY service account ("Make changes to events").
 *
 * Website dates and participant-email events are copied into it by
 * syncManaged(): daily (cron trigger) and when someone opens the calendar, at
 * most every 10 minutes. Entries people added are not touched by it, except
 * planned ones that the website now has itself (isReplaced).
 */
import {
  FEEDS, applyChanges, feedEntries, fromGoogle, isReplaced, managedDiffers, managedId, mergeManaged, moveEntry, planSeries, popupEntry, repeatDates, toGoogle, validateEntry,
} from '../../src/lib/calendar.js';
import { SITE } from '../../src/lib/event-email.js';
import { addDays } from '../../src/lib/special-days.js';
import { verifyAccess } from './access.js';
import { accessToken } from './ga.js';

const API = '/gardeners-area/api/calendar';
const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const HOST = 'https://www.googleapis.com';
const SYNC_SECONDS = 600;
const BATCH = 50;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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

class GoogleError extends Error {
  constructor(status, detail) {
    super(`Google Calendar ${status}: ${detail}`);
    this.status = status;
  }
}

const eventsPath = (env, id = '') =>
  `/calendar/v3/calendars/${encodeURIComponent(env.GOOGLE_CALENDAR_ID)}/events${id ? `/${encodeURIComponent(id)}` : ''}`;

async function google(token, method, path, body) {
  const res = await fetch(HOST + path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new GoogleError(res.status, await res.text());
  return res.status === 204 ? null : res.json();
}

/** All events matching the parameters, repeating ones added in Google as single dates. */
async function listEvents(env, token, params) {
  const items = [];
  let pageToken;
  do {
    const q = new URLSearchParams({ singleEvents: 'true', maxResults: '2500', timeZone: 'Europe/Berlin', ...params });
    if (pageToken) q.set('pageToken', pageToken);
    const page = await google(token, 'GET', `${eventsPath(env)}?${q}`);
    items.push(...(page.items ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return items.filter((g) => g.status !== 'cancelled' && g.start);
}

/**
 * Sends many changes in one request (Google's batch endpoint): a Worker may
 * only make a limited number of requests per visit.
 * @param {{ method: string, path: string, body?: object }[]} calls
 * @returns {Promise<number[]>} the HTTP status of each call, in order
 */
async function sendBatch(token, calls) {
  const statuses = [];
  for (let i = 0; i < calls.length; i += BATCH) {
    const part = calls.slice(i, i + BATCH);
    const boundary = `tango-${crypto.randomUUID()}`;
    const body =
      part
        .map(
          (c, n) =>
            `--${boundary}\r\nContent-Type: application/http\r\nContent-ID: <item-${n}>\r\n\r\n` +
            `${c.method} ${c.path}\r\n` +
            (c.body ? `Content-Type: application/json; charset=utf-8\r\n\r\n${JSON.stringify(c.body)}\r\n` : '\r\n')
        )
        .join('') + `--${boundary}--\r\n`;
    const res = await fetch(`${HOST}/batch/calendar/v3`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/mixed; boundary=${boundary}` },
      body,
    });
    const answer = await res.text();
    if (!res.ok) throw new GoogleError(res.status, answer);
    const found = new Map(
      [...answer.matchAll(/Content-ID:\s*<?response-item-(\d+)>?[\s\S]*?HTTP\/[\d.]+ (\d{3})/gi)].map((m) => [Number(m[1]), Number(m[2])])
    );
    part.forEach((_, n) => statuses.push(found.get(n) ?? 0));
  }
  return statuses;
}

/** sendBatch, with one more try for calls Google refused only because they came too fast. */
async function changeAll(token, calls) {
  const statuses = await sendBatch(token, calls);
  const again = statuses.flatMap((s, i) => (s === 0 || s === 403 || s === 429 || s >= 500 ? [i] : []));
  if (again.length) {
    await new Promise((r) => setTimeout(r, 1500));
    (await sendBatch(token, again.map((i) => calls[i]))).forEach((s, n) => (statuses[again[n]] = s));
  }
  return statuses;
}

const done = (method, status) =>
  (status >= 200 && status < 300) || (method === 'POST' && status === 409) || (method === 'DELETE' && (status === 404 || status === 410));

/** How many of the calls failed for good. */
async function failures(token, calls) {
  const statuses = await changeAll(token, calls);
  const bad = statuses.filter((s, i) => !done(calls[i].method, s));
  if (bad.length) console.error('calendar batch', bad.join(' '));
  return bad.length;
}

/**
 * Adds events that carry their own id. If Google already has the id (a second
 * try, or the event was deleted since), that event is replaced.
 * @returns {Promise<number>} how many failed for good
 */
async function insertAll(env, token, bodies) {
  const statuses = await changeAll(token, bodies.map((body) => ({ method: 'POST', path: eventsPath(env), body })));
  const there = bodies.filter((_, i) => statuses[i] === 409);
  const bad = statuses.filter((s) => !done('POST', s));
  if (bad.length) console.error('calendar insert', bad.join(' '));
  const replace = there.map(({ id, ...body }) => ({ method: 'PATCH', path: eventsPath(env, id), body: { ...body, status: 'confirmed' } }));
  return bad.length + (replace.length ? await failures(token, replace) : 0);
}

/** The feeds as they are live on the site (so a date change needs no redeploy of this Worker). */
async function readFeeds() {
  const feeds = {};
  await Promise.all(
    Object.keys(FEEDS).map(async (name) => {
      try {
        const res = await fetch(`${SITE}/assets/data/${name}.json`);
        if (!res.ok) throw new Error(`answer ${res.status}`);
        const feed = await res.json();
        if (!Array.isArray(feed.events)) throw new Error('no events');
        feeds[name] = feed;
      } catch (err) {
        console.error(`feed ${name}`, err);
      }
    })
  );
  return feeds;
}

async function readPopups(env) {
  const events = [];
  let cursor;
  do {
    const page = await env.CARDS.list({ prefix: 'event:', cursor });
    events.push(...(await Promise.all(page.keys.map((k) => env.CARDS.get(k.name, 'json')))));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return events.filter(Boolean).map(popupEntry);
}

/**
 * Brings the managed entries in Google in line with their sources. A source
 * that can't be read is left alone, and past dates are never removed (the
 * feeds drop them after a while; the calendar keeps the year).
 */
export async function syncManaged(env, token, today = new Date().toISOString().slice(0, 10)) {
  const [feeds, popups, existing, upcoming] = await Promise.all([
    readFeeds(),
    readPopups(env),
    listEvents(env, token, { privateExtendedProperty: 'tgManaged=1' }),
    listEvents(env, token, { timeMin: `${today}T00:00:00Z` }),
  ]);
  const managed = mergeManaged(feedEntries(feeds), popups);
  const wanted = new Map(managed.map((e) => [managedId(e), e]));
  const there = new Map(existing.map((g) => [g.id, g]));

  const inserts = [];
  const changes = [];
  for (const [id, entry] of wanted) {
    const g = there.get(id);
    if (!g) inserts.push({ id, ...toGoogle(entry) });
    else if (managedDiffers(entry, g)) changes.push({ method: 'PATCH', path: eventsPath(env, id), body: toGoogle(entry) });
  }
  for (const [id, g] of there) {
    if (wanted.has(id) || fromGoogle(g).date < today) continue;
    const { tgSource, tgFeed } = g.extendedProperties.private;
    if (tgSource === 'website' && !feeds[tgFeed]) continue;
    changes.push({ method: 'DELETE', path: eventsPath(env, id) });
  }

  // The website's own dates first: a planned one only goes once its date is really there.
  const missing = inserts.length ? await insertAll(env, token, inserts) : 0;
  if (!missing) {
    for (const g of upcoming) {
      if (isReplaced(fromGoogle(g), managed)) changes.push({ method: 'DELETE', path: eventsPath(env, g.id) });
    }
  }
  if (changes.length) await failures(token, changes);
}

/** Daily run (cron trigger in wrangler.toml). */
export async function scheduledSync(env) {
  if (!env.GOOGLE_CALENDAR_ID) return;
  await syncManaged(env, await accessToken(env.GA_SA_KEY, SCOPE));
}

async function syncIfDue(env, token) {
  const marker = new Request('https://gardeners-cache.internal/calendar-sync');
  if (await caches.default.match(marker)) return;
  await syncManaged(env, token);
  await caches.default.put(marker, new Response('1', { headers: { 'cache-control': `max-age=${SYNC_SECONDS}` } }));
}

async function list(env, token, url) {
  const from = url.searchParams.get('from') ?? '';
  const to = url.searchParams.get('to') ?? '';
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || to < from) return json({ error: 'from and to must be dates' }, 400);
  let synced = true;
  try {
    await syncIfDue(env, token);
  } catch (err) {
    console.error('calendar sync', err);
    synced = false;
  }
  // A day more on each side, so the time zone never cuts off an evening.
  const events = await listEvents(env, token, {
    timeMin: `${addDays(from, -1)}T00:00:00Z`,
    timeMax: `${addDays(to, 2)}T00:00:00Z`,
    orderBy: 'startTime',
  });
  return json({ entries: events.map(fromGoogle).filter((e) => e.date <= to && e.endDate >= from), synced });
}

async function create(env, token, input) {
  const checked = validateEntry(input.entry);
  if ('error' in checked) return json({ error: checked.error }, 400);
  const repeat = repeatDates(checked.entry.date, input.repeat, { until: input.until, times: input.times });
  if ('error' in repeat) return json({ error: repeat.error }, 400);
  // Our own ids, the same ones when the form is saved again: no date is ever added twice.
  const request = /^[0-9a-f-]{36}$/.test(input.request) ? input.request : crypto.randomUUID();
  const series = repeat.dates.length > 1 ? request : undefined;
  const bodies = repeat.dates.map((date, i) => ({
    id: `${request.replace(/-/g, '')}${String(i).padStart(2, '0')}`,
    ...toGoogle({ ...moveEntry(checked.entry, date), series, repeat: input.repeat }),
  }));
  return report(await insertAll(env, token, bodies), bodies.length, 'added');
}

/** The answer after a change to several dates: never silent about dates that didn't work. */
function report(failed, total, word) {
  if (!failed) return json({ ok: true, count: total });
  return json({ error: `Only ${total - failed} of ${total} dates could be ${word}. Please check the calendar.` }, 502);
}

/** The event with this id, plus all later dates of its series if asked for. */
async function targets(env, token, id, later) {
  const g = await google(token, 'GET', `${eventsPath(env, id)}?timeZone=Europe%2FBerlin`);
  if (g.status === 'cancelled' || !g.start) throw new GoogleError(404, 'deleted');
  const entry = fromGoogle(g);
  if (!later || !entry.series) return { entry, events: [g] };
  const series = await wholeSeries(env, token, entry);
  return { entry, events: series.filter((s) => fromGoogle(s).date >= entry.date) };
}

const wholeSeries = async (env, token, entry) =>
  (await listEvents(env, token, { privateExtendedProperty: `tgSeries=${entry.series}` })).sort((a, b) =>
    fromGoogle(a).date.localeCompare(fromGoogle(b).date)
  );

/** The dates of the series an entry belongs to, for the form. */
async function seriesDates(env, token, id) {
  const { entry } = await targets(env, token, id, false);
  const events = entry.series ? await wholeSeries(env, token, entry) : [];
  return json({ dates: entry.series ? events.map((g) => fromGoogle(g).date) : [entry.date] });
}

async function change(env, token, id, input) {
  const checked = validateEntry(input.entry);
  if ('error' in checked) return json({ error: checked.error }, 400);
  const { entry: before, events } = await targets(env, token, id, input.later === true);
  if (before.source) return json({ error: 'This date comes from elsewhere and is changed there.' }, 409);
  const { series, repeat } = before;
  const inSeries = input.later === true && series;
  const plan = planSeries(
    events.map((g) => fromGoogle(g).date),
    { date: checked.entry.date, repeat, times: inSeries ? input.times : undefined }
  );
  if ('error' in plan) return json({ error: plan.error }, 400);

  const calls = events.map((g, i) => {
    if (i >= plan.kept.length) return { method: 'DELETE', path: eventsPath(env, g.id) };
    const old = fromGoogle(g);
    const entry = moveEntry(applyChanges(old, before, checked.entry), plan.kept[i]);
    const body = toGoogle(entry);
    // Unchanged notes keep the formatting someone gave them in Google.
    if (entry.notes === old.notes) delete body.description;
    return { method: 'PATCH', path: eventsPath(env, g.id), body };
  });
  for (const date of plan.added) {
    const body = { id: crypto.randomUUID().replace(/-/g, ''), ...toGoogle({ ...moveEntry(checked.entry, date), series, repeat }) };
    calls.push({ method: 'POST', path: eventsPath(env), body });
  }
  return report(await failures(token, calls), calls.length, 'changed');
}

async function remove(env, token, id, later) {
  const { entry, events } = await targets(env, token, id, later);
  if (entry.source) return json({ error: 'This date comes from elsewhere and is removed there.' }, 409);
  const calls = events.map((g) => ({ method: 'DELETE', path: eventsPath(env, g.id) }));
  return report(await failures(token, calls), calls.length, 'deleted');
}

export async function handleCalendar(request, env, url) {
  if (!(await verifyAccess(request, env))) return json({ error: 'unauthorized' }, 401);
  if (!env.GOOGLE_CALENDAR_ID) return json({ error: 'The Google calendar is not set up yet (GOOGLE_CALENDAR_ID).' }, 503);

  const id = decodeURIComponent(url.pathname.slice(API.length).replace(/^\//, ''));
  if (id && !/^[\w@.-]+$/.test(id)) return json({ error: 'invalid id' }, 400);
  const allowed = id ? ['GET', 'PATCH', 'DELETE'] : ['GET', 'POST'];
  if (!allowed.includes(request.method)) return json({ error: 'method not allowed' }, 405);
  if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) return json({ error: 'forbidden' }, 403);

  let input = {};
  if (request.method === 'POST' || request.method === 'PATCH') {
    input = await request.json().catch(() => null);
    if (!input || typeof input !== 'object') return json({ error: 'The request is not valid JSON.' }, 400);
  }

  try {
    const token = await accessToken(env.GA_SA_KEY, SCOPE);
    if (request.method === 'GET' && id) return await seriesDates(env, token, id);
    if (request.method === 'GET') return await list(env, token, url);
    if (request.method === 'POST') return await create(env, token, input);
    if (request.method === 'PATCH') return await change(env, token, id, input);
    return await remove(env, token, id, url.searchParams.get('later') === '1');
  } catch (err) {
    console.error(err);
    if (err instanceof GoogleError && id && (err.status === 404 || err.status === 410)) {
      return json({ error: 'This entry no longer exists. Reload the calendar.' }, 404);
    }
    if (err instanceof GoogleError && (err.status === 403 || err.status === 404)) {
      return json({ error: 'No access to the Google calendar: check its sharing and that the Google Calendar API is on.' }, 502);
    }
    return json({ error: 'Google Calendar did not answer. Please try again.' }, 502);
  }
}
