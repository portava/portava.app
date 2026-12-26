/**
 * meetupTime.test.ts — a meetup keeps the hour its people chose, in every zone.
 *
 * Every writer sends that day and hour without an offset and starts_at is
 * timestamptz, so the server answers it marked as UTC. Read with new Date(), a
 * dinner at 19:30 was shown at 02:30 the next day in Vietnam.
 *
 * Run: node --import tsx/esm --test src/lib/__tests__/meetupTime.test.ts
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  meetupMoment, meetupWallDate, meetupWallTime, meetupZone, showClock, showMeetupDay, showMeetupDayTime, showMeetupTime, zoneWords,
} from '../meetupTime.ts';
import { appointmentWords } from '../rentBuddyAppointmentTime.ts';
import {
  afterShowing, changedParts, meetupEditForm, meetupPatch, needsDate, overwrittenParts,
} from '../meetupEditForm.ts';
import { deriveMeetupDates } from '../../services/calendarUtils.ts';
import { addMeetupToCalendar, readMeetupZone, readTripZones, _setTestCalendarDeps, type TripReaders } from '../../services/calendar.ts';
import type { MeetupDetail } from '../../services/meetups.ts';

const ownZone = process.env.TZ;
after(() => { if (ownZone === undefined) delete process.env.TZ; else process.env.TZ = ownZone; });

/** What timestamptz answers for a value written without an offset. */
const stored = (written: string | null | undefined) => (written ? `${written}+00:00` : null);
const meetup = (over: Partial<MeetupDetail>): MeetupDetail => ({
  title: 'Dinner', locationName: 'Old Cafe', description: null,
  startsAt: null, endsAt: null, approximateDate: null, timeBlock: null, ageLimitEnabled: false, minAge: null, maxAge: null,
  ...over,
} as MeetupDetail);
const at = (form: { date: Date | null; exactTime: Date | null }) =>
  [form.date?.getMonth(), form.date?.getDate(), form.exactTime?.getHours(), form.exactTime?.getMinutes()];

for (const zone of ['UTC', 'Asia/Ho_Chi_Minh', 'America/Los_Angeles', 'Asia/Kathmandu']) {
  describe(`in ${zone}`, () => {
    const inZone = (name: string, body: () => void | Promise<void>) => it(name, () => { process.env.TZ = zone; return body(); });

    inZone('Z, +00:00 and no offset are the same local hour', () => {
      for (const value of ['2031-05-10T19:30:00Z', '2031-05-10T19:30:00.000Z', '2031-05-10T19:30:00+00:00', '2031-05-10 19:30:00+00', '2031-05-10T19:30', '2031-05-10T19:30:00']) {
        assert.equal(meetupWallTime(value), '2031-05-10T19:30:00', value);
        assert.equal(meetupWallDate(value)?.getTime(), new Date(2031, 4, 10, 19, 30).getTime(), value);
      }
    });

    inZone('a plain day is that day; no value and no date are nothing', () => {
      assert.equal(meetupWallDate('2031-05-10')?.getDate(), 10);
      for (const value of [null, undefined, '', 'soon', '18:00', '2031-13-40T19:30:00Z']) assert.equal(meetupWallDate(value), null);
    });

    inZone('a saved time comes back as it was chosen, and the form opened on it has nothing to send', () => {
      const opened = meetupEditForm(meetup({ approximateDate: '2031-05-10' }));
      const chosen = { ...opened, exactTime: new Date(2031, 0, 1, 19, 30) };
      const patch = meetupPatch(chosen, changedParts(opened, chosen));
      assert.equal(patch.startsAt, '2031-05-10T19:30:00');
      const again = meetupEditForm(meetup({ approximateDate: patch.approximateDate, startsAt: stored(patch.startsAt) }));
      assert.deepEqual(at(again), [4, 10, 19, 30]);
      assert.deepEqual(changedParts(again, chosen), []);
    });

    inZone('is shown as written', () => {
      const at = '2031-05-10T19:30:00+00:00';
      const day = new Date(2031, 4, 10).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
      const clock = new Date(2031, 4, 10, 19, 30).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      assert.deepEqual([showMeetupDay(at), showMeetupTime(at), showMeetupDayTime(at)], [day, clock, `${day} · ${clock}`]);
      assert.deepEqual([showMeetupDay('soon'), showMeetupTime(null), showMeetupDayTime(undefined)], ['', '', '']);
    });

    inZone('without a known zone the calendar entry is at that hour on this phone', async () => {
      const row = meetup({ startsAt: '2031-05-10T19:30:00+00:00', endsAt: '2031-05-10T22:00:00+00:00' });
      const start = new Date(2031, 4, 10, 19, 30).getTime();
      const end = new Date(2031, 4, 10, 22, 0).getTime();
      const derived = deriveMeetupDates(row);
      assert.deepEqual([derived.startDate?.getTime(), derived.endDate.getTime()], [start, end]);
      const entries: Array<{ startDate: Date; endDate: Date }> = [];
      _setTestCalendarDeps({ platform: 'ios', calendarModule: {
        EntityTypes: { EVENT: 'event' },
        requestCalendarPermissionsAsync: async () => ({ status: 'granted' }),
        getCalendarsAsync: async () => [{ id: 'c', allowsModifications: true, isPrimary: true }],
        createEventAsync: async (_id, event) => { entries.push(event); return 'e'; },
      } });
      try { await addMeetupToCalendar(row); } finally { _setTestCalendarDeps(null); }
      assert.deepEqual(entries.map((e) => [e.startDate.getTime(), e.endDate.getTime()]), [[start, end]]);
    });
  });
}

