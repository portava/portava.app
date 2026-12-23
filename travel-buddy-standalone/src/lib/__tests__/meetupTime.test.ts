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
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { meetupWallDate, meetupWallTime } from '../meetupTime.ts';
import {
  afterShowing, changedParts, meetupEditForm, meetupPatch, overwrittenParts,
} from '../meetupEditForm.ts';
import { deriveMeetupDates } from '../../services/calendarUtils.ts';
import { addMeetupToCalendar, _setTestCalendarDeps } from '../../services/calendar.ts';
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

    inZone('the calendar entry is at that hour on this phone', async () => {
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

it('the meetup card in a chat reads the start through this helper too', () => {
  // The chat screen has no component test, so its one formatter of a meetup's time is pinned in the source.
  const screen = readFileSync(new URL('../../../app/messages/[id].tsx', import.meta.url), 'utf8');
  const body = /function fmtDateTime\(iso: string\): string \{([\s\S]*?)\n\}/.exec(screen)?.[1] ?? '';
  assert.match(body, /const d = meetupWallDate\(iso\) \?\? new Date\(iso\);/);
  assert.equal(screen.match(/new Date\((fetchedStartsAt|payload\.confirmedTime)/), null);
});
