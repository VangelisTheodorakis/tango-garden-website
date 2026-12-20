/**
 * The Gardeners' Area calendar, shared by the page
 * (src/components/GardenersCalendar.astro) and the tango-garden-gardeners
 * Worker (workers/gardeners-api/calendar-api.js). Pure functions: no DOM, no fetch.
 *
 * Two kinds of entries, all stored in the "Tango Garden" Google calendar:
 *  - the team's own, added on the dashboard or in Google, editable in both;
 *  - managed ones, copied from the website's date feeds and the participant
 *    emails (`source` is set). They are changed at their source, not here.
 *
 * A repeating entry is stored as one Google event per date with a shared
 * `series` id, not as a Google recurrence: a skipped or moved date then stays
 * as it is when the rest of the series changes.
 *
 * A planned entry (not confirmed yet) has "(planned)" at the end of its title in
 * Google, so it shows there too; taking it away there confirms the entry.
 *
 * @typedef {'beginners' | 'improvers' | 'practica' | 'free-class' | 'event' | 'other'} EntryType
 * @typedef {{
 *   id?: string, title: string, type: EntryType,
 *   date: string, endDate: string, allDay: boolean, start: string, end: string,
 *   place: string, notes: string, planned: boolean,
 *   series?: string, repeat?: string, source?: string, recurring?: boolean, link?: string,
 * }} Entry
 */

import { courses, regularClasses } from '../data/courses.js';
import { parseTimeRange } from './ics.js';
import { addDays, weekday } from './special-days.js';

export const TYPES = /** @type {const} */ ({
  beginners: 'Beginners',
  improvers: 'Improvers',
  practica: 'Practica',
  'free-class': 'Free class',
  event: 'Event',
  other: 'Other',
});
export const REPEATS = /** @type {const} */ ({
  none: 'Does not repeat',
  weekly: 'Every week',
  biweekly: 'Every 2 weeks',
  'monthly-2-4': '2nd and 4th of the month',
});
export const SOURCES = /** @type {const} */ ({
  website: 'the website dates',
  popup: 'Event confirmations',
});
export const DEFAULT_PLACE = regularClasses.location;
export const MAX_DATES = 60;
const TZ = 'Europe/Berlin';
const PLANNED = / *\(planned\)\s*$/i;

/** The site's date feeds (public/assets/data/<feed>.json) and how their dates look here. */
export const FEEDS = {
  'regular-classes': { title: 'Beginners course', type: 'beginners', place: courses['regular-classes'].location },
  'growth-sessions': { title: 'Improvers course', type: 'improvers', place: courses['growth-sessions'].location },
  practicas: { title: 'Practica', type: 'practica', place: DEFAULT_PLACE },
  // Some free classes are elsewhere (ESN, Heilandt) and the feed doesn't say where.
  'enter-the-garden': { title: 'Enter the Garden (free class)', type: 'free-class', place: '' },
};

