import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../workers/gardeners-api/access.js', () => ({ verifyAccess: async () => 'team@tangogarden.de' }));
const { handleEvents } = await import('../../workers/gardeners-api/events-api.js');

/** In-memory stand-in for the CARDS KV namespace. */
function fakeKv() {
  const store = new Map();
  return {
    store,
    async get(k, type) {
      if (!store.has(k)) return null;
      const { value } = store.get(k);
      return type === 'json' ? JSON.parse(value) : value;
    },
    async put(k, value, opts = {}) {
      store.set(k, { value, metadata: opts.metadata });
    },
    async delete(k) {
      store.delete(k);
    },
    async list({ prefix }) {
      const keys = [...store.entries()].filter(([k]) => k.startsWith(prefix)).map(([name, v]) => ({ name, metadata: v.metadata }));
      return { keys, list_complete: true };
    },
  };
}

const ORIGIN = 'https://tangogarden.de';
const call = (env, method, path, body) =>
  handleEvents(
    new Request(ORIGIN + path, {
      method,
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
    new URL(ORIGIN + path)
  );

const event = {
  slug: 'heilandt-tango',
  title: 'Heilandt × Tango Garden',
  date: '2027-01-17',
  start: '16:00',
  end: '17:30',
  place: 'Heilandt, Ehrenstraße 1',
  checklist: 'Arrive early.',
};
// A real JPEG starts with FF D8 FF, which is "/9j/" in base64.
const jpeg = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0, 16));

const SEND = '/gardeners-area/api/events/heilandt-tango/send';

