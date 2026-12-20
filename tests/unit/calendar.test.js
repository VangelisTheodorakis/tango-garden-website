import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FEEDS, applyChanges, feedEntries, fromGoogle, isReplaced, managedDiffers, managedId, mergeManaged, moveEntry, planSeries, popupEntry, repeatDates, toGoogle, validateEntry,
} from '../../src/lib/calendar.js';

const input = { title: ' Milonga ', type: 'event', date: '2027-05-08', start: '20:00', end: '23:00', place: 'Studio', notes: '' };
/** What Google answers for an event we sent it. */
const stored = (g, id = 'x1') => {
  const time = (t) => (t.date ? { date: t.date } : { dateTime: `${t.dateTime}+02:00`, timeZone: t.timeZone });
  return { id, ...g, start: time(g.start), end: time(g.end) };
};

describe('calendar entries', () => {
  it('tidies the form and explains what is missing', () => {
    expect(validateEntry(input).entry).toMatchObject({ title: 'Milonga', endDate: '2027-05-08', allDay: false });
    expect(validateEntry({ ...input, title: ' ' }).error).toMatch(/title/);
    expect(validateEntry({ ...input, type: 'toString' }).error).toMatch(/type/);
    expect(validateEntry({ ...input, date: '2027-02-31' }).error).toMatch(/date/);
    expect(validateEntry({ ...input, end: '' }).error).toMatch(/time/);
    expect(validateEntry({ ...input, allDay: true, endDate: '2027-05-01' }).error).toMatch(/last day/);
  });

  it('repeats weekly, every two weeks and on the 2nd and 4th weekday', () => {
    expect(repeatDates('2027-01-07', 'weekly', { until: '2027-01-28' }).dates).toEqual(['2027-01-07', '2027-01-14', '2027-01-21', '2027-01-28']);
    expect(repeatDates('2027-03-18', 'biweekly', { until: '2027-04-20' }).dates).toEqual(['2027-03-18', '2027-04-01', '2027-04-15']);
    // The same rule as the real practicas.
    expect(repeatDates('2027-01-13', 'monthly-2-4', { until: '2027-04-30' }).dates).toEqual([
      '2027-01-13', '2027-01-27', '2027-02-10', '2027-02-24', '2027-03-10', '2027-03-24', '2027-04-14', '2027-04-28',
    ]);
    expect(repeatDates('2027-01-06', 'monthly-2-4', { until: '2027-04-30' }).error).toBeTruthy();
    expect(repeatDates('2027-01-07', 'weekly', { until: '2029-01-01' }).error).toMatch(/60/);
    expect(repeatDates('2027-01-07', 'weekly', { until: '' }).error).toBeTruthy();
  });

  it('repeats a number of times', () => {
    expect(repeatDates('2027-01-07', 'weekly', { times: 3 }).dates).toEqual(['2027-01-07', '2027-01-14', '2027-01-21']);
    expect(repeatDates('2027-01-07', 'biweekly', { times: 2 }).dates).toEqual(['2027-01-07', '2027-01-21']);
    expect(repeatDates('2027-03-24', 'monthly-2-4', { times: 3 }).dates).toEqual(['2027-03-24', '2027-04-14', '2027-04-28']);
    expect(repeatDates('2027-01-07', 'weekly', { times: 60 }).dates).toHaveLength(60);
    for (const times of [0, 1, 2.5, 61, NaN, null, '3']) expect(repeatDates('2027-01-07', 'weekly', { times }).error, String(times)).toBeTruthy();
  });

  it('moves, shortens and lengthens a series', () => {
    const dates = ['2027-01-07', '2027-01-14', '2027-01-28']; // the 21st was deleted
    expect(planSeries(dates, { date: '2027-01-08' })).toEqual({ kept: ['2027-01-08', '2027-01-15', '2027-01-29'], added: [] });
    expect(planSeries(dates, { date: '2027-01-07', times: 2 })).toEqual({ kept: ['2027-01-07', '2027-01-14'], added: [] });
    expect(planSeries(dates, { date: '2027-01-07', times: 5 }).added).toEqual(['2027-02-04', '2027-02-11']);
    expect(planSeries(['2027-01-07'], { date: '2027-01-07', repeat: 'biweekly', times: 3 }).added).toEqual(['2027-01-21', '2027-02-04']);
    expect(planSeries(['2027-03-24'], { date: '2027-03-24', repeat: 'monthly-2-4', times: 3 }).added).toEqual(['2027-04-14', '2027-04-28']);
    for (const times of [0, 61, 1.5, NaN]) expect(planSeries(dates, { date: '2027-01-07', times }).error).toBeTruthy();
  });

  it('survives the way to Google and back', () => {
    for (const over of [{}, { planned: true }, { end: '01:00' }, { allDay: true, endDate: '2027-05-10' }]) {
      const { entry } = validateEntry({ ...input, ...over });
      expect(fromGoogle(stored(toGoogle(entry)))).toEqual({ ...entry, id: 'x1' });
    }
    expect(toGoogle(validateEntry({ ...input, end: '01:00' }).entry).end.dateTime).toBe('2027-05-09T01:00:00');
    expect(toGoogle(validateEntry({ ...input, allDay: true }).entry).end.date).toBe('2027-05-09');
  });

  it('shows events added in Google, with their notes as plain text', () => {
    const e = fromGoogle({ id: 'g', start: { date: '2027-06-01' }, end: { date: '2027-06-02' }, description: 'A<br><b>B</b> &amp; C' });
    expect(e).toMatchObject({ title: '(no title)', type: 'other', endDate: '2027-06-01', notes: 'A\nB & C' });
  });

  it('moves an entry of several days as a whole', () => {
    const { entry } = validateEntry({ ...input, allDay: true, endDate: '2027-05-10' });
    expect(moveEntry(entry, '2027-05-30')).toMatchObject({ date: '2027-05-30', endDate: '2027-06-01' });
  });
});

