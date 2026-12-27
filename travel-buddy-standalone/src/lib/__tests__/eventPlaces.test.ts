/** One event on Saturday 26 December, 8 PM in Los Angeles: every page says that hour, that day and that part of the day, on every phone. */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mapApiEvent } from '../../hooks/cityPulseUtils.ts';
import { isWithinAvailability } from '../availability.ts';
import { eventHour } from '../eventDateTime.ts';
import { formatCompassSubtitle } from '../../utils/compassFormat.ts';
import { buildRentBuddyCtaUrl } from '../../services/eventCtaHelper.ts';

const START = '2026-12-27T04:00:00+00:00', END = '2026-12-27T07:00:00+00:00', LA = 'America/Los_Angeles';
const PHONES = ['America/Bogota', LA, 'Asia/Saigon', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'];

if (process.env.ZZ_PHONE) {
  // Noon in Los Angeles on the day of the event. The Compass line says "Ongoing" during an event and "Ended" after it, so on the real clock this file failed from the hour the event began.
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-26T20:00:00Z') });
  const raw = { id: 'e', title: 'Rooftop music night', startsAt: START, timezone: LA, category: 'music' };
  const ev = mapApiEvent(raw, 'Los Angeles', 'los-angeles');
  const weekly = (day: string) => ({ trips: [], weekly: { days: { [day]: ['evening'] } } }) as never;
  const trip = (startDate: string, endDate: string) => ({ trips: [{ citySlug: 'los-angeles', startDate, endDate, blocks: ['evening'] }] }) as never;
  console.log(JSON.stringify({
    block: ev.block,
    onThatDay: eventHour(ev.startAt, ev.timezone, new Date('2026-12-26T20:00:00Z')).replace(/\s*\(.*\)/, ''),
    dayBefore: eventHour(ev.startAt, ev.timezone, new Date('2026-12-26T02:00:00Z')).replace(/\s*\(.*\)/, ''),
    saturday: isWithinAvailability(weekly('sat'), ev), sunday: isWithinAvailability(weekly('sun'), ev),
    tripThatDay: isWithinAvailability(trip('2026-12-26', '2026-12-26'), ev), tripNextDay: isWithinAvailability(trip('2026-12-27', '2026-12-28'), ev),
    compass: formatCompassSubtitle({ type: 'event', data: { startsAt: START, endsAt: END, timezone: LA, city: 'Los Angeles' } } as never).replace(/\s*\(.*?\)/, ''),
    buddy: buildRentBuddyCtaUrl({ state: 'open', visibility: 'public', city: 'Los Angeles', category: 'music', startsAt: START, timezone: LA }),
    without: mapApiEvent({ ...raw, timezone: null }, 'Los Angeles', 'los-angeles').block, none: mapApiEvent({ id: 'n', title: 'n' }, 'x', 'x').block,
  }));
} else {
  const on = (TZ: string) => JSON.parse(execFileSync(process.execPath, ['--import', 'tsx/esm', import.meta.filename], { env: { ...process.env, TZ, LANG: 'en_US.UTF-8', ZZ_PHONE: '1', NODE_TEST_CONTEXT: '' }, encoding: 'utf8' }));
  const plain = (s: string) => s.replace(/\u202f/g, ' ');
  for (const phone of PHONES) test(`on a phone in ${phone}`, () => {
    const got = on(phone);
    assert.deepEqual([got.block, plain(got.onThatDay), plain(got.dayBefore)], ['evening', '8:00 PM', 'Sat, Dec 26 · 8:00 PM']);
    assert.deepEqual([got.saturday, got.sunday, got.tripThatDay, got.tripNextDay], [true, null, true, null]);
    assert.equal(plain(got.compass).replace(' · Upcoming', ''), 'Sat, Dec 26 · 8:00 PM – 11:00 PM · Los Angeles');
    assert.match(got.buddy, /bookingDate=2026-12-26$/);
    assert.equal(got.none, 'late');
  });
  test('without a zone the phone\'s own clock stands in, as before', () => {
    assert.deepEqual(['America/Bogota', LA, 'Asia/Saigon'].map((p) => on(p).without), ['late', 'evening', 'morning']);
  });
}
