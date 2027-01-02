/**
 * getTrip / getTripMemberRole — a read that failed is not "no trip" and not
 * "not a member" (census-trips §79).
 *
 * supabase-js RESOLVES `{ data: null, error }` on a failure. getTrip answered
 * `null` for both, and the trip screen renders `null` as "Trip not found —
 * this trip may have been deleted or you may not have access to it", while
 * its honest "Couldn't load this trip / Try again" branch (useTrip's `error`)
 * could never be reached because getTrip never threw. getTripMemberRole did
 * the same to a co-host: an outage read as "not a member", and the edit screen
 * then told a co-host they could not manage the trip.
 *
 * Run with: pnpm --dir travel-buddy-standalone run test:component
 */

type Reply = { data: unknown; error: unknown };
let mockReply: Reply = { data: null, error: null };
let mockSessionUser: string | null = 'u1';

function mockBuilder() {
  const b: any = {
    select: () => b,
    eq: () => b,
    // `.single()` reports "no row" as an error (PGRST116); `.maybeSingle()`
    // reports it as data: null. The fake answers each the way PostgREST does,
    // so the implementation may use either.
    single: async () =>
      mockReply.data === null && mockReply.error === null
        ? { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } }
        : mockReply,
    maybeSingle: async () => mockReply,
  };
  return b;
}

// NOTE: intentional stub — the database answer is the thing under test.
jest.mock('../../lib/supabase', () => ({
  isSupabaseConfigured: true,
  authedClient: () => null,
  supabase: {
    from: () => mockBuilder(),
    auth: {
      getSession: async () => ({ data: { session: mockSessionUser ? { user: { id: mockSessionUser } } : null } }),
    },
  },
}));

import { fetchTripPrivatePreview, getTrip, getTripMemberRole, TripsReadUnavailableError } from '../trips.ts';

const ROW = {
  id: 't1', owner_id: 'u1', title: 'Lisbon', destination_city: 'Lisbon', destination_country: 'PT',
  neighborhoods: [], start_date: '2026-11-01', end_date: '2026-11-05', status: 'planning',
  visibility: 'private', open_to_meet: false, progress: 0,
};

describe('getTrip', () => {
  it('returns the trip when the read answers with a row', async () => {
    mockReply = { data: ROW, error: null };
    const t = await getTrip('t1');
    expect(t?.id).toBe('t1');
    expect(t?.destinationCity).toBe('Lisbon');
  });

  it('returns null when the read answers with NO row (absent or not visible)', async () => {
    mockReply = { data: null, error: null };
    await expect(getTrip('t1')).resolves.toBeNull();
  });

  it('THROWS TripsReadUnavailableError when the read failed — never "not found"', async () => {
    mockReply = { data: null, error: { code: '08006', message: 'connection failure' } };
    await expect(getTrip('t1')).rejects.toBeInstanceOf(TripsReadUnavailableError);
  });
});

describe('getTripMemberRole', () => {
  beforeEach(() => { mockSessionUser = 'u1'; });

  it('returns the role when the read answers with a row', async () => {
    mockReply = { data: { role: 'co_host' }, error: null };
    await expect(getTripMemberRole('t1')).resolves.toBe('co_host');
  });

  it('returns null when the read answers with no row (not a member)', async () => {
    mockReply = { data: null, error: null };
    await expect(getTripMemberRole('t1')).resolves.toBeNull();
  });

  it('returns null when signed out', async () => {
    mockSessionUser = null;
    await expect(getTripMemberRole('t1')).resolves.toBeNull();
  });

  it('THROWS when the read failed — an outage is not "not a member"', async () => {
    mockReply = { data: null, error: { code: '08006', message: 'connection failure' } };
    await expect(getTripMemberRole('t1')).rejects.toBeInstanceOf(TripsReadUnavailableError);
  });
});

describe('fetchTripPrivatePreview', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });
  const answer = (status: number, body: unknown) => { global.fetch = jest.fn(async () => ({ ok: status < 400, status, json: async () => body })) as any; };
  // What GET /api/trips/:id answers (artifacts/api-server/src/test/tripPrivacy.test.ts pins it).
  const open = {
    id: 't1', title: 'Lisbon', destinationCity: 'Lisbon', destinationCountry: 'Portugal', startDate: '2026-12-20', endDate: null, coverUrl: 'https://x/c.jpg',
    coverMediaType: 'image', openToMeet: true, allowJoinRequests: true, isPrivate: true, visitorView: true, ownerId: 'u2', ownerHandle: 'mai', ownerDisplayName: null, myJoinRequestStatus: null,
  };

  it('closes join requests and meetups for terminal trip states', async () => {
    for (const status of ['completed', 'cancelled', 'archived']) {
      answer(200, { ...open, status, allowJoinRequests: true, openToMeet: true });
      expect((await fetchTripPrivatePreview('t1'))?.visitor).toMatchObject({
        closed: true, openToMeet: false, allowJoinRequests: false,
      });
    }
  });
  it('an open trip is not private, although the server still marks it so for older apps', async () => {
    answer(200, open);
    expect(await fetchTripPrivatePreview('t1')).toEqual({
      isPrivate: false, id: 't1', title: 'Lisbon', coverImageUrl: 'https://x/c.jpg', ownerId: 'u2', ownerHandle: 'mai', ownerDisplayName: null, myJoinRequestStatus: null,
      visitor: { destination: 'Lisbon, Portugal', startDate: '2026-12-20', endDate: null, openToMeet: true, allowJoinRequests: true },
    });
  });

  it('a private trip stays private, and 404 is "no such trip"', async () => {
    answer(200, { locked: true, tripId: 't1', reason: 'TRIP_PRIVACY_NOT_VISIBLE' });
    const locked = await fetchTripPrivatePreview('t1');
    expect([locked?.isPrivate, locked?.visitor, locked?.title]).toEqual([true, undefined, null]);
    answer(404, { error: 'not_found' });
    expect(await fetchTripPrivatePreview('t1')).toBeNull();
  });

  it('any other answer, an unreadable one, and no answer throw', async () => {
    for (const [status, body] of [[503, {}], [403, {}], [200, null]] as const) {
      answer(status, body);
      await expect(fetchTripPrivatePreview('t1')).rejects.toBeInstanceOf(TripsReadUnavailableError);
    }
    global.fetch = jest.fn(async () => { throw new Error('offline'); }) as any;
    await expect(fetchTripPrivatePreview('t1')).rejects.toThrow('offline');
  });
});
