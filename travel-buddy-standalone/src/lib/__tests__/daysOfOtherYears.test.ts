/**
 * A stored day is the same day on every page, in every zone and in every year, and an old photo keeps the hour it was taken at.
 *
 * On the clock of a phone (phoneClock.ts): Node knows the old clock of a zone both ways, so on its own it says that all
 * of this is right, also where a phone names the day before.
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { phoneDate } from './phoneClock.ts';
import { formatDisplayDate, formatDisplayDateRange, formatISODay, fromISODate, toISODate } from '../dateTime/formatters.ts';
import { formatTripDateRange } from '../tripDateFormat.ts';
import { captureTimeLabel } from '../../features/media/state/mediaContextGraph.ts';

const RealDate = Date;
const ownZone = process.env.TZ;
const phoneIn = (zone: string) => { process.env.TZ = zone; globalThis.Date = phoneDate(zone); };
afterEach(() => { globalThis.Date = RealDate; if (ownZone === undefined) delete process.env.TZ; else process.env.TZ = ownZone; });

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');

describe('a day in words', () => {
  // In the first five an old day begins earlier for a phone than it did: in Turkey until 2016, in Samoa until 2011 (by a day), in Singapore until 1981, in New York and Paris in spring or summer before 1970.
  for (const zone of ['Europe/Istanbul', 'Pacific/Apia', 'Asia/Singapore', 'America/New_York', 'Europe/Paris', 'Asia/Ho_Chi_Minh', 'UTC']) {
    it(`is the stored one from 1930 to 2030 on a phone in ${zone}`, () => {
      phoneIn(zone);
      const wrong: string[] = [];
      for (let y = 1930; y <= 2030; y += 1) for (const m of [1, 3, 7, 10]) for (const d of [1, 20]) {
        const day = `${y}-${two(m)}-${two(d)}`, words = `${MONTHS[m - 1]} ${d}, ${y}`;
        const local = fromISODate(day)!;
        if (formatISODay(day, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' }) !== words) wrong.push(day);
        if (formatDisplayDate(local) !== words || toISODate(local) !== day) wrong.push(`calendar ${day}`);
      }
      assert.deepEqual([wrong.length, ...wrong.slice(0, 4)], [0]);
    });
  }

  it('the words of a trip begin and end on its days', () => {
    phoneIn('Europe/Istanbul');
    const range = (from: string, to: string) => formatDisplayDateRange(fromISODate(from)!, fromISODate(to)!);
    assert.equal(range('2014-02-01', '2014-02-05'), 'Feb 1–5, 2014');
    assert.equal(range('2014-01-31', '2014-02-04'), 'Jan 31 – Feb 4, 2014');
    assert.equal(range('2014-12-30', '2015-01-01'), 'Dec 30, 2014 – Jan 1, 2015');
    assert.equal(formatTripDateRange('2014-01-31', '2014-02-04'), 'Jan 31 – Feb 4');
    assert.equal(formatTripDateRange('2014-02-01'), 'Feb 1');
    assert.equal(formatTripDateRange('soon'), 'Dates TBD');
  });

  it('is left as it is when it is no day', () => {
    assert.equal(formatISODay('soon', 'en-US', { month: 'short' }), 'soon');
    assert.equal(formatISODay('2027-06-01T00:00:00Z', 'en-US', { month: 'short', day: 'numeric' }), 'Jun 1');
  });
});

it('a photo keeps the hour it was taken at, also where the clocks were moved since', () => {
  for (const [zone, taken, label] of [
    ['Asia/Amman', '2021-07-15T20:00:00Z', '15 Jul 2021, 23:00'], // Jordan keeps its summer time all year since 2022
    ['Europe/Istanbul', '2015-01-09T22:05:00Z', '10 Jan 2015, 00:05'],
    ['Asia/Almaty', '2019-12-31T18:30:00Z', '1 Jan 2020, 00:30'],
    ['Asia/Ho_Chi_Minh', '2026-09-03T14:40:00Z', '3 Sep 2026, 21:40'],
  ] as const) {
    phoneIn(zone);
    assert.equal(captureTimeLabel(taken), label, zone);
  }
  assert.equal(captureTimeLabel('soon'), null);
});
