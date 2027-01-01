/** The headline of a booking may never promise more than its status does. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { bookingMoment } from '../bookingMoment.ts';

const TODAY = '2027-01-03';
const booking = (over: Partial<Parameters<typeof bookingMoment>[0]> = {}): Parameters<typeof bookingMoment>[0] =>
  ({ status: 'confirmed', bookingDate: '2027-01-05', startTime: '10:00', meetingPlace: 'West exit', quoteVersion: null, quoteRetired: false, buddyAccepted: false, ...over }) as Parameters<typeof bookingMoment>[0];

test('an open request says that nothing is booked yet', () => {
  for (const status of ['pending', 'requested'] as const) {
    const moment = bookingMoment(booking({ status: status as any }), 'traveler', TODAY);
    assert.equal(moment.tone, 'wait');
    assert.match(moment.next, /Nothing is booked until they accept/);
  }
});

test('an accepted offer waits for the traveller, and is not called booked', () => {
  const facts = booking({ status: 'pending', quoteVersion: 1, buddyAccepted: true });
  assert.deepEqual([bookingMoment(facts, 'traveler', TODAY).tone, bookingMoment(facts, 'buddy', TODAY).tone], ['ask', 'wait']);
  assert.match(bookingMoment(facts, 'traveler', TODAY).next, /It is not booked yet/);
  assert.match(bookingMoment(facts, 'traveler', TODAY, true).next, /Confirm it with the plan/);
});

test('an offer that changed asks for a fresh review before anything else', () => {
  assert.equal(bookingMoment(booking({ status: 'pending', quoteVersion: 1, buddyAccepted: true, quoteRetired: true }), 'traveler', TODAY).headline, 'Offer changed');
});

test('a confirmed booking is today only on its day, and names the agreed place and hour', () => {
  assert.equal(bookingMoment(booking(), 'traveler', TODAY).tone, 'ahead');
  assert.equal(bookingMoment(booking({ bookingDate: TODAY }), 'traveler', TODAY).tone, 'today');
  assert.match(bookingMoment(booking(), 'traveler', TODAY).next, /West exit at 10:00/);
  assert.match(bookingMoment(booking({ meetingPlace: null as any }), 'traveler', TODAY).next, /Agree on a public meeting place/);
});

test('each side reads who cancelled, and an unknown status promises nothing', () => {
  assert.match(bookingMoment(booking({ status: 'cancelled_by_traveler' as any }), 'traveler', TODAY).next, /You cancelled/);
  assert.match(bookingMoment(booking({ status: 'cancelled_by_traveler' as any }), 'buddy', TODAY).next, /by your traveler/);
  assert.match(bookingMoment(booking({ status: 'cancelled_by_buddy' as any }), 'traveler', TODAY).next, /by your Buddy/);
  assert.equal(bookingMoment(booking({ status: 'a_status_from_later' as any }), 'traveler', TODAY).tone, 'held');
});

test('no words of the pass speak of money', () => {
  for (const status of ['pending', 'confirmed', 'in_progress', 'completed_pending_traveler_confirmation', 'completed', 'cancelled', 'cancelled_by_traveler', 'cancelled_by_buddy', 'declined', 'expired', 'disputed', 'no_show_pending']) {
    for (const party of ['traveler', 'buddy', null] as const) {
      const { headline, next } = bookingMoment(booking({ status: status as any }), party as any, TODAY);
      assert.doesNotMatch(`${headline} ${next}`, /refund|charged|paid|\$|USD/i);
    }
  }
});
