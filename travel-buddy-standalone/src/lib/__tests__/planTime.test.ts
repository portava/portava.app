/**
 * What the times of plan items and reservations mean, on phones in several zones (lib/planTime.ts, lib/bookingTime.ts).
 */
import { after, afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  inPlanOrder, knownInstant, movedEventText, planDateTimeText, planDay, planEndInstant, planTimeKey, planTimeKind, planTimeText, planWhen, planWhenNote, planWhenPatch, samePlanSlot, type PlanTimes,
} from '../planTime.ts';
import {
  bookingDraft, bookingDraftNote, bookingTimeKind, bookingTimeText, bookingZone, bookingZoneNote, hourClocks, hourZone, planHourZone, reviewedTimes, showsDeadline, whenAt, type BookingTimes,
} from '../bookingTime.ts';

const TZ = process.env.TZ;
const restore = () => { if (TZ === undefined) delete process.env.TZ; else process.env.TZ = TZ; };
after(restore);

const PHONES = ['Asia/Ho_Chi_Minh', 'America/Los_Angeles', 'UTC'];
/** The same on every phone. */
function everywhere(check: (phone: string) => void) {
  for (const phone of PHONES) { process.env.TZ = phone; new Date().getTimezoneOffset(); check(phone); }
}
const hour = (h: number, m = 0) => new Date(2000, 0, 1, h, m);
const day = (d: string) => new Date(`${d}T12:00:00`);

const HANOI = 'Asia/Ho_Chi_Minh';
const dinner: PlanTimes = { sourceType: 'place', sourceId: 'p1', dayDate: '2031-05-10', startsAt: '2031-05-10T19:00:00+00:00', endsAt: '2031-05-10T21:00:00+00:00', timeKind: 'written', timeZone: HANOI, effectiveDay: '2031-05-10', endInstant: '2031-05-10T14:00:00.000Z' };
const event: PlanTimes = { sourceType: 'event', sourceId: 'e1', dayDate: '2031-05-10', startsAt: '2031-05-10T18:30:00+00:00', endsAt: '2031-05-10T20:00:00+00:00', timeKind: 'moment', timeZone: HANOI, effectiveDay: '2031-05-11', endInstant: '2031-05-10T20:00:00.000Z' };
const booking: PlanTimes = { sourceType: 'manual', sourceId: 'b1', dayDate: '2031-05-10', startsAt: '2031-05-10T00:00:00+00:00', endsAt: null, timeKind: 'day', timeZone: null, effectiveDay: '2031-05-10' };
const lost: PlanTimes = { ...dinner, sourceType: 'manual', sourceId: 'gone', timeKind: 'unsettled', timeZone: null, endInstant: null };

describe('plan times', () => {
  afterEach(restore);

  it('shows a written hour as its digits on every phone, and a moment on the clock of its zone', () => everywhere((phone) => {
    assert.equal(planTimeText(dinner), '07:00 PM');
    assert.equal(planDateTimeText(dinner), 'Sat, May 10, 2031, 07:00 PM');
    const note = phone === HANOI ? '' : ' · Ho Chi Minh time';
    assert.equal(planTimeText(event), `01:30 AM${note}`);
    assert.equal(planDateTimeText(event), `Sun, May 11, 2031, 01:30 AM${note}`);
    assert.equal(planDay(event), '2031-05-11');
  }));

  it('shows a moment of a trip without a zone on the phone, and says so', () => {
    const e = { ...event, timeZone: null, effectiveDay: '2031-05-10', endInstant: null };
    process.env.TZ = 'America/Los_Angeles';
    assert.equal(planTimeText(e), "11:30 AM · your phone's time");
    process.env.TZ = HANOI;
    assert.equal(planTimeText(e), "Sun, May 11, 01:30 AM · your phone's time", 'the day differs from the one it is planned on');
    assert.equal(planEndInstant(e), null);
  });

  it('shows no hour for a booking that names only a date', () => everywhere(() => {
    assert.equal(planTimeText(booking), null);
    assert.equal(planDateTimeText(booking), 'Sat, May 10, 2031');
    assert.equal(planDay(booking), '2031-05-10');
    assert.equal(planEndInstant({ ...booking, endsAt: '2031-05-11T00:00:00Z', timeZone: HANOI }), null);
  }));

  it('shows an unsettled hour as it is stored, names no zone and decides nothing from it', () => everywhere(() => {
    assert.equal(planTimeText(lost), '07:00 PM');
    assert.equal(planEndInstant(lost), null);
    assert.equal(planEndInstant({ ...lost, timeZone: HANOI }), null);
    assert.equal(planWhenNote(lost), null);
    assert.equal(planDay({ ...lost, dayDate: null, effectiveDay: '2031-05-10' }), '2031-05-10');
    assert.equal(planTimeKind({ ...dinner, timeKind: 'something newer' }), 'unsettled');
  }));

  it('takes the end from the server alone: it can be of another kind, or in another zone, than the start', () => everywhere(() => {
    assert.equal(planEndInstant(dinner), '2031-05-10T14:00:00.000Z');
    assert.equal(planEndInstant(event), '2031-05-10T20:00:00.000Z');
    assert.equal(planEndInstant({ ...dinner, endsAt: '2031-05-12T00:00:00Z', endInstant: null }), null, 'a booking that names only the date of its end');
    assert.equal(planEndInstant({ ...dinner, endInstant: undefined }), null);
    assert.equal(planEndInstant(null), null);
  }));

  it('knows a written hour only in a known zone, on both nights of a clock change too', () => everywhere(() => {
    const known = (value: string | null, zone: string | null) => { const at = knownInstant('written', value, zone); return at === null ? null : new Date(at).toISOString(); };
    assert.equal(known(dinner.endsAt!, HANOI), '2031-05-10T14:00:00.000Z');
    for (const zone of [null, 'Mars/Base']) assert.equal(known(dinner.endsAt!, zone), null);
    assert.equal(known(null, HANOI), null);
    const berlin = (endsAt: string) => known(endsAt, 'Europe/Berlin');
    assert.equal(berlin('2031-03-30T02:30:00Z'), '2031-03-30T01:30:00.000Z', 'skipped: one hour later, 03:30');
    assert.equal(berlin('2031-10-26T02:30:00Z'), '2031-10-26T00:30:00.000Z', 'twice: the first');
    // A skip just before midnight, where the zone cannot place the hour: never the phone's reading of it.
    const nuuk = known('2031-03-29T23:30:00Z', 'America/Nuuk');
    assert.ok(nuuk === null || nuuk === '2031-03-30T01:30:00.000Z', String(nuuk));
  }));

  it('notices that only the meaning changed: the booking behind the item was deleted', () => {
    const before = { ...dinner, sourceType: 'manual' };
    assert.notEqual(planTimeKey(before), planTimeKey({ ...before, timeKind: 'unsettled', timeZone: null }));
    assert.notEqual(planTimeKey(before), planTimeKey({ ...before, endInstant: null }));
    assert.equal(planTimeKey(before), planTimeKey({ ...before }));
  });
});

describe('two stops at the same place in the plan', () => {
  const at = (over: PlanTimes, of = dinner) => samePlanSlot(dinner, { ...of, ...over }) && samePlanSlot({ ...of, ...over }, dinner);
  it('are those of one day whose hours mean the same moment, or are written alike in a zone that nobody knows', () => {
    assert.equal(at({}), true);
    assert.equal(at({ endsAt: null, endInstant: null, dayDate: null, sourceType: 'meetup' }), true, 'the end and the stored day do not count');
    assert.equal(at({ startsAt: '2031-05-10T12:00:00+00:00', timeKind: 'moment', timeZone: 'Asia/Tokyo' }), true, 'the same moment');
    assert.equal(at({ timeKind: 'moment' }), false, 'the same digits, another moment');
    assert.equal(at({ timeZone: 'Asia/Tokyo' }), false);
    assert.equal(at({ effectiveDay: '2031-05-11' }), false);
    assert.equal(at({ startsAt: null }), false);
    assert.equal(at({ startsAt: '2031-05-10T19:30:00+00:00' }), false);
    const nowhere = { ...dinner, timeZone: null };
    assert.equal(samePlanSlot(nowhere, { ...nowhere, sourceId: 'p2' }), true);
    assert.equal(samePlanSlot(nowhere, { ...nowhere, timeKind: 'unsettled' }), false);
    // Without an hour it does not matter what an hour would mean: an event, a note and a booking that names only a date.
    const without = [{ ...dinner, startsAt: null }, { ...event, startsAt: null, effectiveDay: '2031-05-10' }, { ...lost, startsAt: null }, booking];
    for (const a of without) for (const b of without) assert.equal(samePlanSlot(a, b), true, `${a.timeKind} and ${b.timeKind}`);
    for (const none of without) assert.equal(at({}, none) || samePlanSlot(none, { ...without[0], effectiveDay: '2031-05-11' }), false, `${none.timeKind} beside an hour, or on another day`);
    // Somebody else's private item at 00:00: the server says no more than its day, and refuses to move it with those that have no hour.
    const hidden = { ...booking, sourceId: null, locationWithheld: true };
    for (const none of without) assert.equal(samePlanSlot(none, hidden) || samePlanSlot(hidden, none), false, `${none.timeKind} beside a private item`);
    assert.equal(samePlanSlot(hidden, { ...hidden }) && samePlanSlot(without[0], { ...hidden, startsAt: null }), true, 'two of them, and one without any hour');
  });
});

