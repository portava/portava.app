/**
 * A time of day in a form is a Date of today. It was one of 1970 or 2000, and the engine of the phone counts such a date
 * with the hours the zone has today, while the clock in the field knows what they were then: in Ho Chi Minh City, eight
 * hours ahead of UTC in 1970 and seven now, a start chosen for 14:00 was shown as 15:00.
 */
process.env.TZ = 'America/Los_Angeles'; // must precede any Date use
import assert from 'node:assert/strict';
import { afterEach, it, mock } from 'node:test';
import type { MeetupDetail } from '../../services/meetups.ts';
import { fromHHmm, toHHmm, toISODate } from '../dateTime/formatters.ts';
import { meetupEditForm } from '../meetupEditForm.ts';
import { whenOf } from '../planTime.ts';

afterEach(() => mock.timers.reset());
const now = (iso: string) => mock.timers.enable({ apis: ['Date'], now: new Date(iso) });
const read = (at: Date | null) => at && [toISODate(at), toHHmm(at)];

it('stands on today in the forms of a meetup and a plan', () => {
  now('2026-12-24T20:00:00Z');
  assert.deepEqual(read(fromHHmm('14:00')), ['2026-12-24', '14:00']);
  assert.deepEqual(read(meetupEditForm({ title: 'x', startsAt: '2031-05-10T19:30:00+00:00' } as MeetupDetail).exactTime), ['2026-12-24', '19:30']);
  assert.deepEqual(read(whenOf('2031-05-10', '2031-05-10T07:05:00').hour), ['2026-12-24', '07:05']);
});

it('keeps an hour that the clocks skip today', () => {
  now('2026-03-08T20:00:00Z'); // that night 02:00 became 03:00
  assert.deepEqual(read(fromHHmm('02:30')), ['2026-03-09', '02:30']);
  assert.deepEqual(read(fromHHmm('03:30')), ['2026-03-08', '03:30']);
});