describe('planned entries and series edits', () => {
  const make = (over) => validateEntry({ ...input, ...over }).entry;

  it('marks planned entries in the title in Google, and reads it back', () => {
    expect(toGoogle(make({ planned: true })).summary).toBe('Milonga (planned)');
    expect(validateEntry({ ...input, title: 'Milonga (planned)' }).entry).toMatchObject({ title: 'Milonga', planned: false });
    expect(validateEntry({ ...input, title: '(planned)' }).error).toMatch(/title/);
  });

  it('applies only what was changed, so a date keeps its own note and time', () => {
    const before = make({});
    const own = make({ date: '2027-05-15', start: '21:00', end: '23:30', notes: 'Guest teacher' });
    expect(applyChanges(own, before, { ...before, title: 'New', planned: true })).toEqual({ ...own, title: 'New', planned: true });
    expect(applyChanges(own, before, { ...before, start: '19:00' })).toMatchObject({ start: '19:00', end: '23:00', notes: 'Guest teacher' });
    const days = { ...before, allDay: true, start: '', end: '', endDate: '2027-05-09' };
    expect(applyChanges(own, before, days)).toMatchObject({ date: '2027-05-15', endDate: '2027-05-16', allDay: true });
  });

  it('gives way to the website date of the same type and day, unless it has notes', () => {
    const site = [{ type: 'practica', date: '2027-05-12', start: '19:30', source: 'website' }];
    const plan = (over) => make({ type: 'practica', date: '2027-05-12', planned: true, ...over });
    expect(isReplaced(plan(), site)).toBe(true);
    for (const over of [{ planned: false }, { notes: 'x' }, { type: 'event' }, { date: '2027-05-13' }]) {
      expect(isReplaced(plan(over), site), JSON.stringify(over)).toBe(false);
    }
    const popup = [{ type: 'event', date: '2027-05-12', start: '20:00', source: 'popup' }];
    expect(isReplaced(plan({ type: 'event' }), popup)).toBe(true);
    expect(isReplaced(plan({ type: 'event', start: '18:00' }), popup)).toBe(false);
  });
});

describe('managed entries', () => {
  const feeds = Object.fromEntries(
    Object.keys(FEEDS).map((f) => [f, JSON.parse(readFileSync(`public/assets/data/${f}.json`, 'utf8'))])
  );

  it('takes every date of every feed, each with its own Google id', () => {
    const entries = feedEntries(feeds);
    for (const [name, feed] of Object.entries(feeds)) {
      for (const ev of feed.events) expect(entries.some((e) => e.feed === name && e.date === ev.date), `${name} ${ev.date}`).toBe(true);
    }
    const ids = entries.map(managedId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-v0-9]{5,1024}$/);
  });

  it('skips a feed that could not be read', () => {
    expect(feedEntries({ practicas: feeds.practicas }).every((e) => e.type === 'practica')).toBe(true);
  });

  it('shows a pop-up that is also a free class only once', () => {
    const popup = popupEntry({ slug: 'esn', title: 'ESN', date: '2026-12-13', start: '17:30', end: '19:00', place: 'UniSport' });
    const same = mergeManaged(feedEntries(feeds), [popup]).filter((e) => e.date === '2026-12-13');
    expect(same.map((e) => e.title)).toEqual(['ESN']);
  });

  it('notices a change made in Google', () => {
    const entry = feedEntries(feeds)[0];
    const g = stored(toGoogle(entry));
    expect(managedDiffers(entry, g)).toBe(false);
    expect(managedDiffers(entry, { ...g, summary: 'Changed' })).toBe(true);
    expect(managedDiffers(entry, { ...g, start: { dateTime: '2027-01-07T18:00:00+01:00' } })).toBe(true);
  });
});