describe('a confirmed time moved to another day (confirm-time writes startsAt and leaves approximateDate)', () => {
  const held = meetup({ approximateDate: '2031-05-10', startsAt: stored('2031-05-12T18:00:00') });
  const seven = () => new Date(2031, 0, 1, 19, 0);

  it('the form opens on the confirmed day, and a new hour stays on it', () => {
    const opened = meetupEditForm(held);
    const form = { ...opened, exactTime: seven() };
    assert.deepEqual(meetupPatch(form, changedParts(opened, form)), { approximateDate: '2031-05-12', timeBlock: null, startsAt: '2031-05-12T19:00:00' });
  });

  it('confirmed while the form was open: that is a conflict', () => {
    const opened = meetupEditForm(meetup({ approximateDate: '2031-05-10', startsAt: stored('2031-05-10T18:00:00') }));
    const form = { ...opened, exactTime: seven() };
    assert.deepEqual(overwrittenParts(opened, meetupEditForm(held), form, changedParts(opened, form)), ['when']);
  });
});

describe('afterShowing: changes are measured against what the person was shown', () => {
  it('for every field of the parts in conflict, and no other', () => {
    const opened = meetupEditForm(meetup({ approximateDate: '2031-05-10', timeBlock: 'morning' }));
    const now = meetupEditForm(meetup({
      title: 'Late dinner', locationName: 'New Cafe', description: 'New', startsAt: stored('2031-05-12T18:00:00'),
      ageLimitEnabled: true, minAge: 21, maxAge: 40,
    }));
    const after = afterShowing(opened, now, ['when', 'age']);
    assert.deepEqual(changedParts(after, opened), ['when', 'age']);
    assert.deepEqual(changedParts(after, now), ['title', 'location', 'description']);
    assert.deepEqual(changedParts(afterShowing(opened, now, ['title', 'location', 'description']), opened), ['title', 'location', 'description']);
  });
});