describe('events API', () => {
  let env;
  let mailer;
  beforeEach(() => {
    env = { CARDS: fakeKv(), CARD_MAIL_URL: 'https://script.example/exec', CARD_MAIL_SECRET: 's3cret' };
    mailer = vi.fn(async () => new Response(JSON.stringify({ ok: true })));
    vi.stubGlobal('fetch', mailer);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('saves an event with its banner and serves both publicly', async () => {
    const res = await call(env, 'PUT', '/gardeners-area/api/events/heilandt-tango', { ...event, bannerJpeg: jpeg });
    expect(res.status).toBe(200);
    expect((await res.json()).event.banner).toBeTruthy();

    const ics = await call(env, 'GET', '/event/heilandt-tango.ics');
    expect(ics.headers.get('content-type')).toContain('text/calendar');
    expect(await ics.text()).toContain('DTSTART;TZID=Europe/Berlin:20270117T160000');

    const img = await call(env, 'GET', '/event/heilandt-tango/banner.jpg');
    expect(img.headers.get('content-type')).toBe('image/jpeg');
    expect((await call(env, 'GET', '/event/nope.ics')).status).toBe(404);
  });

  it('refuses a banner that is not a JPEG and writes from another origin', async () => {
    const png = await call(env, 'PUT', '/gardeners-area/api/events/heilandt-tango', { ...event, bannerJpeg: 'iVBORw0KGgo=' });
    expect(png.status).toBe(400);
    const req = new Request(`${ORIGIN}/gardeners-area/api/events/heilandt-tango`, {
      method: 'PUT',
      headers: { origin: 'https://evil.example' },
      body: JSON.stringify(event),
    });
    expect((await handleEvents(req, env, new URL(req.url))).status).toBe(403);
  });

  it('sends each participant their own email and never stores the addresses', async () => {
    const { event: ev } = await (await call(env, 'PUT', '/gardeners-area/api/events/heilandt-tango', event)).json();
    const answer = { sent: ['ana@example.com'], skipped: ['b@uni.de'], failed: [] };
    mailer.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, ...answer })));
    const res = await call(env, 'POST', SEND, { recipients: ['Ana@Example.com', 'ana@example.com', 'b@uni.de'], updated: ev.updated });
    expect(await res.json()).toEqual(answer);
    const { secret, send } = JSON.parse(mailer.mock.calls[0][1].body);
    expect(secret).toBe('s3cret');
    expect(send).toMatchObject({ slug: 'heilandt-tango', to: ['ana@example.com', 'b@uni.de'], again: false });
    expect(send.subject).toBe("You're in: Heilandt × Tango Garden, Sun 17 Jan");
    expect(send.html).toContain('https://tangogarden.de/event/heilandt-tango.ics');
    expect(JSON.stringify([...env.CARDS.store.values()])).not.toContain('ana@example.com');
  });

  it('sends nothing for an older copy, a past event, a bad address or too many at once', async () => {
    const { event: ev } = await (await call(env, 'PUT', '/gardeners-area/api/events/heilandt-tango', event)).json();
    const many = Array.from({ length: 21 }, (_, i) => `p${i}@example.com`);
    const ok = { recipients: ['a@b.de'], updated: ev.updated };
    expect((await call(env, 'POST', SEND, { ...ok, updated: 'older' })).status).toBe(409);
    expect((await call(env, 'POST', SEND, { ...ok, recipients: ['not-an-email'] })).status).toBe(400);
    expect((await call(env, 'POST', SEND, { ...ok, recipients: many })).status).toBe(400);
    vi.setSystemTime(new Date('2027-01-18T10:00:00Z'));
    const past = await call(env, 'POST', SEND, ok);
    vi.useRealTimers();
    expect((await past.json()).error).toContain('over');
    expect(mailer).not.toHaveBeenCalled();
  });

  it('sends the test email only to the signed-in team member', async () => {
    await call(env, 'PUT', '/gardeners-area/api/events/heilandt-tango', event);
    const res = await call(env, 'POST', '/gardeners-area/api/events/heilandt-tango/test', { recipients: ['x@y.de'] });
    expect(await res.json()).toEqual({ ok: true, to: 'team@tangogarden.de' });
    const { test } = JSON.parse(mailer.mock.calls[0][1].body);
    expect(test.to).toBe('team@tangogarden.de');
    expect(test.subject.startsWith('[TEST] ')).toBe(true);
  });

  it('passes on how many got each event’s email, from the mailer', async () => {
    mailer.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, counts: { 'heilandt-tango': 4 } })));
    const res = await call(env, 'GET', '/gardeners-area/api/events/sent-counts');
    expect(await res.json()).toEqual({ counts: { 'heilandt-tango': 4 } });
    expect(JSON.parse(mailer.mock.calls[0][1].body)).toEqual({ secret: 's3cret', sentCounts: true });
  });

  it('tells who already got the email, ignoring upper and lower case, and stores nothing', async () => {
    await call(env, 'PUT', '/gardeners-area/api/events/heilandt-tango', event);
    const before = JSON.stringify([...env.CARDS.store]);
    mailer.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, addresses: ['bookings@tangogarden.de', 'ana@example.com', 'other@example.com'] }))
    );
    const res = await call(env, 'POST', '/gardeners-area/api/events/heilandt-tango/check', {
      recipients: ['Ana@Example.com', 'new@uni.de'],
    });
    expect(await res.json()).toEqual({ fresh: ['new@uni.de'], contacted: ['ana@example.com'] });
    expect(JSON.parse(mailer.mock.calls[0][1].body)).toEqual({ secret: 's3cret', contacted: { slug: 'heilandt-tango' } });
    expect(JSON.stringify([...env.CARDS.store])).toBe(before);
  });

  it('reports a failed check instead of calling everyone new', async () => {
    mailer.mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: 'no messages' })));
    const res = await call(env, 'POST', '/gardeners-area/api/events/heilandt-tango/check', { recipients: ['a@b.de'] });
    expect(res.status).toBe(502);
  });

  it('explains an old mailer', async () => {
    mailer.mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: 'no messages' })));
    await call(env, 'PUT', '/gardeners-area/api/events/heilandt-tango', event);
    const res = await call(env, 'POST', '/gardeners-area/api/events/heilandt-tango/test', {});
    expect(res.status).toBe(502);
    expect((await res.json()).error).toContain('new version of CardMailer.gs');
  });
});