describe('an older server, which sends no kind', () => {
  afterEach(restore);
  const old = (i: PlanTimes): PlanTimes => ({ ...i, timeKind: undefined, timeZone: undefined, effectiveDay: undefined, endInstant: undefined });

  it('takes the kind from the source, and only where the source tells it', () => {
    const at = { startsAt: '2031-05-10T19:00:00Z', dayDate: '2031-05-10' };
    for (const s of ['event', 'layover_session', 'layover_activity', 'opportunity', 'rent_buddy', 'trail', 'roam']) assert.equal(planTimeKind({ ...at, sourceType: s }), 'moment', s);
    for (const s of ['meetup', 'place', 'telegraph', 'compass', 'hidden_gem', 'hidden_gem_by_submitter']) assert.equal(planTimeKind({ ...at, sourceType: s }), 'written', s);
    assert.equal(planTimeKind({ ...at, sourceType: 'manual' }), 'written');
    assert.equal(planTimeKind({ ...at, sourceType: 'manual', dayDate: null }), 'moment', 'an accepted proposal');
    assert.equal(planTimeKind({ ...at, sourceType: 'manual', sourceId: 'b1' }), 'unsettled', 'perhaps a booking');
    assert.equal(planTimeKind({ ...at, sourceType: 'manual', locationWithheld: true }), 'unsettled', 'its source was withheld');
    for (const s of [null, undefined, 'teleport']) assert.equal(planTimeKind({ ...at, sourceType: s }), 'unsettled', String(s));
  });

  it('knows no zone, so it decides nothing, and puts a copied meetup on the day of its digits', () => everywhere(() => {
    const copied = old({ ...dinner, sourceType: 'meetup', dayDate: null });
    assert.equal(planDay(copied), '2031-05-10');
    assert.equal(planTimeText(copied), '07:00 PM');
    assert.equal(planEndInstant(copied), null);
    assert.equal(planEndInstant(old(event)), null);
    assert.equal(planDay(old({ ...event, dayDate: null })), null, 'a moment without a zone has no day');
    assert.equal(planDay(old(lost)), '2031-05-10');
  }));

  it('is put in the order of its days; the order of a newer server is kept', () => {
    const a = { ...old({ ...dinner, sourceType: 'meetup', dayDate: null }), id: 'a', sortOrder: 0 };
    const b = { ...old({ ...dinner, startsAt: '2031-05-10T09:00:00Z' }), id: 'b', sortOrder: 5 };
    const c = { ...old({ ...dinner, startsAt: null }), id: 'c', sortOrder: 0 };
    const d = { ...old({ dayDate: null, startsAt: null, sourceType: 'manual' }), id: 'd', sortOrder: 0 };
    const e = { ...old({ ...dinner, dayDate: '2031-05-09', startsAt: '2031-05-09T09:00:00Z' }), id: 'e', sortOrder: 9 };
    assert.deepEqual(inPlanOrder([d, a, c, b, e]).map((i) => i.id), ['e', 'b', 'a', 'c', 'd']);
    const sent = [{ ...dinner, id: 'z', sortOrder: 9 }, { ...booking, id: 'y', sortOrder: 0 }];
    assert.equal(inPlanOrder(sent), sent);
  });
});