// 14 March 2027, 02:30 does not exist in Los Angeles: the clocks go from 02:00 to 03:00.
describe('on a phone whose own clocks skip that hour', () => {
  const skipped = '2027-03-14T02:30:00+00:00';
  const inLA = (name: string, body: () => void) => it(name, () => { process.env.TZ = 'America/Los_Angeles'; body(); });

  inLA('CONTROL: this phone cannot hold that hour', () => {
    assert.equal(new Date(2027, 2, 14, 2, 30).getHours(), 3);
  });

  inLA('it is still shown as 02:30 on that day', () => {
    assert.match(showMeetupDayTime(skipped), /14.*\b0?2:30/);
    assert.match(showMeetupTime(skipped, 'numeric'), /^0?2:30/);
    assert.match(showClock('02:30'), /^0?2:30/);
    assert.match(showClock('19:30:00', 'numeric'), /7:30|19:30/);
  });

  inLA('the edit form opens on it, sees no change, and keeps the hour on another day', () => {
    const opened = meetupEditForm(meetup({ startsAt: skipped }));
    assert.deepEqual(at(opened), [2, 14, 2, 30]);
    const otherDay = { ...opened, date: new Date(2027, 2, 15, 12) };
    assert.equal(meetupPatch(otherDay, changedParts(opened, otherDay)).startsAt, '2027-03-15T02:30:00');
    assert.deepEqual(changedParts(opened, { ...opened, title: 'Late dinner' }), ['title']);
    assert.equal(meetupPatch(opened, ['when']).startsAt, '2027-03-14T02:30:00');
  });

  inLA('a meetup elsewhere at that hour has its own moment', () => {
    assert.equal(meetupMoment(skipped, 'Asia/Ho_Chi_Minh')?.toISOString(), '2027-03-13T19:30:00.000Z');
    assert.equal(meetupMoment(skipped, 'America/Los_Angeles')?.getTime(), meetupMoment(skipped)?.getTime());
  });
});

