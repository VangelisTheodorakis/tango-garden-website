import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../workers/gardeners-api/access.js', () => ({
  verifyAccess: async (req) => (req.headers.get('x-signed-out') ? null : 'team@tangogarden.de'),
}));
vi.mock('../../workers/gardeners-api/ga.js', () => ({ accessToken: async () => 'token' }));
const { handleCalendar, syncManaged } = await import('../../workers/gardeners-api/calendar-api.js');

const ORIGIN = 'https://tangogarden.de';
const PATH = '/gardeners-area/api/calendar';

/** A small stand-in for Google Calendar and for the site's date feeds. */
function fakeWorld() {
  const events = new Map();
  const feeds = { 'regular-classes': [], 'growth-sessions': [], practicas: [], 'enter-the-garden': [] };
  const world = { events, feeds, refuseOnce: 0, requests: 0 };
  const offset = (dt) => (dt.slice(0, 10) >= '2027-03-28' && dt.slice(0, 10) < '2027-10-31' ? '+02:00' : '+01:00');
  const time = (t) => (t.date ? { date: t.date } : { dateTime: t.dateTime.slice(0, 19) + offset(t.dateTime) });
  const save = (id, body) => {
    const g = { status: 'confirmed', ...events.get(id), ...body, id };
    if (body.start) Object.assign(g, { start: time(body.start), end: time(body.end) });
    events.set(id, g);
  };
  const one = (method, path, body) => {
    const id = new URL(path, 'https://x').pathname.split('/events')[1].slice(1);
    if (world.refuseOnce > 0) return world.refuseOnce--, [403, {}];
    if (method === 'POST') {
      if (events.has(body.id)) return [409, {}];
      return save(body.id, body), [200, events.get(body.id)];
    }
    if (!events.has(id)) return [404, {}];
    if (method === 'GET') return [200, events.get(id)];
    if (method === 'PATCH') return save(id, body), [200, events.get(id)];
    if (events.get(id).status === 'cancelled') return [410, {}];
    events.get(id).status = 'cancelled'; // like Google: the id stays taken
    return [204, null];
  };
  const answer = ([status, body]) => new Response(body ? JSON.stringify(body) : null, { status });

  world.fetch = vi.fn(async (input, init = {}) => {
    world.requests++;
    const url = new URL(input);
    const feed = url.pathname.match(/^\/assets\/data\/(.+)\.json$/);
    if (feed) return feeds[feed[1]] ? answer([200, { events: feeds[feed[1]] }]) : answer([500, {}]);
    if (url.pathname === '/batch/calendar/v3') {
      const boundary = init.headers['content-type'].split('boundary=')[1];
      const parts = init.body.split(`--${boundary}`).slice(1, -1).map((p) => {
        const [, method, path] = p.match(/\r\n\r\n(\w+) (\S+)\r\n/);
        const body = p.match(/\r\n\r\n(\{[\s\S]*\})\r\n$/)?.[1];
        const [status, out] = one(method, path, body && JSON.parse(body));
        return `--b\r\nContent-Type: application/http\r\nContent-ID: <response-${p.match(/<(item-\d+)>/)[1]}>\r\n\r\nHTTP/1.1 ${status} X\r\n\r\n${JSON.stringify(out)}\r\n`;
      });
      return new Response(parts.reverse().join('') + '--b--'); // the order is not promised
    }
    if ((init.method ?? 'GET') === 'GET' && url.pathname.endsWith('/events')) {
      const q = url.searchParams;
      const [k, v] = (q.get('privateExtendedProperty') ?? '').split('=');
      const items = [...events.values()].filter(
        (g) => g.status !== 'cancelled' && (!k || g.extendedProperties?.private?.[k] === v)
      );
      return answer([200, { items }]);
    }
    return answer(one(init.method ?? 'GET', url.pathname, init.body && JSON.parse(init.body)));
  });
  return world;
}

const live = (world) => [...world.events.values()].filter((g) => g.status !== 'cancelled');
const dates = (world) => live(world).map((g) => (g.start.date ?? g.start.dateTime).slice(0, 10)).sort();
const entry = { title: 'Milonga', type: 'event', date: '2027-03-11', start: '20:00', end: '23:00', place: '', notes: '' };

