/**
 * The zone of a meetup when its trip's stages were never asked for: the real
 * reader of the trip answers 'off' without a login at hand. That once counted
 * as a trip without stages, and a stage in another zone was silently missed.
 */
import { readMeetupZone, readTripZones } from '../calendar.ts';
import { fetchTripStructure } from '../../features/trips/planning/tripDecisions.ts';

jest.mock('../../lib/supabase.ts', () => ({
  ...jest.requireActual('../../lib/supabase.ts'), isSupabaseConfigured: true,
}));
jest.mock('../messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => null,
}));

it("no login at hand while the stages are read: the zone is not known, rather than the trip's", async () => {
  expect(await fetchTripStructure('t1')).toEqual({ state: 'off' });
  const readers = async () => ({ getTrip: async () => ({ timezone: 'Asia/Tokyo' }), fetchTripStructure });
  const meetup = { tripId: 't1', startsAt: '2031-05-10T19:00:00+00:00' };
  expect(await readMeetupZone(meetup, (id) => readTripZones(id, readers))).toBeNull();
});