/** Dates that already left the feeds, so the year stays complete. */
const PAST_DATES = {
  'regular-classes': [
    '2026-09-10', '2026-09-17', '2026-09-24', '2026-10-01', '2026-10-08', '2026-10-15',
    '2026-10-22', '2026-10-29', '2026-11-05', '2026-11-12', '2026-11-19', '2026-11-26',
  ].map((date) => ({ date, time: '19:30 – 21:00' })),
  'enter-the-garden': ['2026-08-01', '2026-08-08', '2026-09-05', '2026-09-19'].map((date) => ({
    date,
    time: '19:00 – 20:00',
  })),
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const isDate = (s) => {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const text = (v, max) => String(v ?? '').trim().slice(0, max);

/**
 * Tidies what the form sent. @returns {{ entry: Entry } | { error: string }}
 */
export function validateEntry(input) {
  // The word belongs to the tick box, not to the title.
  const title = text(input?.title, 200).replace(PLANNED, '');
  if (!title) return { error: 'Please add a title.' };
  if (!Object.hasOwn(TYPES, input.type ?? '')) return { error: 'Please choose a type.' };
  if (!isDate(input.date)) return { error: 'Please choose a date.' };
  const allDay = input.allDay === true;
  const endDate = allDay && input.endDate ? input.endDate : input.date;
  if (!isDate(endDate) || endDate < input.date) return { error: 'The last day is before the first day.' };
  const start = allDay ? '' : String(input.start ?? '');
  const end = allDay ? '' : String(input.end ?? '');
  if (!allDay && (!TIME_RE.test(start) || !TIME_RE.test(end))) return { error: 'Please add a start and an end time.' };
  if (!allDay && start === end) return { error: 'Start and end are the same time.' };
  return {
    entry: {
      title,
      type: input.type,
      date: input.date,
      endDate,
      allDay,
      start,
      end,
      place: text(input.place, 300),
      notes: text(input.notes, 4000).replace(/\r\n/g, '\n'),
      planned: input.planned === true,
    },
  };
}

/** 2 for the second Wednesday of a month, and so on. */
const nthWeekday = (date) => Math.ceil(Number(date.slice(8)) / 7);

/**
 * All dates of a repeating entry, the first one included.
 * @param {string} date  first date
 * @param {string} repeat  a key of REPEATS
 * @param {{ until?: string, times?: number }} ends  last possible date, or how many dates in all (wins if both are set)
 * @returns {{ dates: string[] } | { error: string }}
 */
export function repeatDates(date, repeat, { until = '', times } = {}) {
  if (!repeat || repeat === 'none') return { dates: [date] };
  if (!Object.hasOwn(REPEATS, repeat)) return { error: 'Unknown repeat.' };
  if (times !== undefined) {
    if (!Number.isInteger(times) || times < 2 || times > MAX_DATES) return { error: `Please choose how many times, from 2 to ${MAX_DATES}.` };
  } else if (!isDate(until) || until < date) return { error: 'Please choose until when it repeats.' };
  if (repeat === 'monthly-2-4' && ![2, 4].includes(nthWeekday(date))) {
    return { error: 'The first date is not a 2nd or 4th weekday of its month.' };
  }
  const dates = [];
  for (let d = date; times ? dates.length < times : d <= until; d = addDays(d, repeat === 'biweekly' ? 14 : 7)) {
    if (repeat !== 'monthly-2-4' || [2, 4].includes(nthWeekday(d))) dates.push(d);
    if (dates.length > MAX_DATES) return { error: `That is more than ${MAX_DATES} dates. Please choose an earlier end.` };
  }
  return { dates };
}

/**
 * What becomes of a date and the later ones of its series when they are moved
 * or their number changes.
 * @param {string[]} dates  the date being changed and all later ones, sorted
 * @param {{ date: string, repeat?: string, times?: number }} to  the first one's new date; how many there should be
 * @returns {{ kept: string[], added: string[] } | { error: string }}  kept[i] is the new date of dates[i]; the others go
 */
export function planSeries(dates, { date, repeat = 'weekly', times = dates.length }) {
  if (!Number.isInteger(times) || times < 1 || times > MAX_DATES) return { error: `Please choose how many dates, from 1 to ${MAX_DATES}.` };
  if (!isDate(date)) return { error: 'Please choose a date.' };
  const moved = (Date.parse(date) - Date.parse(dates[0])) / 86400000;
  const kept = dates.slice(0, times).map((d) => addDays(d, moved));
  const last = kept.reduce((a, b) => (a > b ? a : b));
  const added = [];
  for (let d = date; kept.length + added.length < times; d = addDays(d, repeat === 'biweekly' ? 14 : 7)) {
    if (d > last && (repeat !== 'monthly-2-4' || [2, 4].includes(nthWeekday(d)))) added.push(d);
  }
  return { kept, added };
}

/** One entry, moved to another date (several-day entries keep their length). */
export function moveEntry(entry, date) {
  const days = (Date.parse(entry.endDate) - Date.parse(entry.date)) / 86400000;
  return { ...entry, date, endDate: addDays(date, days) };
}

/**
 * An entry with only the changes someone made to another one of its series,
 * so a later date keeps its own note or time.
 * @param {Entry} entry  the one to change
 * @param {Entry} before  the edited one, as it was
 * @param {Entry} after  the edited one, as it should be
 * @returns {Entry}
 */
export function applyChanges(entry, before, after) {
  const out = { ...entry };
  for (const k of ['title', 'type', 'place', 'notes', 'planned']) if (before[k] !== after[k]) out[k] = after[k];
  const days = (e) => Date.parse(e.endDate) - Date.parse(e.date);
  if (['allDay', 'start', 'end'].some((k) => before[k] !== after[k]) || days(before) !== days(after)) {
    const { allDay, start, end } = after;
    Object.assign(out, { allDay, start, end, endDate: moveEntry(after, entry.date).endDate });
  }
  return out;
}

/**
 * The managed entries of the date feeds, past dates included.
 * @param {Record<string, { events?: { date: string, time?: string }[] }>} feeds  by feed name; a missing feed is skipped
 * @returns {Entry[]}
 */
export function feedEntries(feeds) {
  const out = [];
  for (const [name, look] of Object.entries(FEEDS)) {
    if (!feeds[name]) continue;
    const seen = new Set();
    for (const ev of [...(feeds[name].events ?? []), ...(PAST_DATES[name] ?? [])]) {
      const time = parseTimeRange(ev.time ?? '');
      if (!isDate(ev.date) || !time || seen.has(`${ev.date}${time.start}`)) continue;
      seen.add(`${ev.date}${time.start}`);
      out.push({ ...look, date: ev.date, endDate: ev.date, allDay: false, ...time, notes: '', planned: false, source: 'website', feed: name });
    }
  }
  return out;
}

/** The managed entry of one event saved under Event confirmations. @returns {Entry} */
export const popupEntry = (ev) => ({
  title: ev.title,
  type: 'event',
  date: ev.date,
  endDate: ev.date,
  allDay: false,
  start: ev.start,
  end: ev.end,
  place: ev.address || ev.place || '',
  notes: '',
  planned: false,
  source: 'popup',
  feed: ev.slug,
});

/** Pop-up events that are also a free-class date on the website are shown once, with the event's own title. */
export function mergeManaged(fromFeeds, popups) {
  const taken = new Set(popups.map((p) => `${p.date}${p.start}`));
  return [...fromFeeds.filter((e) => e.type !== 'free-class' || !taken.has(`${e.date}${e.start}`)), ...popups];
}

/**
 * True if a planned entry has become real: the website (same type and day) or
 * Event confirmations (same day and start) now has it. One with notes stays, so
 * nothing anyone wrote gets lost.
 */
export const isReplaced = (entry, managed) =>
  entry.planned &&
  !entry.source &&
  !entry.notes &&
  managed.some(
    (m) =>
      m.date === entry.date &&
      (m.source === 'website' ? m.type === entry.type : m.start === entry.start && ['event', 'free-class'].includes(entry.type))
  );

/** The Google event id of a managed entry: the same entry always gets the same id (Google allows 0-9a-v). */
export const managedId = (e) =>
  'tg' +
  [...new TextEncoder().encode(`${e.source}:${e.feed}:${e.date}:${e.start}`)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** An entry as a Google Calendar event (for insert, update and patch). */
export function toGoogle(entry) {
  const nextDay = !entry.allDay && entry.end <= entry.start; // a milonga past midnight
  const tags = { tgType: entry.type };
  if (entry.series) {
    tags.tgSeries = entry.series;
    tags.tgRepeat = entry.repeat;
  }
  if (entry.source) {
    tags.tgManaged = '1';
    tags.tgSource = entry.source;
    tags.tgFeed = entry.feed;
  }
  // The nulls clear the other kind of time when a patch switches between all day and timed.
  const at = (date, time) => (entry.allDay ? { date, dateTime: null, timeZone: null } : { date: null, dateTime: `${date}T${time}:00`, timeZone: TZ });
  return {
    summary: entry.title + (entry.planned ? ' (planned)' : ''),
    location: entry.place,
    description: entry.source
      ? `From ${SOURCES[entry.source]}. Change it there: changes made in Google Calendar are overwritten.`
      : entry.notes,
    start: at(entry.date, entry.start),
    // Google's end date of an all-day event is the day after the last day.
    end: entry.allDay ? at(addDays(entry.endDate, 1)) : at(nextDay ? addDays(entry.date, 1) : entry.date, entry.end),
    extendedProperties: { private: tags },
  };
}

/** Google lets people format descriptions; the dashboard shows them as plain text. */
export const plainNotes = (html) =>
  String(html ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/<br\s*\/?>|<\/(p|li|div)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();

/** A Google event (read with timeZone=Europe/Berlin) as an entry. @returns {Entry} */
export function fromGoogle(g) {
  const tags = g.extendedProperties?.private ?? {};
  const allDay = Boolean(g.start?.date);
  const date = allDay ? g.start.date : g.start.dateTime.slice(0, 10);
  const start = allDay ? '' : g.start.dateTime.slice(11, 16);
  const end = allDay ? '' : g.end.dateTime.slice(11, 16);
  let endDate = allDay ? addDays(g.end.date, -1) : g.end.dateTime.slice(0, 10);
  // Ending the next morning still counts as one evening.
  if (!allDay && endDate === addDays(date, 1) && end <= start) endDate = date;
  const managed = tags.tgManaged === '1';
  return {
    id: g.id,
    title: (g.summary ?? '').replace(PLANNED, '') || '(no title)',
    type: Object.hasOwn(TYPES, tags.tgType ?? '') ? tags.tgType : 'other',
    date,
    endDate,
    allDay,
    start,
    end,
    place: g.location ?? '',
    notes: managed ? '' : plainNotes(g.description),
    planned: !managed && PLANNED.test(g.summary ?? ''),
    ...(tags.tgSeries ? { series: tags.tgSeries, repeat: tags.tgRepeat } : {}),
    ...(managed ? { source: tags.tgSource } : {}),
    ...(g.recurringEventId ? { recurring: true } : {}),
    ...(g.htmlLink ? { link: g.htmlLink } : {}),
  };
}

/** True if the event in Google no longer says what the managed entry says. */
export function managedDiffers(entry, g) {
  const want = toGoogle(entry);
  const have = fromGoogle(g);
  return (
    (g.summary ?? '') !== want.summary ||
    (g.location ?? '') !== want.location ||
    (g.description ?? '') !== want.description ||
    ['type', 'date', 'endDate', 'allDay', 'start', 'end'].some((k) => have[k] !== entry[k])
  );
}

/** "2nd and 4th Wednesday" for the repeat menu. */
export const monthlyLabel = (date) =>
  `2nd and 4th ${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][weekday(date)]} of the month`;
