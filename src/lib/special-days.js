/**
 * Days in Cologne when fewer people may come, for the Gardeners' Area calendar:
 * NRW public holidays, carnival, quiet days, bridge days and NRW school holidays.
 *
 * Everything except the school holidays is calculated (most of it from Easter),
 * so it works for any year. School holidays are set by the ministry; add new
 * years to SCHOOL_HOLIDAYS when it publishes them.
 *
 * @typedef {'holiday' | 'carnival' | 'quiet' | 'school'} SpecialKind
 * @typedef {{ start: string, end: string, name: string, kind: SpecialKind }} SpecialDay
 */

const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const utc = (y, m, d) => Date.UTC(y, m - 1, d);

/** "2027-01-07" moved by n days. */
export const addDays = (date, n) => iso(Date.parse(`${date}T00:00:00Z`) + n * DAY);
/** 0 = Monday … 6 = Sunday. */
export const weekday = (date) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;

/** Easter Sunday (Gregorian calendar, Meeus/Jones/Butcher). */
export function easter(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return iso(utc(year, Math.floor(n / 31), (n % 31) + 1));
}

/** Source: schulministerium.nrw, Ferienordnung bis 2029/30 (read Dec 2026). */
const SCHOOL_HOLIDAYS = [
  ['2026-07-20', '2026-09-01', 'Summer'],
  ['2026-10-17', '2026-10-31', 'Autumn'],
  ['2026-12-23', '2027-01-06', 'Christmas'],
  ['2027-03-22', '2027-04-03', 'Easter'],
  ['2027-05-18', '2027-05-18', 'Pentecost'],
  ['2027-07-19', '2027-08-31', 'Summer'],
  ['2027-10-23', '2027-11-06', 'Autumn'],
  ['2027-12-24', '2028-01-08', 'Christmas'],
  ['2028-04-10', '2028-04-22', 'Easter'],
  ['2028-07-10', '2028-08-22', 'Summer'],
  ['2028-10-23', '2028-11-04', 'Autumn'],
  ['2028-12-21', '2029-01-05', 'Christmas'],
  ['2029-03-26', '2029-04-07', 'Easter'],
  ['2029-05-22', '2029-05-22', 'Pentecost'],
  ['2029-07-02', '2029-08-14', 'Summer'],
  ['2029-10-15', '2029-10-27', 'Autumn'],
  ['2029-12-20', '2030-01-04', 'Christmas'],
  ['2030-04-15', '2030-04-27', 'Easter'],
  ['2030-06-24', '2030-08-06', 'Summer'],
];

/** The special days that start in one year, sorted by date. @returns {SpecialDay[]} */
function daysOfYear(year) {
  const easterSunday = easter(year);
  const fromEaster = (n) => addDays(easterSunday, n);
  // The Sunday before the first Advent Sunday (which is the 4th Sunday before 25 December).
  const christmas = iso(utc(year, 12, 25));
  const totensonntag = addDays(christmas, -(weekday(christmas) + 1) - 28);

  const holidays = [
    [iso(utc(year, 1, 1)), "New Year's Day (Neujahr)"],
    [fromEaster(-2), 'Good Friday (Karfreitag)'],
    [fromEaster(1), 'Easter Monday (Ostermontag)'],
    [iso(utc(year, 5, 1)), 'Labour Day (Tag der Arbeit)'],
    [fromEaster(39), 'Ascension Day (Christi Himmelfahrt)'],
    [fromEaster(50), 'Whit Monday (Pfingstmontag)'],
    [fromEaster(60), 'Corpus Christi (Fronleichnam)'],
    [iso(utc(year, 10, 3)), 'German Unity Day (Tag der Deutschen Einheit)'],
    [iso(utc(year, 11, 1)), "All Saints' Day (Allerheiligen)"],
    [christmas, 'Christmas Day (1. Weihnachtstag)'],
    [iso(utc(year, 12, 26)), 'Boxing Day (2. Weihnachtstag)'],
  ];
  const carnival = [
    [fromEaster(-52), 'Weiberfastnacht'],
    [fromEaster(-51), 'Carnival Friday'],
    [fromEaster(-50), 'Carnival Saturday'],
    [fromEaster(-49), 'Carnival Sunday'],
    [fromEaster(-48), 'Rosenmontag'],
    [fromEaster(-47), 'Veilchendienstag'],
    [fromEaster(-46), 'Ash Wednesday (Aschermittwoch)'],
    [iso(utc(year, 11, 11)), 'Carnival opening (11.11.)'],
  ];
  const quiet = [
    [fromEaster(-3), 'Maundy Thursday (Gründonnerstag)'],
    [fromEaster(0), 'Easter Sunday'],
    [fromEaster(49), 'Whit Sunday (Pfingstsonntag)'],
    [addDays(totensonntag, -7), 'Volkstrauertag'],
    [totensonntag, 'Totensonntag'],
    [iso(utc(year, 12, 24)), 'Christmas Eve (Heiligabend)'],
    [iso(utc(year, 12, 31)), "New Year's Eve (Silvester)"],
  ];

  // A holiday on a Tuesday or Thursday: many take the day next to the weekend off too.
  const taken = new Set([...holidays, ...carnival, ...quiet].map(([d]) => d));
  for (const [d] of holidays) {
    const bridge = { 1: addDays(d, -1), 3: addDays(d, 1) }[weekday(d)];
    if (bridge && !taken.has(bridge)) quiet.push([bridge, 'Bridge day (Brückentag)']);
  }

  const one = (kind) => ([date, name]) => ({ start: date, end: date, name, kind });
  return [
    ...holidays.map(one('holiday')),
    ...carnival.map(one('carnival')),
    ...quiet.map(one('quiet')),
    ...SCHOOL_HOLIDAYS.filter(([start]) => start.startsWith(String(year))).map(([start, end, name]) => ({
      start,
      end,
      name: `${name} school holidays`,
      kind: /** @type {const} */ ('school'),
    })),
  ];
}

/**
 * Special days touching the period from–to (both included), sorted by start.
 * @param {string} from
 * @param {string} to
 * @returns {SpecialDay[]}
 */
export function specialDays(from, to) {
  const out = [];
  // One year earlier too: the Christmas school holidays run into January.
  for (let y = Number(from.slice(0, 4)) - 1; y <= Number(to.slice(0, 4)) + 1; y++) out.push(...daysOfYear(y));
  return out
    .filter((d) => d.start <= to && d.end >= from)
    .sort((a, b) => a.start.localeCompare(b.start));
}