describe('the moment of a meetup is in its own zone', () => {
  const row = meetup({ tripId: 't1', startsAt: '2031-05-10T19:00:00+00:00' });
  const inLA = (name: string, body: () => void | Promise<void>) => it(name, () => { process.env.TZ = 'America/Los_Angeles'; return body(); });
  const entry = async (zone: string | null, m = row) => {
    const entries: any[] = [];
    _setTestCalendarDeps({ platform: 'ios', calendarModule: {
      EntityTypes: { EVENT: 'event' },
      requestCalendarPermissionsAsync: async () => ({ status: 'granted' }),
      getCalendarsAsync: async () => [{ id: 'c', allowsModifications: true, isPrimary: true }],
      createEventAsync: async (_id, event) => { entries.push(event); return 'e'; },
    } });
    try { await addMeetupToCalendar(m, zone); } finally { _setTestCalendarDeps(null); }
    const [e] = entries;
    return [e.startDate.toISOString(), e.endDate.toISOString(), e.timeZone, e.endTimeZone];
  };

  inLA('a dinner in Da Nang added in Los Angeles is an entry in Da Nang', async () => {
    const zone = 'Asia/Ho_Chi_Minh';
    assert.deepEqual(await entry(zone), ['2031-05-10T12:00:00.000Z', '2031-05-10T13:00:00.000Z', zone, zone]);
    const late = meetup({ ...row, endsAt: '2031-05-10T22:00:00+00:00' });
    assert.equal((await entry(zone, late))[1], '2031-05-10T15:00:00.000Z');
    assert.equal(deriveMeetupDates(late, zone).endDate.toISOString(), '2031-05-10T15:00:00.000Z');
  });

  inLA("without a zone, or with one this phone does not know, it is in the phone's", async () => {
    for (const zone of [null, 'Mars/Olympus_Mons']) {
      assert.deepEqual(await entry(zone), ['2031-05-11T02:00:00.000Z', '2031-05-11T03:00:00.000Z', 'America/Los_Angeles', 'America/Los_Angeles']);
    }
  });

  it('an hour the clocks repeat is the first of the two', () => {
    assert.equal(meetupMoment('2026-11-01T01:30:00+00:00', 'America/New_York')?.toISOString(), '2026-11-01T05:30:00.000Z');
  });

  inLA('what is written is the meetup as it is once the phone allowed it, or nothing', async () => {
    const entries: any[] = [];
    let now: MeetupDetail | null = row;
    let later: MeetupDetail | null = meetup({ ...row, title: 'Late dinner' });
    _setTestCalendarDeps({ platform: 'ios', calendarModule: {
      EntityTypes: { EVENT: 'event' },
      requestCalendarPermissionsAsync: async () => { now = later; return { status: 'granted' }; },
      getCalendarsAsync: async () => [{ id: 'c', allowsModifications: true, isPrimary: true }],
      createEventAsync: async (_id, event) => { entries.push(event); return 'e'; },
    } });
    try {
      assert.deepEqual(await addMeetupToCalendar(row, 'Asia/Ho_Chi_Minh', () => now), { ok: true, eventId: 'e' });
      now = row;
      assert.deepEqual(await addMeetupToCalendar(row, 'Asia/Ho_Chi_Minh', async () => now), { ok: true, eventId: 'e' }, 'the answer may take a read');
      now = row;
      later = null;
      assert.deepEqual(await addMeetupToCalendar(row, 'Asia/Ho_Chi_Minh', () => now), { ok: false, reason: 'changed' });
    } finally { _setTestCalendarDeps(null); }
    assert.deepEqual(entries.map((e) => e.title), ['Late dinner', 'Late dinner']);
  });

  const stage = (timezone: string, startsAt: string | null, endsAt: string | null, state = 'planned') => ({ timezone, startsAt, endsAt, state });
  const bangkok = stage('Asia/Bangkok', '2031-05-01T00:00:00Z', '2031-05-08T00:00:00Z');
  const tokyo = stage('Asia/Tokyo', '2031-05-08T00:00:00Z', '2031-05-20T00:00:00Z');

  it('the stage the trip is in at that hour names the zone, else the trip', () => {
    assert.equal(meetupZone(row.startsAt, 'Asia/Bangkok', [bangkok, tokyo]), 'Asia/Tokyo');
    assert.equal(meetupZone('2031-06-01T19:00:00+00:00', 'Asia/Bangkok', [bangkok, tokyo]), 'Asia/Bangkok');
    assert.equal(meetupZone(row.startsAt, 'Asia/Bangkok', [{ ...tokyo, state: 'cancelled' }]), 'Asia/Bangkok');
  });

  it('a stage without a start or an end that may cover the hour, in another zone: not known', () => {
    const zoneWith = (...stages: ReturnType<typeof stage>[]) => meetupZone(row.startsAt, 'Asia/Bangkok', stages);
    for (const [from, to] of [[null, null], ['2031-05-08T00:00:00Z', null], [null, '2031-05-20T00:00:00Z']]) {
      assert.equal(zoneWith(stage('Asia/Seoul', from, to)), null);
      assert.equal(zoneWith(stage('Asia/Seoul', from, to, 'cancelled')), 'Asia/Bangkok');
      assert.equal(zoneWith(stage('Asia/Ho_Chi_Minh', from, to)), 'Asia/Bangkok', 'the same moment in either zone');
      assert.equal(zoneWith(stage('Asia/Seoul', from, to), tokyo), 'Asia/Tokyo', 'a stage that does cover it says so');
    }
    // It ended before the hour, or starts after it.
    assert.equal(zoneWith(stage('Asia/Seoul', null, '2031-05-09T00:00:00Z'), stage('Asia/Seoul', '2031-05-12T00:00:00Z', null)), 'Asia/Bangkok');
  });

  it('a stage that may cover the hour in a zone this phone cannot use: not known, unless its days rule it out', () => {
    const zoneWith = (...stages: ReturnType<typeof stage>[]) => meetupZone(row.startsAt, 'Europe/Warsaw', stages);
    for (const name of ['Mars/Olympus_Mons', '', 'Vietnam time']) {
      const on = (from: string | null, to: string | null, state?: string) => stage(name, from, to, state);
      assert.equal(zoneWith(on('2031-05-08T00:00:00Z', '2031-05-20T00:00:00Z')), null, name);
      assert.equal(zoneWith(on(null, null)), null);
      assert.equal(zoneWith(on('2031-05-08T00:00:00Z', '2031-05-20T00:00:00Z', 'cancelled')), 'Europe/Warsaw');
      assert.equal(zoneWith(on('2031-05-01T00:00:00Z', '2031-05-08T00:00:00Z'), on('2031-05-12T00:00:00Z', null)), 'Europe/Warsaw', 'other days');
      assert.equal(zoneWith(tokyo, on('2031-05-10T00:00:00Z', '2031-05-11T12:00:00Z')), null, 'beside a stage that covers it');
      // 19:00 on 10 May is 05:00Z that day where days begin first, and 07:00Z the next day where they begin last.
      assert.equal(zoneWith(on('2031-05-01T00:00:00Z', '2031-05-10T05:00:00Z')), null);
      assert.equal(zoneWith(on('2031-05-01T00:00:00Z', '2031-05-10T04:59:00Z')), 'Europe/Warsaw');
      assert.equal(zoneWith(on('2031-05-11T07:00:00Z', '2031-05-20T00:00:00Z')), null);
      assert.equal(zoneWith(on('2031-05-11T07:01:00Z', '2031-05-20T00:00:00Z')), 'Europe/Warsaw');
    }
  });

  it('two stages in different zones at that hour, no zone or an unusable one: not known', () => {
    assert.equal(meetupZone(row.startsAt, 'Asia/Bangkok', [tokyo, stage('Asia/Ho_Chi_Minh', '2031-05-10T00:00:00Z', '2031-05-11T00:00:00Z')]), null);
    for (const zone of [null, undefined, '', 'Vietnam time']) assert.equal(meetupZone(row.startsAt, zone), null);
  });

  it('is read from the trip the meetup belongs to; a failed read is "not known"', async () => {
    const asked: string[] = [];
    const read = async (id: string) => { asked.push(id); return { zone: 'Asia/Bangkok', stages: [tokyo] }; };
    assert.equal(await readMeetupZone(row, read), 'Asia/Tokyo');
    assert.equal(await readMeetupZone(meetup({ ...row, tripId: null }), read), null);
    assert.deepEqual(asked, ['t1']);
    assert.equal(await readMeetupZone(row, async () => { throw new Error('offline'); }), null);
  });

  it("stages that could not be read are not a trip without stages: not known, rather than the trip's zone", async () => {
    const zoneWhen = (fetchTripStructure: TripReaders['fetchTripStructure']) =>
      readMeetupZone(row, (id) => readTripZones(id, async () => ({ getTrip: async () => ({ timezone: 'Asia/Bangkok' }), fetchTripStructure })));
    assert.equal(await zoneWhen(async () => ({ state: 'ok', structure: { stages: [tokyo] } })), 'Asia/Tokyo');
    assert.equal(await zoneWhen(async () => ({ state: 'ok', structure: { stages: [] } })), 'Asia/Bangkok');
    assert.equal(await zoneWhen(async () => ({ state: 'off' })), null, 'nothing was asked: tripPanelRead without a login at hand');
    assert.equal(await zoneWhen(async () => ({ state: 'unavailable' })), null);
    assert.equal(await zoneWhen(async () => { throw new Error('timeout'); }), null);
  });
});

it('a zone is named by its place, not by its code', () => {
  assert.deepEqual(['Asia/Tokyo', 'Asia/Ho_Chi_Minh', 'America/Argentina/Buenos_Aires', 'UTC', 'Etc/UTC'].map(zoneWords),
    ['Tokyo time', 'Ho Chi Minh time', 'Buenos Aires time', 'UTC', 'UTC']);
  assert.match(appointmentWords({ date: '2027-01-04', time: '19:30' }, 'Asia/Tokyo'), /^Mon, Jan 4, 7:30.PM \(Tokyo time\)$/);
});

it('an exact time without a date is not a form that can be saved', () => {
  const evening = meetupEditForm(meetup({ timeBlock: 'evening' }));
  const exactTime = new Date(2031, 0, 1, 19, 30);
  assert.equal(needsDate(evening), false);
  assert.equal(needsDate({ ...evening, exactTime }), true);
  assert.equal(needsDate({ ...evening, exactTime, date: new Date(2031, 4, 10) }), false);
});