describe('calendar API', () => {
  let world, env;
  const call = async (method, path = '', body, headers = {}) => {
    const url = new URL(ORIGIN + PATH + path);
    const res = await handleCalendar(
      new Request(url, { method, headers: { origin: ORIGIN, ...headers }, body: body && JSON.stringify(body) }),
      env,
      url
    );
    return { status: res.status, body: await res.json() };
  };
  beforeEach(() => {
    world = fakeWorld();
    env = { GOOGLE_CALENDAR_ID: 'cal@group.calendar.google.com', CARDS: { list: async () => ({ keys: [], list_complete: true }) } };
    vi.stubGlobal('fetch', world.fetch);
    vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {} } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps out strangers, other sites and unknown methods', async () => {
    expect((await call('GET', '?from=2027-01-01&to=2027-12-31', undefined, { 'x-signed-out': '1' })).status).toBe(401);
    expect((await call('POST', '', { entry }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await call('DELETE')).status).toBe(405);
    env.GOOGLE_CALENDAR_ID = '';
    expect((await call('GET', '?from=2027-01-01&to=2027-12-31')).status).toBe(503);
  });

  it('adds a series and lists it', async () => {
    expect((await call('POST', '', { entry, repeat: 'weekly', until: '2027-04-08' })).body).toEqual({ ok: true, count: 5 });
    const { body } = await call('GET', '?from=2027-04-01&to=2027-04-30');
    expect(body.entries.map((e) => [e.date, e.start])).toEqual([['2027-04-01', '20:00'], ['2027-04-08', '20:00']]);
  });

  it('changes and moves this and later dates, keeping a deleted date deleted', async () => {
    await call('POST', '', { entry, repeat: 'weekly', until: '2027-04-08' });
    const at = (d) => live(world).find((g) => g.start.dateTime.startsWith(d)).id;
    await call('DELETE', `/${at('2027-03-25')}`);
    const res = await call('PATCH', `/${at('2027-03-18')}`, { entry: { ...entry, title: 'New', date: '2027-03-19', start: '21:00' }, later: true });
    expect(res.body.count).toBe(3);
    expect(dates(world)).toEqual(['2027-03-11', '2027-03-19', '2027-04-02', '2027-04-09']);
    expect(live(world).filter((g) => g.summary === 'New')).toHaveLength(3);
    expect((await call('DELETE', `/${at('2027-04-02')}?later=1`)).body.count).toBe(2);
    expect(dates(world)).toEqual(['2027-03-11', '2027-03-19']);
  });

  it('adds a series of a number of times', async () => {
    expect((await call('POST', '', { entry, repeat: 'weekly', times: 3 })).body).toEqual({ ok: true, count: 3 });
    expect(dates(world)).toEqual(['2027-03-11', '2027-03-18', '2027-03-25']);
    expect((await call('POST', '', { entry, repeat: 'weekly', times: 500 })).status).toBe(400);
  });

  it('makes a series longer and shorter from one of its dates', async () => {
    await call('POST', '', { entry, repeat: 'weekly', times: 3 });
    const at = (d) => live(world).find((g) => g.start.dateTime.startsWith(d)).id;
    expect((await call('GET', `/${at('2027-03-18')}`)).body.dates).toEqual(['2027-03-11', '2027-03-18', '2027-03-25']);
    const change = (d, times) => call('PATCH', `/${at(d)}`, { entry: { ...entry, date: d }, later: true, times });
    expect((await change('2027-03-18', 4)).status).toBe(200);
    expect(dates(world)).toEqual(['2027-03-11', '2027-03-18', '2027-03-25', '2027-04-01', '2027-04-08']);
    // The added dates belong to the series too.
    expect((await call('GET', `/${at('2027-04-08')}`)).body.dates).toHaveLength(5);
    await change('2027-03-18', 1);
    expect(dates(world)).toEqual(['2027-03-11', '2027-03-18']);
    expect((await change('2027-03-18', 0)).status).toBe(400);
  });

  it('tries again when Google says it was too fast, without adding dates twice', async () => {
    world.refuseOnce = 2;
    expect((await call('POST', '', { entry, repeat: 'weekly', until: '2027-04-08' })).status).toBe(200);
    expect(dates(world)).toHaveLength(5);
  });

  it('saving the same form again replaces instead of adding twice', async () => {
    const request = '0f8fad5b-d9cb-469f-a165-70867728950e';
    await call('POST', '', { entry, repeat: 'weekly', times: 3, request });
    const res = await call('POST', '', { entry: { ...entry, title: 'Again' }, repeat: 'weekly', times: 3, request });
    expect(res.status).toBe(200);
    expect(dates(world)).toEqual(['2027-03-11', '2027-03-18', '2027-03-25']);
    expect(live(world).every((g) => g.summary === 'Again')).toBe(true);
  });

  it('keeps the own note and time of a later date when the series changes', async () => {
    await call('POST', '', { entry, repeat: 'weekly', times: 3 });
    const at = (d) => live(world).find((g) => g.start.dateTime.startsWith(d));
    await call('PATCH', `/${at('2027-03-18').id}`, { entry: { ...entry, date: '2027-03-18', start: '21:00', notes: 'Guest teacher' } });
    await call('PATCH', `/${at('2027-03-11').id}`, { entry: { ...entry, place: 'Park' }, later: true, times: 4 });
    expect(at('2027-03-18')).toMatchObject({ description: 'Guest teacher', location: 'Park' });
    expect(at('2027-03-18').start.dateTime).toContain('T21:00');
    expect(at('2027-04-01')).toMatchObject({ location: 'Park' });
  });

  it('removes a planned date once the website has it', async () => {
    const plan = { ...entry, title: 'Practica', type: 'practica', planned: true };
    await call('POST', '', { entry: plan, repeat: 'weekly', times: 2 });
    await call('POST', '', { entry: { ...plan, date: '2027-03-25', notes: 'Ask the DJ' } });
    world.feeds.practicas = ['2027-03-11', '2027-03-25'].map((date) => ({ date, time: '19:30 – 21:30' }));
    await syncManaged(env, 'token', '2026-12-20');
    const left = live(world).filter((g) => g.summary === 'Practica (planned)').map((g) => g.start.dateTime.slice(0, 10)).sort();
    expect(left).toEqual(['2027-03-18', '2027-03-25']); // not on the website yet; and one with a note
  });

  it('copies the website dates once, follows changes and protects them', async () => {
    world.feeds.practicas = [{ date: '2027-01-13', time: '19:30 – 21:30' }, { date: '2027-01-27', time: '19:30 – 21:30' }];
    const sync = () => syncManaged(env, 'token', '2026-12-20');
    const practicas = () => live(world).filter((g) => g.summary === 'Practica').map((g) => g.start.dateTime.slice(0, 10)).sort();
    await sync();
    const before = world.requests;
    await sync();
    expect(world.requests - before).toBe(6); // four feeds and two lists: nothing to change
    expect(practicas()).toEqual(['2027-01-13', '2027-01-27']);

    const g = live(world).find((x) => x.summary === 'Practica');
    expect((await call('PATCH', `/${g.id}`, { entry })).status).toBe(409);
    expect((await call('DELETE', `/${g.id}`)).status).toBe(409);

    await call('POST', '', { entry });
    world.feeds.practicas = [{ date: '2027-01-27', time: '19:30 – 21:30' }];
    await sync();
    expect(practicas()).toEqual(['2027-01-27']);
    expect(live(world).some((x) => x.summary === 'Milonga')).toBe(true);
    // Back on the website: the same id was deleted before.
    world.feeds.practicas.push({ date: '2027-01-13', time: '19:30 – 21:30' });
    await sync();
    expect(practicas()).toEqual(['2027-01-13', '2027-01-27']);
  });

  it('removes nothing when a feed fails, and nothing from the past', async () => {
    world.feeds.practicas = [{ date: '2027-01-13', time: '19:30 – 21:30' }];
    await syncManaged(env, 'token', '2026-12-20');
    const count = live(world).length;
    world.feeds.practicas = null;
    await syncManaged(env, 'token', '2026-12-20');
    expect(live(world)).toHaveLength(count);
    world.feeds.practicas = [];
    await syncManaged(env, 'token', '2027-02-01');
    expect(live(world)).toHaveLength(count);
  });
});