describe('the edit form', () => {
  afterEach(restore);

  it('opens on the day and hour that are shown, and sends nothing of an untouched time', () => everywhere(() => {
    for (const [item, h] of [[dinner, 19], [lost, 19], [event, event.timeZone ? 1 : 0]] as Array<[PlanTimes, number]>) {
      const w = planWhen(item);
      assert.equal(w.hour!.getHours(), h);
      assert.deepEqual(planWhenPatch(item, w, { ...w }), {});
    }
    assert.equal(planWhen(event).day!.getDate(), 11);
    assert.equal(planWhen(booking).hour, null);
    assert.equal(planWhen(booking).day!.getDate(), 10);
  }));

  it('sends day and hour together, as digits: only the server knows on whose clock a moment is', () => everywhere((phone) => {
    const to = { day: day('2031-05-12'), hour: hour(20, 15) };
    assert.deepEqual(planWhenPatch(dinner, planWhen(dinner), to), { dayDate: '2031-05-12', startsAt: '2031-05-12T20:15:00' });
    assert.deepEqual(planWhenPatch(lost, planWhen(lost), to), { dayDate: '2031-05-12', startsAt: '2031-05-12T20:15:00' });
    assert.deepEqual(planWhenPatch(event, planWhen(event), { day: day('2031-05-11'), hour: hour(20, 15) }, { zone: HANOI }), { dayDate: '2031-05-11', startsAt: '2031-05-11T20:15:00', readIn: HANOI });
    const unknown = { ...event, timeZone: null };
    for (const read of [null, { zone: null, either: '' }, { zone: null, unknown: true as const }]) assert.deepEqual(planWhenPatch(unknown, planWhen(unknown), to, read), { dayDate: '2031-05-12', startsAt: '2031-05-12T20:15:00', readIn: null }, 'never on the clock of the phone');
    assert.equal(planWhenNote(unknown), "Times are in your phone's time zone.");
    assert.equal(planWhenNote(event), phone === HANOI ? null : 'Times are in Ho Chi Minh time.');
  }));

  it('names the zone in which an hour is read before it is saved, also on the same day: another stage can have another one', () => everywhere(() => {
    const concert: PlanTimes = { ...event, dayDate: null, startsAt: '2031-05-10T13:00:00+00:00', effectiveDay: '2031-05-10' }; // 20:00
    const opened = planWhen(concert);
    const to = { day: day('2031-05-13'), hour: opened.hour };
    assert.deepEqual(planWhenPatch(concert, opened, to), { dayDate: '2031-05-13', startsAt: '2031-05-13T20:00:00', readIn: null });
    assert.match(planWhenNote(concert, opened, to)!, /local time where the trip is on that day/, 'a server that did not send the zones of the trip');
    assert.equal(planWhenNote(concert, opened, opened), planWhenNote(concert), 'the hour alone is read where it is shown');
    // A stage in Tokyo begins that very day at 14:00Z, 23:00 there and 21:00 in Hanoi.
    const tripZones = { base: HANOI, stages: [{ zone: 'Asia/Tokyo', from: Date.parse('2031-05-10T14:00:00Z'), to: null }] };
    const said = (hours: number, zones: BookingTimes['tripZones'] = tripZones, of = concert, minutes = 30) => {
      const now = { day: opened.day, hour: hour(hours, minutes) }; const read = planHourZone(now, zones);
      return [planWhenNote(of, opened, now, read), planWhenPatch(of, opened, now, read).readIn];
    };
    assert.deepEqual(said(23), ['This hour is read in Tokyo time.', 'Asia/Tokyo'], 'the same day, but no longer in Hanoi: its offset would have shown 01:30 of the next day');
    assert.deepEqual(said(20), ['This hour is read in Ho Chi Minh time.', HANOI]);
    assert.match(said(21)[0]!, /^We cannot tell which time zone this hour is in\. Choose another hour\.$/, 'nobody saw 21:30 that day');
    assert.deepEqual(said(20, { ...tripZones, stages: [{ ...tripZones.stages[0], from: null }] }), ['This hour is read in Ho Chi Minh time.', HANOI], 'a stage without dates is left out, as in the plan');
    assert.match(said(20, { base: null, stages: [] })[0]!, /^We do not know the trip's time zone at this hour, so it cannot be saved\.$/);
    assert.equal(said(20, tripZones, { ...concert, sourceType: 'manual' })[0], 'This hour is kept as you write it.', 'a booking');
    assert.match(said(20, tripZones, { ...concert, sourceType: 'manual', locationWithheld: true })[0]!, /local time where the trip is/, 'which nobody else is told');
    // The stored day of this event is not the one it shows: digits on it are what an older app sends for an untouched hour. The named zone tells them apart.
    assert.deepEqual(planWhenPatch(event, planWhen(event), { ...planWhen(event), day: day('2031-05-10') }, { zone: HANOI }), { dayDate: '2031-05-10', startsAt: '2031-05-10T01:30:00', readIn: HANOI });
    const older = { ...concert, timeKind: undefined, timeZone: undefined, effectiveDay: undefined };
    assert.match(planWhenPatch(older, planWhen(older), to).startsAt!, /[+-]\d\d:\d\d$/);
  }));

  it('fills in the hour of an exact moment only where the server reads that hour as the same moment', () => everywhere(() => {
    const paris = { base: 'Europe/Paris', stages: [] }; // its clocks go back on 26 October 2031, at 01:00Z
    assert.deepEqual(whenAt('2031-10-26T00:30:00Z', paris), { day: day('2031-10-26'), hour: hour(2, 30) }, 'the first 02:30');
    assert.equal(whenAt('2031-10-26T01:30:00Z', paris), null, 'the second one would be read as the first');
    assert.equal(whenAt('2031-05-10T10:00:30Z', paris), null, 'the form has no seconds');
    const both = { base: null, stages: ['Europe/Paris', 'Asia/Tokyo'].map((zone) => ({ zone, from: Date.parse('2031-05-01T00:00:00Z'), to: Date.parse('2031-05-20T00:00:00Z') })) };
    assert.equal(whenAt('2031-05-10T10:00:00Z', both), null, 'the trip is in two zones at once');
    assert.equal(whenAt('2031-05-10T10:00:00Z', null), null);
  }));

  it('always names the clock of the new hour of a moved event, also when it is the clock of the phone', () => everywhere(() => {
    const moved = { ...event, status: 'moved', movedTo: { startsAt: '2031-05-12T11:00:00Z' } };
    assert.equal(movedEventText(moved), 'The event is now on Mon, May 12, 2031, 06:00 PM · Ho Chi Minh time.');
    assert.match(movedEventText({ ...moved, timeZone: null })!, /^The event is now on .* · your phone's time\.$/);
    assert.match(movedEventText({ ...moved, movedTo: null })!, /We cannot show its new time/);
    assert.equal(movedEventText({ ...moved, status: 'confirmed' }), null);
  }));

  it('clears a time and a day only when the person did', () => {
    const w = planWhen(dinner);
    assert.deepEqual(planWhenPatch(dinner, w, { day: null, hour: null }), { dayDate: null, startsAt: null, endsAt: null });
    assert.deepEqual(planWhenPatch(dinner, w, { day: w.day, hour: null }), { dayDate: '2031-05-10', startsAt: null, endsAt: null });
    const bare = { ...dinner, startsAt: null, endsAt: null };
    assert.deepEqual(planWhenPatch(bare, planWhen(bare), { day: day('2031-05-11'), hour: null }), { dayDate: '2031-05-11' });
    assert.deepEqual(planWhenPatch(booking, planWhen(booking), { day: day('2031-05-11'), hour: null }), { dayDate: '2031-05-11' });
  });

  it('keeps an hour the phone\'s own clocks skip', () => {
    process.env.TZ = 'America/Los_Angeles';
    const night = { ...dinner, dayDate: '2031-03-09', effectiveDay: '2031-03-09', startsAt: '2031-03-09T02:30:00Z' };
    const w = planWhen(night);
    assert.equal(w.hour!.getHours(), 2);
    assert.equal(planWhenPatch(night, w, { day: w.day, hour: hour(2, 45) }).startsAt, '2031-03-09T02:45:00');
  });

  it('moves the end itself for an older server only', () => everywhere(() => {
    const older = { ...dinner, timeKind: undefined, timeZone: undefined, effectiveDay: undefined };
    const to = { day: day('2031-05-12'), hour: hour(20) };
    assert.deepEqual(planWhenPatch(older, planWhen(older), to), { dayDate: '2031-05-12', startsAt: '2031-05-12T20:00:00', endsAt: '2031-05-12T22:00:00' });
    assert.ok(!('endsAt' in planWhenPatch(dinner, planWhen(dinner), to)));
    const odd = { ...older, endsAt: '2031-05-09T18:00:00Z' };
    assert.equal(planWhenPatch(odd, planWhen(odd), to).endsAt, null, 'an end that was stored before its start is not sent back: the table would refuse the whole form');
  }));

  it('gives an accepted proposal its day at an older server so that the typed hour is what everybody reads', () => everywhere(() => {
    const proposal: PlanTimes = { sourceType: 'manual', startsAt: '2031-05-10T12:00:00Z', endsAt: '2031-05-10T14:00:00Z', dayDate: null };
    const patch = planWhenPatch(proposal, planWhen(proposal), { day: day('2031-05-10'), hour: hour(20) });
    assert.deepEqual(patch, { dayDate: '2031-05-10', startsAt: '2031-05-10T20:00:00', endsAt: '2031-05-10T22:00:00' });
    assert.equal(planTimeText({ ...proposal, ...patch }), '08:00 PM');
  }));
});

describe('reservations', () => {
  afterEach(restore);
  const flight: BookingTimes = { created_from: 'paste', startsAt: '2031-05-10T15:00:00+00:00', endsAt: '2031-05-10T17:30:00+00:00', extraction: { startsAt: '2031-05-10T15:00', endsAt: '2031-05-10T17:30' } };
  const stay: BookingTimes = { created_from: 'paste', startsAt: '2031-05-10T00:00:00+00:00', endsAt: '2031-05-12T00:00:00+00:00', extraction: { startsAt: '2031-05-10', endsAt: '2031-05-12' } };
  const zoned: BookingTimes = { created_from: 'paste', startsAt: '2031-05-10T08:00:00+00:00', endsAt: null, extraction: { startsAt: '2031-05-10T15:00:00+07:00' } };
  const typed: BookingTimes = { created_from: 'manual', startsAt: '2031-05-10T08:00:00+00:00', endsAt: null };
  const gone: BookingTimes = { created_from: 'paste', startsAt: '2031-05-10T15:00:00+00:00', endsAt: null, extraction: null };

  it('shows the hour the confirmation names, a date as a date, and an instant in the trip\'s zone', () => everywhere((phone) => {
    assert.equal(bookingTimeText(flight, 'startsAt', HANOI), 'May 10, 03:00 PM');
    assert.equal(bookingZoneNote(flight, HANOI), null);
    assert.equal(bookingTimeText(stay, 'startsAt', HANOI), 'May 10');
    for (const b of [zoned, typed]) {
      assert.equal(bookingTimeText(b, 'startsAt', HANOI), 'May 10, 03:00 PM');
      assert.equal(bookingZoneNote(b, HANOI), phone === HANOI ? null : 'Ho Chi Minh time');
      assert.equal(bookingZoneNote(b, null), "your phone's time");
    }
    assert.equal(bookingTimeKind(gone, 'startsAt'), 'unsettled');
    assert.equal(bookingTimeText(gone, 'startsAt', HANOI), 'May 10, 03:00 PM');
    assert.equal(bookingZoneNote(gone, null), null);
  }));

  it('goes by the text of a booking entered by hand that was imported since', () => {
    const matched: BookingTimes = { ...flight, created_from: 'manual' };
    assert.equal(bookingTimeKind(matched, 'startsAt'), 'written');
    assert.equal(bookingTimeText(matched, 'startsAt', HANOI), 'May 10, 03:00 PM');
  });

  it('reads and shows a booking in the zone the server found for it, and in the trip\'s for an older server', () => everywhere(() => {
    assert.equal(bookingZone({ ...typed, timeZone: 'Asia/Tokyo' }, HANOI), 'Asia/Tokyo');
    assert.equal(bookingZone({ ...typed, timeZone: null }, HANOI), null, 'the server does not know it');
    assert.equal(bookingZone(typed, HANOI), HANOI);
    assert.equal(bookingZone(typed), null);
  }));

  it('cannot compare a text that the server cannot', () => everywhere(() => {
    for (const text of ['2031-05-10 3:00 PM', '2031-05-10T15:00 (local)', '2031-05-10T15:00:00 GMT+7', '10 May']) {
      const b: BookingTimes = { created_from: 'paste', startsAt: '2031-05-10T15:00:00+00:00', endsAt: null, extraction: { startsAt: text } };
      assert.equal(bookingTimeKind(b, 'startsAt'), 'unsettled', text);
      assert.equal(bookingTimeText(b, 'startsAt', HANOI), 'May 10, 03:00 PM', 'as the plan shows it');
    }
    for (const text of ['2031-05-10T15:00:00.123+07', '2031-05-10 15:00-0330', '2031-05-10T15:00Z']) assert.equal(bookingTimeKind({ ...flight, extraction: { startsAt: text } }, 'startsAt'), 'moment', text);
  }));

  it('reads a new start in the zone of the stage it is moved into', () => everywhere(() => {
    const at = (iso: string) => Date.parse(iso);
    const tripZones: BookingTimes['tripZones'] = { base: HANOI, stages: [{ zone: 'Asia/Tokyo', from: at('2031-05-12T00:00:00Z'), to: at('2031-05-14T00:00:00Z') }] };
    const b: BookingTimes = { ...flight, endsAt: null, extraction: { startsAt: '2031-05-10T15:00' }, timeZone: HANOI, tripZones };
    const start = (startsAt: string, of = b) => { const r = reviewedTimes(of, { startsAt, endsAt: '' }, HANOI); return r.ok && r.startsAt; };
    assert.equal(start('2031-05-13 18:00'), '2031-05-13T09:00:00.000Z', '18:00 in Tokyo');
    assert.match(bookingDraftNote(b, HANOI, '2031-05-13 18:00'), /read in Tokyo time\./);
    assert.equal(start('2031-05-11 18:00'), '2031-05-11T11:00:00.000Z', 'outside the stage: the trip\'s own');
    assert.match(bookingDraftNote(b, HANOI, '2031-05-1'), /read in Ho Chi Minh time\./, 'not typed to the end yet');
    assert.equal(start('2031-05-13 18:00', { ...b, startsAt: null, extraction: {} }), '2031-05-13T09:00:00.000Z', 'it had no start');
    assert.equal(start('2031-05-13 18:00', { ...b, tripZones: undefined }), '2031-05-13T11:00:00.000Z', 'an older server');
    assert.equal(bookingDraftNote({ ...typed, tripZones }, HANOI, '2031-05-13 18:00'), 'Times are in Ho Chi Minh time. Those you change are read in Tokyo time.');
    // An untouched end with an offset stays the instant it is, though the new start is on another clock.
    const both: BookingTimes = { ...typed, endsAt: '2031-05-13T12:00:00+00:00', tripZones };
    assert.deepEqual(reviewedTimes(both, { startsAt: '2031-05-13 18:00', endsAt: '2031-05-13 19:00' }, HANOI), { ok: true, startsAt: '2031-05-13T09:00:00.000Z', endsAt: '2031-05-13T12:00:00.000Z' });
  }));

  it('keeps an end that is only a date beside a new check-in hour', () => everywhere(() => {
    const kept = { ok: true, startsAt: '2031-05-10T07:00:00.000Z', endsAt: '2031-05-12T00:00:00.000Z' };
    const timed: BookingTimes = { ...stay, startsAt: '2031-05-10T15:00:00+00:00', extraction: { startsAt: '2031-05-10T15:00', endsAt: '2031-05-12' } };
    for (const b of [stay, timed]) {
      assert.deepEqual(reviewedTimes(b, { startsAt: '2031-05-10 14:00', endsAt: '2031-05-12' }, HANOI), kept);
      assert.equal(reviewedTimes(b, { startsAt: '2031-05-10 14:00', endsAt: '2031-05-13' }, HANOI).ok, false, 'a new date still needs its hour');
      assert.equal(reviewedTimes(b, { startsAt: '2031-05-13 14:00', endsAt: '2031-05-12' }, HANOI).ok, false, 'it lies before the start');
    }
  }));

  it('takes a check-in hour west of UTC beside an end that is only a date, or says that the end needs its hour', () => everywhere(() => {
    const LA = 'America/Los_Angeles';
    const night: BookingTimes = { ...stay, endsAt: '2031-05-11T00:00:00+00:00', extraction: { startsAt: '2031-05-10', endsAt: '2031-05-11' } };
    const review = (startsAt: string, endsAt: string, zone = LA) => reviewedTimes(night, { startsAt, endsAt, type: 'stay' }, zone);
    assert.deepEqual(review('2031-05-10 15:00', '2031-05-11'), { ok: true, startsAt: '2031-05-10T22:00:00.000Z', endsAt: '2031-05-11T00:00:00.000Z' });
    for (const [start, zone] of [['2031-05-10 18:00', LA], ['2031-05-10 21:00', 'America/New_York'], ['2031-05-11 09:00', HANOI]]) {
      const late = review(start, '2031-05-11', zone); // the database would refuse the pair: that midnight is no later than the start
      assert.match(late.ok ? '' : late.error, /The end is only a date\. Write it with its hour/, start);
    }
    assert.deepEqual(review('2031-05-10 18:00', '2031-05-11 11:00'), { ok: true, startsAt: '2031-05-11T01:00:00.000Z', endsAt: '2031-05-11T18:00:00.000Z' });
    assert.equal(review('2031-05-10 18:00', '').ok, true, 'or no end');
    const before = review('2031-05-12 18:00', '2031-05-11');
    assert.equal(before.ok ? '' : before.error, 'The end must be after the start.');
  }));

  // The same table as in the server's planItemTimes.test.ts, which also compares the two half hour by half hour.
  const [TOKYO, BANGKOK, LONDON] = ['Asia/Tokyo', 'Asia/Bangkok', 'Europe/London'];
  type Zones = NonNullable<BookingTimes['tripZones']>;
  const [S, E, H] = [Date.parse('2031-05-12T00:00:00Z'), Date.parse('2031-05-14T09:00:00Z'), 3_600_000];
  const tokyo = { zone: TOKYO, from: S, to: E };
  const trips: Record<string, Zones> = {
    last: { base: LONDON, stages: [tokyo] },
    gap: { base: LONDON, stages: [tokyo, { zone: BANGKOK, from: E + 24 * H, to: null }] },
    shortGap: { base: LONDON, stages: [tokyo, { zone: BANGKOK, from: E + H, to: null }] },
    west: { base: LONDON, stages: [tokyo, { zone: BANGKOK, from: E, to: null }] },
    east: { base: LONDON, stages: [{ ...tokyo, zone: BANGKOK }, { zone: TOKYO, from: E, to: null }] },
    overlap: { base: LONDON, stages: [{ ...tokyo, zone: BANGKOK }, { zone: TOKYO, from: E - H, to: null }] },
    ownEast: { base: TOKYO, stages: [{ ...tokyo, zone: BANGKOK }] },
    noOwn: { base: null, stages: [tokyo] },
    unknown: { base: LONDON, stages: [{ ...tokyo, zone: null }] },
  };

  /** In which zone an hour typed on that trip is read. */
  const placed = (wall: string, trip: Zones) => { const { stages, own } = hourClocks(wall, trip); return hourZone(wall, new Set([...stages, ...own])); };

  it('finds the zone of a typed hour as the server does, also exactly at the end of a stage', () => everywhere(() => {
    const cells: Array<[string, Record<string, string | null>]> = [
      ['2031-05-12T00:30:00', { last: LONDON }], ['2031-05-12T08:59:00', { last: null }], ['2031-05-12T09:00:00', { last: TOKYO, unknown: null }],
      ['2031-05-14T09:59:00', { last: TOKYO, gap: TOKYO, west: TOKYO }],
      ['2031-05-14T10:00:00', { last: null, gap: null, west: TOKYO }], // from here on it can also be at home in London, after the stage
      ['2031-05-14T15:59:00', { last: null, east: BANGKOK, overlap: null }],
      ['2031-05-14T16:00:00', { last: null, west: null, east: BANGKOK }],
      ['2031-05-14T17:00:00', { last: null, west: null, shortGap: null, east: null }],
      ['2031-05-14T18:00:00', { last: null, gap: null, shortGap: null, west: null, east: TOKYO, ownEast: null, noOwn: null, unknown: null }],
      ['2031-05-14T18:01:00', { last: LONDON, gap: LONDON, west: BANGKOK, east: TOKYO, ownEast: TOKYO, noOwn: null }],
    ];
    for (const [wall, expected] of cells) for (const [trip, zone] of Object.entries(expected)) assert.equal(placed(wall, trips[trip]).zone, zone, `${wall} ${trip}`);
    assert.equal(placed('2031-05-14T18:00:00', trips.last).either, 'Tokyo time or London time');
    assert.equal(placed('2031-05-14T18:00:00', trips.noOwn).either, 'Tokyo time or the time of a place whose time zone we do not know');
    assert.deepEqual([placed('2031-05-14T17:00:00', trips.east), placed('2031-05-14T18:01:00', trips.noOwn)], [{ zone: null, either: '' }, { zone: null, unknown: true }], 'no clock shows it, or none is known: nothing to choose from');
    const b: BookingTimes = { created_from: 'paste', startsAt: null, endsAt: null, extraction: {}, timeZone: LONDON, tripZones: trips.last };
    for (const [typed, trip] of [['2031-05-14 18:00', trips.last], ['2031-05-12 13:00', { base: TOKYO, stages: [{ zone: LONDON, from: Date.parse('2031-05-12T10:00:00Z'), to: null }] }]] as Array<[string, BookingTimes['tripZones']]>) {
      const either = reviewedTimes({ ...b, tripZones: trip }, { startsAt: typed, endsAt: '' }, LONDON); // the second: lunch in Tokyo before the stage in the west begins, or in London after
      assert.match(either.ok ? '' : either.error, /at this start: it could be (Tokyo|London) time or (Tokyo|London) time\. Choose another hour\.$/, 'it is not stored on one of two clocks');
      assert.match(bookingDraftNote({ ...b, tripZones: trip }, LONDON, typed), /^We cannot tell which time zone this start is in: it could be /);
    }
    assert.deepEqual(reviewedTimes(b, { startsAt: '2031-05-14 09:30', endsAt: '' }, LONDON), { ok: true, startsAt: '2031-05-14T00:30:00.000Z', endsAt: null }, 'CONTROL');
  }));

  it('takes no start that the phone would place and the plan would show at another hour', () => {
    const b: BookingTimes = { created_from: 'paste', startsAt: null, endsAt: null, extraction: {}, timeZone: LONDON, tripZones: trips.west };
    process.env.TZ = 'America/Los_Angeles';
    const r = reviewedTimes(b, { startsAt: '2031-05-14 17:00', endsAt: '' }, LONDON);
    assert.match(r.ok ? '' : r.error, /cannot tell which time zone the trip is in/);
    process.env.TZ = HANOI; // the clock of the next stage, but it can also be 17:00 in the stage before it
    assert.equal(reviewedTimes(b, { startsAt: '2031-05-14 17:00', endsAt: '' }, LONDON).ok, false);
    const nowhere = { ...b, tripZones: { base: LONDON, stages: [{ ...tokyo, zone: null }] } }; // no clock is known there: it stays as it was written, and the form says so
    assert.match(bookingDraftNote(nowhere, LONDON, '2031-05-13 17:00'), /We do not know the trip's time zone, so an hour you change is kept as you write it\.$/);
    assert.deepEqual(reviewedTimes(nowhere, { startsAt: '2031-05-13 17:00', endsAt: '' }, LONDON), { ok: true, startsAt: '2031-05-13T17:00:00.000Z', endsAt: null, written: ['startsAt'] });
    const none = reviewedTimes({ ...b, tripZones: trips.east }, { startsAt: '2031-05-14 17:00', endsAt: '' }, LONDON); // 10:00Z here, when the plan shows Tokyo
    assert.match(none.ok ? '' : none.error, /in at this start\. Choose another hour\.$/);
    const change = reviewedTimes({ ...b, tripZones: trips.east }, { startsAt: '2031-05-14 16:00', endsAt: '' }, LONDON); // as the stage in Bangkok ends the one in Tokyo begins, and the plan shows 18:00
    assert.match(change.ok ? '' : change.error, /in at this start\. Choose another hour\.$/);
  });

  it('keeps both hours of a journey as they are written, whatever the stages are, and makes no instant of them', () => everywhere(() => {
    const nowhere = [{ base: TOKYO, stages: [] }, { base: null, stages: [] }, null];
    for (const tripZones of [trips.west, trips.last, trips.east, ...nowhere]) for (const type of ['flight', 'transport', 'other']) {
      const out: BookingTimes = { created_from: 'paste', type, startsAt: '2031-05-14T15:00:00+00:00', endsAt: '2031-05-14T20:00:00+00:00', extraction: { type, startsAt: '2031-05-14T15:00', endsAt: '2031-05-14T20:00' }, timeZone: TOKYO, tripZones };
      const zone = tripZones ? TOKYO : null, as = (s: string, e: string) => ({ startsAt: `2031-05-14 ${s}`, endsAt: `2031-05-14 ${e}`, type });
      assert.deepEqual(reviewedTimes(out, as('15:30', '20:00'), zone), { ok: true, startsAt: '2031-05-14T15:30:00.000Z', endsAt: '2031-05-14T20:00:00.000Z', written: ['startsAt'] });
      assert.deepEqual(reviewedTimes(out, as('15:00', '20:30'), zone), { ok: true, startsAt: '2031-05-14T15:00:00.000Z', endsAt: '2031-05-14T20:30:00.000Z', written: ['endsAt'] });
      assert.deepEqual(reviewedTimes(out, as('15:30', '20:30'), zone), { ok: true, startsAt: '2031-05-14T15:30:00.000Z', endsAt: '2031-05-14T20:30:00.000Z', written: ['startsAt', 'endsAt'] });
      assert.equal(bookingDraftNote(out, zone, '2031-05-14 15:30', as('15:30', '20:30')), 'Times are as the booking has them. An hour you change is kept as you write it.');
      // Whatever the form says now: it was imported as one, or it is called one now.
      for (const [was, now] of [[type, 'activity'], ['activity', type]]) {
        const changed = reviewedTimes({ ...out, type: was, extraction: { ...out.extraction, type: was } }, { ...as('15:30', '20:30'), type: now }, zone);
        assert.deepEqual(changed.ok && changed.written, ['startsAt', 'endsAt'], `${was}, now ${now}`);
      }
    }
    // Anything else goes by the clocks of the trip, as before.
    const evening: BookingTimes = { created_from: 'paste', type: 'activity', startsAt: '2031-05-14T15:00:00+00:00', endsAt: '2031-05-14T20:00:00+00:00', extraction: { type: 'activity', startsAt: '2031-05-14T15:00', endsAt: '2031-05-14T20:00' }, timeZone: TOKYO, tripZones: trips.west };
    const draft = { startsAt: '2031-05-14 15:30', endsAt: '2031-05-14 20:00', type: 'activity' };
    assert.deepEqual(reviewedTimes(evening, draft, TOKYO), { ok: true, startsAt: '2031-05-14T06:30:00.000Z', endsAt: '2031-05-14T20:00:00.000Z' }, 'on the clock it began on or that of the next stage: the end stays as the confirmation has it');
    const later = reviewedTimes(evening, { ...draft, endsAt: '2031-05-14 20:30' }, TOKYO);
    assert.match(later.ok ? '' : later.error, /this ends in: it could be Tokyo time or Bangkok time\. Clear the end/);
    assert.deepEqual(reviewedTimes(evening, { ...draft, startsAt: '2031-05-14 09:00', endsAt: '2031-05-14 15:30' }, TOKYO), { ok: true, startsAt: '2031-05-14T00:00:00.000Z', endsAt: '2031-05-14T06:30:00.000Z' }, 'CONTROL: one clock for both');
  }));

  it('lets every hour of a train inside one stage be corrected, east and west of UTC, without clearing one', () => everywhere(() => {
    for (const zone of [BANGKOK, 'America/Los_Angeles']) for (const type of ['transport', 'flight', 'other']) {
      const train: BookingTimes = { created_from: 'paste', type, startsAt: '2031-05-10T10:00:00+00:00', endsAt: '2031-05-10T11:30:00+00:00', extraction: { type, startsAt: '2031-05-10T10:00', endsAt: '2031-05-10T11:30' }, timeZone: zone, tripZones: { base: zone, stages: [{ zone, from: Date.parse('2031-05-09T00:00:00Z'), to: Date.parse('2031-05-20T00:00:00Z') }] } };
      for (const [start, end] of [['10:15', '11:30'], ['10:00', '11:45'], ['10:15', '11:45'], ['12:00', '13:30'], ['08:00', '09:30']]) {
        const r = reviewedTimes(train, { startsAt: `2031-05-10 ${start}`, endsAt: `2031-05-10 ${end}`, type }, zone);
        assert.deepEqual(r.ok && [r.startsAt, r.endsAt], [`2031-05-10T${start}:00.000Z`, `2031-05-10T${end}:00.000Z`], `${zone} ${type} ${start} to ${end}: ${JSON.stringify(r)}`);
      }
      const backwards = reviewedTimes(train, { startsAt: '2031-05-10 10:00', endsAt: '2031-05-10 09:45', type }, zone); // it can arrive on another clock
      assert.deepEqual(backwards, { ok: true, startsAt: '2031-05-10T10:00:00.000Z', endsAt: '2031-05-10T09:45:00.000Z', written: ['endsAt'] });
    }
  }));

  it('does not compare the digits of two clocks: a flight can land at an earlier hour than it left', () => everywhere(() => {
    const LA = 'America/Los_Angeles';
    const trip: Zones = { base: TOKYO, stages: [{ zone: TOKYO, from: null, to: Date.parse('2031-05-10T08:00:00Z') }, { zone: LA, from: Date.parse('2031-05-10T18:00:00Z'), to: null }] };
    const flown = (from: string, to: string, type = 'flight', tripZones: BookingTimes['tripZones'] = trip): BookingTimes => ({ created_from: 'paste', type, startsAt: `${from.length > 10 ? `${from}:00` : `${from}T00:00:00`}+00:00`, endsAt: `${to.length > 10 ? `${to}:00` : `${to}T00:00:00`}+00:00`, extraction: { type, startsAt: from, endsAt: to }, timeZone: TOKYO, tripZones });
    const review = (b: BookingTimes, edit: Partial<Record<'startsAt' | 'endsAt', string>> = {}) => {
      const draft = { startsAt: bookingDraft(b, 'startsAt', TOKYO), endsAt: bookingDraft(b, 'endsAt', TOKYO), type: b.type, ...edit };
      const { ok, ...r } = reviewedTimes(b, draft, TOKYO);
      return { r: ok ? r : (r as { error: string }).error, note: bookingDraftNote(b, TOKYO, draft.startsAt, draft) };
    };
    const NOTES = / If you add this to the plan, its end is written in the notes there, because the plan cannot keep these two hours as start and end\.$/;
    const pacific = flown('2031-05-10T17:00', '2031-05-10T11:00');
    const [S1, E1] = ['2031-05-10T17:00:00.000Z', '2031-05-10T11:00:00.000Z'];
    assert.deepEqual(review(pacific).r, { startsAt: S1, endsAt: E1 }, 'nothing changed');
    assert.deepEqual(review(pacific, { startsAt: '2031-05-10 17:30' }).r, { startsAt: '2031-05-10T17:30:00.000Z', endsAt: E1, written: ['startsAt'] });
    assert.deepEqual(review(pacific, { endsAt: '2031-05-10 11:20' }).r, { startsAt: S1, endsAt: '2031-05-10T11:20:00.000Z', written: ['endsAt'] });
    assert.deepEqual(review(pacific, { startsAt: '2031-05-10 17:30', endsAt: '2031-05-10 11:20' }).r, { startsAt: '2031-05-10T17:30:00.000Z', endsAt: '2031-05-10T11:20:00.000Z', written: ['startsAt', 'endsAt'] });
    assert.match(review(pacific).note, NOTES);
    for (const zones of [trip, { base: null, stages: [] }, null]) assert.deepEqual(review(flown('2031-05-10T09:00', '2031-05-10T09:00', 'flight', zones)).r, { startsAt: '2031-05-10T09:00:00.000Z', endsAt: '2031-05-10T09:00:00.000Z' }, 'Paris to London');
    assert.doesNotMatch(review(flown('2031-05-10T09:00', '2031-05-10T09:00')).note, NOTES, 'the plan can hold two equal hours');
    assert.deepEqual(review(flown('2031-05-10T21:35', '2031-05-10T21:55'), { startsAt: '2031-05-10 22:00' }).r, { startsAt: '2031-05-10T22:00:00.000Z', endsAt: '2031-05-10T21:55:00.000Z', written: ['startsAt'] }, 'Madrid to Lisbon, delayed');
    assert.deepEqual(review(flown('2031-05-10T17:00', '2031-05-10')).r, { startsAt: S1, endsAt: '2031-05-10T00:00:00.000Z' }, 'an arrival that is only a date');
    // No two clocks are further apart than 26 hours.
    assert.equal(typeof review(pacific, { endsAt: '2031-05-09 15:00' }).r, 'object');
    assert.equal(review(pacific, { endsAt: '2031-05-09 14:59' }).r, 'The end is more than a day before the start. Check both dates.');
    // What stays in one place is on one clock, and two exact times say which is first.
    const dinner = { ...flown('2031-05-10T17:00', '2031-05-10T11:00', 'activity') };
    assert.equal(review(dinner).r, 'The end must be after the start.');
    const exact: BookingTimes = { ...pacific, startsAt: '2031-05-10T08:00:00+00:00', endsAt: '2031-05-10T18:00:00+00:00', extraction: { type: 'flight', startsAt: '2031-05-10T17:00+09:00', endsAt: '2031-05-10T11:00-07:00' } };
    assert.equal(review(exact, { endsAt: '2031-05-10 17:00' }).r, 'The end must be after the start.');
  }));

  it('reads a changed exact time of a journey in the zone that the form names, where it stays exact', () => everywhere(() => {
    const both: BookingTimes = { created_from: 'paste', type: 'flight', startsAt: '2031-05-10T03:00:00+00:00', endsAt: '2031-05-10T09:00:00+00:00', extraction: { type: 'flight', startsAt: '2031-05-10T10:00+07:00', endsAt: '2031-05-10T18:00+09:00' }, timeZone: BANGKOK, tripZones: { base: BANGKOK, stages: [{ zone: TOKYO, from: Date.parse('2031-05-10T09:00:00Z'), to: null }] } };
    const start = { ...both, endsAt: '2031-05-10T18:00:00+00:00', extraction: { ...both.extraction, endsAt: '2031-05-10T18:00' } }, end = { ...both, startsAt: '2031-05-10T08:00:00+00:00', extraction: { ...both.extraction, startsAt: '2031-05-10T08:00' } };
    const drafted = (b: BookingTimes, edit: object, zone: string | null = BANGKOK) => ({ startsAt: bookingDraft(b, 'startsAt', zone), endsAt: bookingDraft(b, 'endsAt', zone), type: 'flight', ...edit });
    const review = (b: BookingTimes, edit: object, zone: string | null = BANGKOK) => { const { ok: _, ...r } = reviewedTimes(b, drafted(b, edit, zone), zone); return r; };
    const note = (b: BookingTimes, zone: string | null = BANGKOK) => bookingDraftNote(b, zone, drafted(b, {}, zone).startsAt, drafted(b, {}, zone));
    assert.equal(drafted(both, {}).endsAt, '2031-05-10 16:00');
    assert.equal(note(both), 'Times are in Bangkok time.');
    const [S0, E0] = ['2031-05-10T03:00:00.000Z', '2031-05-10T09:00:00.000Z'];
    assert.deepEqual(review(both, { endsAt: '2031-05-10 16:30' }), { startsAt: S0, endsAt: '2031-05-10T09:30:00.000Z', exact: ['endsAt'] });
    assert.deepEqual(review(both, { startsAt: '2031-05-10 10:30' }), { startsAt: '2031-05-10T03:30:00.000Z', endsAt: E0, exact: ['startsAt'] });
    assert.deepEqual(review(both, { startsAt: '2031-05-10 10:30', endsAt: '2031-05-10 16:30' }), { startsAt: '2031-05-10T03:30:00.000Z', endsAt: '2031-05-10T09:30:00.000Z', exact: ['startsAt', 'endsAt'] });
    // One exact and one written: each is what it was.
    assert.equal(note(start), 'The start is in Bangkok time. The end is kept as it is written.');
    assert.deepEqual(review(start, { endsAt: '2031-05-10 18:30' }), { startsAt: S0, endsAt: '2031-05-10T18:30:00.000Z', written: ['endsAt'] });
    assert.deepEqual(review(start, { startsAt: '2031-05-10 10:30', endsAt: '2031-05-10 18:30' }), { startsAt: '2031-05-10T03:30:00.000Z', endsAt: '2031-05-10T18:30:00.000Z', written: ['endsAt'], exact: ['startsAt'] });
    assert.equal(note(end), 'The end is in Bangkok time. The start is kept as it is written.');
    assert.deepEqual(review(end, { startsAt: '2031-05-10 10:30', endsAt: '2031-05-10 17:30' }), { startsAt: '2031-05-10T10:30:00.000Z', endsAt: '2031-05-10T10:30:00.000Z', written: ['startsAt'], exact: ['endsAt'] });
    // Without a zone it is shown on the clock of the phone, and never read there.
    const nowhere = { ...both, timeZone: null, tripZones: { base: null, stages: [] } };
    assert.equal(note(nowhere, null), "Times are in your phone's time zone. We do not know the trip's time zone, so this cannot be changed here.");
    assert.deepEqual(review(nowhere, { endsAt: '2031-05-10 23:30' }, null), { error: "We do not know the trip's time zone, so a changed hour could be wrong by hours. Put the end back as it was, or clear it." });
    assert.deepEqual(review(nowhere, {}, null), { startsAt: S0, endsAt: E0 });
  }));

  it('does not guess an end that was reviewed beside a written start', () => everywhere(() => {
    const reviewed: BookingTimes = { ...flight, endsAt: '2031-05-10T18:00:00+00:00' };
    assert.equal(bookingTimeKind(reviewed, 'endsAt'), 'unsettled');
    assert.equal(bookingTimeText(reviewed, 'endsAt', HANOI), 'May 10, 06:00 PM', 'its digits');
    assert.equal(bookingTimeKind({ ...reviewed, startsAt: '2031-05-10T08:00:00Z' }, 'endsAt'), 'moment', 'both were reviewed');
    // An end whose own text has an offset is an instant, also when only the start is written.
    const mixed: BookingTimes = { ...flight, startsAt: '2031-05-10T08:00:00Z', endsAt: '2031-05-10T11:00:00Z', extraction: { startsAt: '2031-05-10T08:00', endsAt: '2031-05-10T18:00:00+07:00' } };
    assert.deepEqual(reviewedTimes(mixed, { startsAt: '2031-05-10 08:00', endsAt: '2031-05-10 19:00' }, HANOI), { ok: true, startsAt: '2031-05-10T08:00:00.000Z', endsAt: '2031-05-10T12:00:00.000Z' });
  }));

  it('says that an end typed beside a written start is written too, so that it keeps its timer', () => everywhere(() => {
    const zones = { base: BANGKOK, stages: [] };
    for (const type of ['activity', 'stay']) {
      const b: BookingTimes = { created_from: 'paste', type, startsAt: '2031-05-10T19:00:00+00:00', endsAt: '2031-05-10T21:00:00+00:00', extraction: { type, startsAt: '2031-05-10T19:00', endsAt: '2031-05-10T21:00' }, timeZone: BANGKOK, tripZones: zones };
      const review = (of: BookingTimes, startsAt: string, endsAt: string) => reviewedTimes(of, { startsAt, endsAt, type }, BANGKOK);
      const [S, E] = ['2031-05-10T19:00:00.000Z', '2031-05-10T22:00:00.000Z'];
      assert.deepEqual(review(b, '2031-05-10 19:00', '2031-05-10 22:00'), { ok: true, startsAt: S, endsAt: E, written: ['endsAt'] }, type);
      const dated = { ...b, startsAt: '2031-05-10T00:00:00+00:00', extraction: { type, startsAt: '2031-05-10', endsAt: '2031-05-10T21:00' } };
      assert.deepEqual(review(dated, '2031-05-10', '2031-05-10 22:00'), { ok: true, startsAt: '2031-05-10T00:00:00.000Z', endsAt: E, written: ['endsAt'] }, 'a start without an hour');
      // Nothing is said of what nobody typed, of an exact time, or to a server that would not know it.
      assert.deepEqual(review(b, '2031-05-10 19:00', '2031-05-10 21:00'), { ok: true, startsAt: S, endsAt: '2031-05-10T21:00:00.000Z' });
      assert.deepEqual(review(b, '2031-05-10 19:00', ''), { ok: true, startsAt: S, endsAt: null });
      assert.deepEqual(review(b, '2031-05-10 19:30', '2031-05-10 22:00'), { ok: true, startsAt: '2031-05-10T12:30:00.000Z', endsAt: '2031-05-10T15:00:00.000Z' });
      assert.deepEqual(review({ ...b, tripZones: undefined }, '2031-05-10 19:00', '2031-05-10 22:00'), { ok: true, startsAt: S, endsAt: E });
      // Without a start the end is an instant on the clock of the trip, and is shown again as it was typed.
      const alone: BookingTimes = { ...b, startsAt: null, extraction: { type, startsAt: null, endsAt: '2031-05-10T21:00' } };
      assert.deepEqual(review(alone, '', '2031-05-10 22:00'), { ok: true, startsAt: null, endsAt: '2031-05-10T15:00:00.000Z' });
      assert.equal(bookingDraft({ ...alone, endsAt: '2031-05-10T15:00:00.000Z' }, 'endsAt', BANGKOK), '2031-05-10 22:00');
    }
  }));

  it('sends an untouched time back exactly as it is stored', () => everywhere(() => {
    for (const b of [flight, stay, zoned, typed, gone]) for (const zone of [HANOI, null]) {
      const draft = { startsAt: bookingDraft(b, 'startsAt', zone), endsAt: bookingDraft(b, 'endsAt', zone) };
      assert.deepEqual(reviewedTimes(b, draft, zone), {
        ok: true, startsAt: new Date(b.startsAt!).toISOString(), endsAt: b.endsAt && new Date(b.endsAt).toISOString(),
      });
    }
    assert.equal(bookingDraft(flight, 'startsAt', HANOI), '2031-05-10 15:00');
    assert.equal(bookingDraft(stay, 'startsAt', HANOI), '2031-05-10');
  }));

  it('reads a changed start in the trip\'s zone, and then the end too', () => everywhere(() => {
    const r = reviewedTimes(flight, { startsAt: '2031-05-10 16:00', endsAt: '2031-05-10 17:30' }, HANOI);
    assert.deepEqual(r, { ok: true, startsAt: '2031-05-10T09:00:00.000Z', endsAt: '2031-05-10T10:30:00.000Z' });
    assert.match(bookingDraftNote(flight, HANOI), /A start you change is read in Ho Chi Minh time\./);
    assert.match(bookingDraftNote(flight, null), /We do not know the trip's time zone, so the hours cannot be changed here\.$/, 'an older server cannot keep an hour as it was written');
    // Only the end changed: it means what the start means.
    assert.deepEqual(reviewedTimes(flight, { startsAt: '2031-05-10 15:00', endsAt: '2031-05-10 18:00' }, HANOI),
      { ok: true, startsAt: '2031-05-10T15:00:00.000Z', endsAt: '2031-05-10T18:00:00.000Z' });
  }));

  it('takes a flight inside the only stage for one that lands nobody knows where', () => everywhere(() => {
    const dates = { dated: { from: S, to: E }, open: { from: S, to: null }, until: { from: null, to: E }, undated: { from: null, to: null } };
    for (const base of [null, TOKYO, BANGKOK]) for (const [name, when] of Object.entries(dates)) {
      const tripZones = { base, stages: [{ zone: BANGKOK, ...when }] };
      const out: BookingTimes = { created_from: 'paste', startsAt: '2031-05-13T09:00:00+00:00', endsAt: '2031-05-13T17:00:00+00:00', extraction: { startsAt: '2031-05-13T09:00', endsAt: '2031-05-13T17:00' }, timeZone: BANGKOK, tripZones };
      for (const type of ['flight', 'transport']) {
        for (const end of ['17:00', '18:00']) {
          const moved = reviewedTimes(out, { startsAt: '2031-05-13 10:00', endsAt: `2031-05-13 ${end}`, type }, BANGKOK);
          assert.deepEqual(moved.ok && [moved.startsAt, moved.endsAt, moved.written?.[0]], ['2031-05-13T10:00:00.000Z', `2031-05-13T${end}:00.000Z`, 'startsAt'], `${base} ${name}: both stay as they are written`);
        }
        const instant: BookingTimes = { ...out, startsAt: '2031-05-13T02:00:00+00:00', extraction: { startsAt: '2031-05-13T09:00+07:00', endsAt: '2031-05-13T17:00' } };
        const late = reviewedTimes(instant, { startsAt: bookingDraft(instant, 'startsAt', BANGKOK), endsAt: '2031-05-13 18:00', type }, BANGKOK);
        assert.deepEqual(late, { ok: true, startsAt: '2031-05-13T02:00:00.000Z', endsAt: '2031-05-13T18:00:00.000Z', written: ['endsAt'] }, `${base} ${name}: beside a start that is an instant it stays as it is written`);
      }
    }
  }));

  it('never turns an hour of a booking into an instant on the clock of the phone', () => everywhere((phone) => {
    const none = { base: null, stages: [] };
    for (const tripZones of [none, null]) {
      const b: BookingTimes = { ...flight, timeZone: tripZones ? null : undefined, tripZones };
      const review = (startsAt: string, endsAt: string, of = b, type = 'activity') => reviewedTimes(of, { startsAt, endsAt, type }, null);
      const name = `${phone} ${tripZones ? 'unknown' : 'unread'}`;
      assert.deepEqual(review('2031-05-10 16:00', '2031-05-10 17:30'), { ok: true, startsAt: '2031-05-10T16:00:00.000Z', endsAt: '2031-05-10T17:30:00.000Z', written: ['startsAt'] }, `${name}: the untouched end stays as it is written`);
      assert.deepEqual(review('2031-05-10 16:00', '2031-05-10 18:00'), { ok: true, startsAt: '2031-05-10T16:00:00.000Z', endsAt: '2031-05-10T18:00:00.000Z', written: ['startsAt', 'endsAt'] }, name);
      assert.deepEqual(review('', '2031-05-10 18:00'), { ok: true, startsAt: null, endsAt: '2031-05-10T18:00:00.000Z', written: ['endsAt'] }, name);
      assert.match(bookingDraftNote(b, null, '2031-05-10 16:00', { endsAt: '2031-05-10 17:30' }), /^Times are as the booking has them\. We do not know the trip's time zone, so an hour you change is kept as you write it\.$/, name);
      // Beside an instant neither can be said to be the other: it is refused, and the reason is given.
      const mixed: BookingTimes = { ...b, endsAt: '2031-05-10T10:30:00+00:00', extraction: { startsAt: '2031-05-10T15:00', endsAt: '2031-05-10T17:30+07:00' } };
      const end = bookingDraft(mixed, 'endsAt', null);
      const refused = review('2031-05-10 16:00', end, mixed);
      assert.match(refused.ok ? '' : refused.error, /^We do not know the trip's time zone, so a changed hour could be wrong by hours\. It cannot be kept as you write it either, because the end of this booking is an exact time\. Put the times back as they were, or clear the end\.$/, name);
      assert.match(bookingDraftNote(mixed, null, '2031-05-10 16:00', { endsAt: end }), /the hours cannot be changed here\.$/, name);
      assert.deepEqual(review('2031-05-10 16:00', '', mixed), { ok: true, startsAt: '2031-05-10T16:00:00.000Z', endsAt: null, written: ['startsAt'] }, `${name}: what the sentence offers helps`);
      for (const other of [zoned, typed]) assert.equal(review('2031-05-10 16:00', '', { ...other, timeZone: b.timeZone, tripZones }).ok, false, `${name}: it was an instant itself`);
      const noText = review('2031-05-10 16:00', '', { ...typed, startsAt: null, tripZones });
      assert.equal(noText.ok, false, `${name}: without a text nothing could say that it is written`);
    }
    // The start is read in a stage, the end lies after it, where no clock is known: it stays as it is written.
    const later = { base: null, stages: [tokyo] };
    const b: BookingTimes = { created_from: 'paste', startsAt: '2031-05-13T15:00:00+00:00', endsAt: '2031-05-15T20:00:00+00:00', extraction: { startsAt: '2031-05-13T15:00', endsAt: '2031-05-15T20:00' }, timeZone: TOKYO, tripZones: later };
    assert.deepEqual(reviewedTimes(b, { startsAt: '2031-05-13 12:00', endsAt: '2031-05-15 20:00', type: 'activity' }, TOKYO), { ok: true, startsAt: '2031-05-13T03:00:00.000Z', endsAt: '2031-05-15T20:00:00.000Z' }, phone);
    const changed = reviewedTimes(b, { startsAt: '2031-05-13 12:00', endsAt: '2031-05-15 21:00', type: 'activity' }, TOKYO);
    assert.match(changed.ok ? '' : changed.error, /Clear the end, then confirm|a changed end could be wrong by hours/, phone);
  }));

  it('never invents an hour and refuses what would come back as another one', () => everywhere(() => {
    assert.equal(reviewedTimes(stay, { startsAt: '2031-05-11', endsAt: '2031-05-12' }, HANOI).ok, false);
    assert.equal(reviewedTimes(flight, { startsAt: 'tomorrow', endsAt: '' }, HANOI).ok, false);
    assert.equal(reviewedTimes(flight, { startsAt: '2031-05-10 18:00', endsAt: '2031-05-10 17:30' }, HANOI).ok, false);
    // 22:00 in Hanoi is 15:00Z: exactly what the text's own 15:00 is stored as.
    assert.equal(reviewedTimes(flight, { startsAt: '2031-05-10 22:00', endsAt: '' }, HANOI).ok, false);
  }));

  it('shows the last free cancellation while it can still be near', () => everywhere(() => {
    const b = (text: string | null, stored: string): BookingTimes => ({ ...flight, cancellationDeadlineAt: stored, extraction: { ...flight.extraction, cancellationDeadlineAt: text } });
    const written = b('2031-05-08T18:00', '2031-05-08T18:00:00Z'); // 11:00Z in Hanoi
    assert.equal(showsDeadline(written, HANOI, Date.parse('2031-05-08T10:59:00Z')), true);
    assert.equal(showsDeadline(written, HANOI, Date.parse('2031-05-08T11:01:00Z')), false);
    assert.equal(showsDeadline(written, null, Date.parse('2031-05-08T11:01:00Z')), true, 'perhaps not over');
    assert.equal(showsDeadline(b('2031-05-08', '2031-05-08T00:00:00Z'), HANOI, Date.parse('2031-05-08T16:00:00Z')), true, 'the day itself');
    assert.equal(showsDeadline(b('2031-05-08T18:00', '2031-05-08T18:00:00Z'), HANOI, Date.parse('2031-05-01T00:00:00Z')), false);
    assert.equal(showsDeadline(flight, HANOI, 0), false);
    for (const now of ['2031-05-01T00:00:00Z', '2031-05-09T18:00:00Z']) assert.equal(showsDeadline(b('8 May, 6 pm', '2031-05-08T18:00:00Z'), HANOI, Date.parse(now)), true, 'a text that nobody can compare: the hour can be any, so it is not left out');
    const abroad = { ...written, tripZones: { base: HANOI, stages: [{ zone: LONDON, from: null, to: null }] } }; // it can be an hour in London: 17:00Z
    assert.equal(showsDeadline(abroad, HANOI, Date.parse('2031-05-08T16:59:00Z')), true, 'another clock of the trip can still be before it');
    assert.equal(showsDeadline({ ...written, tripZones: { base: HANOI, stages: [] } }, HANOI, Date.parse('2031-05-08T11:01:00Z')), false, 'CONTROL: every clock agrees');
  }));
});
