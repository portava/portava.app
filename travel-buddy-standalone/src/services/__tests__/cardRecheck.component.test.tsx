/**
 * The questions behind the re-check of cards in view, and what stays in the phone's memory after an answer.
 *
 * Run with: pnpm test:component
 */
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useCommunityDiscovery, withdrawCommunityCards } from '../../hooks/useCommunityDiscovery.ts';
import { compassCardName, compassCardsStillShown, communityCardsStillShown, eventPostsStillShown, givenPlaceId, outputKindsStillShown } from '../cardRecheck.ts';
import { _setDiscoveryTokenSourceForTests, forgetWithdrawnPlaces, getCachedDiscoveryPlaces, getDiscoveryPlaces } from '../discovery.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';

const mockFetchOwned = jest.fn();
// NOTE: the transport of the questions.
jest.mock('../ownedApiRequest.ts', () => ({ fetchOwnedApi: (...args: unknown[]) => mockFetchOwned(...args) }));

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const signal = new AbortController().signal;
const owner = { ownerId: 'viewer', sessionId: 'one', isCurrent: () => true, invalidate: () => {} } as never;
const reply = (status: number, body: unknown) => mockFetchOwned.mockResolvedValue({ ok: status < 400, status, json: async () => body });

const realFetch = global.fetch;
const originalApiBase = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => {
  mockFetchOwned.mockReset();
  _resetDiscoveryViewerScopeForTests();
  setDiscoveryViewerFromSession('viewer');
  const payload = Buffer.from(JSON.stringify({ sub: 'viewer' })).toString('base64url');
  _setDiscoveryTokenSourceForTests(async () => `header.${payload}.signature`);
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
});
afterEach(() => {
  global.fetch = realFetch;
  _setDiscoveryTokenSourceForTests(null);
  if (originalApiBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalApiBase;
});

it('names only what the server can be asked about', () => {
  expect(givenPlaceId({ id: `db/${A}` })).toBe(A);
  expect(givenPlaceId({ id: A })).toBe(A);
  expect(givenPlaceId({ id: `db/${A}`, canonicalPlaceId: A })).toBeNull();
  expect(givenPlaceId({ id: 'node/7' })).toBeNull();
  expect(compassCardName({ type: 'place', id: `place:${A}` })).toBe(`place/place:${A}`);
  expect(compassCardName({ type: 'hidden_gem', id: `gem:${A}` })).toBe(`hidden_gem/gem:${A}`);
  expect(compassCardName({ type: 'event', id: A })).toBe(`event/${A}`);
  for (const pick of [{ type: 'place', id: A }, { type: 'trip', id: A }, { type: 'event', id: 'next' }]) expect(compassCardName(pick)).toBeNull();
});

it('asks for the ids of the cards and reads the names that may stay', async () => {
  reply(200, { city: 'Đà Nẵng', still: [B] });
  await expect(communityCardsStillShown('Đà Nẵng', [A, B], signal)).resolves.toEqual(new Set([B]));
  const community = new URL(mockFetchOwned.mock.calls[0][0], 'http://api.test');
  expect([community.pathname, community.searchParams.get('city'), community.searchParams.get('ids')]).toEqual(['/api/discovery/community', 'Đà Nẵng', `${A},${B}`]);

  reply(200, { section: 'for_you', still: [] });
  await expect(compassCardsStillShown('for_you', [`event/${A}`], owner, signal)).resolves.toEqual(new Set());
  expect(mockFetchOwned.mock.calls[1][0]).toBe(`/api/compass/feed/section/for_you?check=${encodeURIComponent(`event/${A}`)}`);
});

it('asks each strip at its own list, and sends the town only where the server reads by town', async () => {
  reply(200, { still: [A] });
  await expect(eventPostsStillShown([A, B], signal)).resolves.toEqual(new Set([A]));
  await expect(outputKindsStillShown('trails', 'X', [A], signal)).resolves.toEqual(new Set([A]));
  await expect(outputKindsStillShown('emerging_discoveries', 'X', [A], signal)).resolves.toEqual(new Set([A]));
  expect(mockFetchOwned.mock.calls.map(([url]) => decodeURIComponent(url))).toEqual([
    `/api/discovery/feed?ids=${A},${B}`, `/api/v1/discovery/recommendations/trails?ids=${A}`,
    `/api/v1/discovery/recommendations/emerging_discoveries?destination=X&ids=${A}`,
  ]);
});

it.each([
  ['a failure of the server', 503, { error: 'degraded_unavailable' }],
  ['the whole list, from a server that does not know the question', 200, { items: [], sections: [], compassEnabled: true, city: 'X', total: 0 }],
  ['an answer in no known form', 200, null],
])('takes %s for no answer', async (_what, status, body) => {
  reply(status, body);
  await expect(communityCardsStillShown('X', [A], signal)).resolves.toBeNull();
  await expect(eventPostsStillShown([A], signal)).resolves.toBeNull();
  await expect(outputKindsStillShown('trails', null, [A], signal)).resolves.toBeNull();
  await expect(compassCardsStillShown('for_you', [`event/${A}`], owner, signal)).resolves.toBeNull();
});

it.each([[401, {}], [403, {}], [200, { section: null, fallback: true, compassEnabled: false }]])(
  'tells that Compass is closed for this account (%s)', async (status, body) => {
    reply(status, body);
    await expect(compassCardsStillShown('for_you', [`event/${A}`], owner, signal)).resolves.toBe('closed');
  });

it('does not paint a withdrawn place again from memory', async () => {
  const place = (id: string) => ({ id: `db/${id}`, name: id, category: 'food', tags: [] });
  global.fetch = jest.fn(async () => new Response(JSON.stringify({ places: [place(A), place(B)], total: 2, destination: 'X', cached: false }), { status: 200 })) as never;
  await getDiscoveryPlaces('X', 'food', { radiusKm: 25, openNow: false, minRating: null, sortBy: null }, 1);
  const cached = () => getCachedDiscoveryPlaces('X', 'food', 25, 1, null, { openNow: false });
  expect(cached()?.places.map(({ id }) => id)).toEqual([`db/${A}`, `db/${B}`]);
  forgetWithdrawnPlaces(new Set([A]));
  expect(cached()).toMatchObject({ places: [{ id: `db/${B}` }], total: 1 });
});

it('takes a withdrawn gem from the page, the map pins and memory, and nothing else', async () => {
  const item = (id: string, placeType: string) => ({ id, name: id, city: 'Y', placeType, category: 'food', submittedBy: null, savedCount: 0, createdAt: '2026-10-16T00:00:00.000Z' });
  global.fetch = jest.fn(async () => new Response(JSON.stringify({ items: [item(A, 'hidden_gem'), item(B, 'traveler_pick')], city: 'Y', total: 2 }), {
    status: 200, headers: { 'Cache-Control': 'private, max-age=60' } })) as never;
  const first = await renderHook(() => useCommunityDiscovery('Y'));
  await waitFor(() => expect(first.result.current.gems).toHaveLength(1));
  const picks = first.result.current.picks[0];
  await act(async () => { withdrawCommunityCards(new Set([A])); });
  for (const hook of [first, await renderHook(() => useCommunityDiscovery('Y'))]) {
    expect(hook.result.current.gems).toEqual([]);
    expect(hook.result.current.picks[0]).toBe(picks);
    expect(hook.result.current.places.map(({ id }) => id)).toEqual([`comm/${B}`]);
  }
  expect(global.fetch).toHaveBeenCalledTimes(1);
});
