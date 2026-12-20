import { describe, expect, it } from 'vitest';
import { easter, specialDays } from '../../src/lib/special-days.js';

const on = (date, kind) =>
  specialDays(date, date).filter((d) => !kind || d.kind === kind).map((d) => d.name);

describe('special days', () => {
  it('finds Easter', () => {
    expect([2024, 2025, 2026, 2027, 2028, 2038].map(easter)).toEqual([
      '2024-03-31', '2025-04-20', '2026-04-05', '2027-03-28', '2028-04-16', '2038-04-25',
    ]);
  });

  it('knows the eleven NRW public holidays of 2027', () => {
    expect(specialDays('2027-01-01', '2027-12-31').filter((d) => d.kind === 'holiday').map((d) => d.start)).toEqual([
      '2027-01-01', '2027-03-26', '2027-03-29', '2027-05-01', '2027-05-06', '2027-05-17',
      '2027-05-27', '2027-10-03', '2027-11-01', '2027-12-25', '2027-12-26',
    ]);
  });

  it('knows carnival, quiet days and bridge days', () => {
    expect(on('2027-02-04')).toEqual(['Weiberfastnacht']);
    expect(on('2027-02-08')).toEqual(['Rosenmontag']);
    expect(on('2027-02-10')).toEqual(['Ash Wednesday (Aschermittwoch)']);
    expect(on('2026-11-11')).toEqual(['Carnival opening (11.11.)']);
    expect(on('2027-03-25', 'quiet')).toEqual(['Maundy Thursday (Gründonnerstag)']);
    expect(on('2026-11-22')).toEqual(['Totensonntag']);
    expect(on('2027-11-21')).toEqual(['Totensonntag']);
    expect(on('2022-11-20')).toEqual(['Totensonntag']); // 25 December is a Sunday
    expect(on('2027-05-07')).toEqual(['Bridge day (Brückentag)']); // after Ascension Day
  });

  it('includes school holidays that started the year before', () => {
    expect(on('2027-01-05')).toEqual(['Christmas school holidays']);
    expect(on('2027-01-07')).toEqual([]);
  });
});
