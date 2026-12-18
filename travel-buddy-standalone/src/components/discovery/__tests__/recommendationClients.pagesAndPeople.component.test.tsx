/**
 * Category pages, traveler cards and relationship changes.
 *
 *   - a place repeated by the next page stays one card, with one exposure;
 *   - traveler cards hand their own served exposure to the trip picker;
 *   - an unfollow retires Discovery answers that were cached or in flight: the
 *     server shows a private submitter's avatar only to their followers.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { _resetDiscoveryViewerScopeForTests, currentDiscoveryScope, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

const mockPages = jest.fn();
const mockCommunity = jest.fn();
// NOTE: intentionally exhaustive — each read is the controlled boundary.
jest.mock('../../../services/discovery', () => ({
  getDiscoveryPlaces: (...args: unknown[]) => mockPages(...args), getCachedDiscoveryPlaces: () => null,
  getCommunityPlaces: (...args: unknown[]) => mockCommunity(...args), getPlaceLiveStatusCached: jest.fn(async () => null),
  saveCommunityPlace: jest.fn(), reportCommunityPlace: jest.fn(),
}));
// NOTE: intentional stub — popular cities are not under test.
jest.mock('../../../hooks/usePopularCities', () => ({ usePopularCities: () => ({ places: [], loading: false }) }));
// NOTE: the card prints its place and exposure.
jest.mock('../PlaceCard', () => ({ __esModule: true, default: ({ place }: any) => require('react').createElement(
  require('react-native').Text, null, `${place.name}:${place.recommendationId}`) }));
// NOTE: not under test.
jest.mock('../PlaceSkeleton', () => ({ PlaceSkeletonList: () => null }));
// NOTE: not under test.
jest.mock('../../selectors/GlobalPlacePicker', () => ({ POPULAR: [], GlobalPlacePicker: () => null }));
const mockOpen = jest.fn();
// NOTE: exhaustive on purpose — what the card hands the picker is the observation.
jest.mock('../../PlanPickerController.tsx', () => ({ usePlanPicker: () => ({ open: mockOpen, isAdded: () => false }) }));
// NOTE: not under test.
jest.mock('../../../hooks/useHighlightRingState.ts', () => ({ useHighlightRingState: () => null }));
// NOTE: not under test.
jest.mock('../../HighlightRing.tsx', () => ({ HighlightRing: ({ children }: any) => children ?? null }));
// NOTE: not under test.
jest.mock('../../HighlightViewer.tsx', () => ({ HighlightViewer: () => null }));
// NOTE: not under test.
jest.mock('../../DiscoveryShareSheet.tsx', () => ({ DiscoveryShareSheet: () => null }));
// NOTE: not under test.
jest.mock('../../AddToEventSheet.tsx', () => ({ AddToEventSheet: () => null }));
// NOTE: the real client is native; follows.ts reads only isSupabaseConfigured here.
jest.mock('../../../lib/supabase.ts', () => ({ isSupabaseConfigured: true, supabase: { auth: {
  onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } } }));
const mockJwt = (id: string) => 'e30.' + btoa(JSON.stringify({ sub: id })) + '.synthetic';
// NOTE: exhaustive on purpose — a token for the signed-in traveler.
jest.mock('../../../services/apiToken.ts', () => ({ freshToken: async () => mockJwt('traveler-a') }));

import { DiscoveryCategoryTab } from '../DiscoveryCategoryTab.tsx';
import { HiddenGemCard, TravelerPickCard } from '../../DiscoveryWall.tsx';
import { useCommunityDiscovery } from '../../../hooks/useCommunityDiscovery.ts';
import { unfollowUser } from '../../../services/follows.ts';

const realFetch = global.fetch, realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => {
  jest.clearAllMocks();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.lab.test';
  _resetDiscoveryViewerScopeForTests();
  setDiscoveryViewerFromSession('traveler-a');
});
afterEach(() => {
  global.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});

const row = (id: string, recommendationId: string) => ({
  id, name: id, recommendationId, category: 'food', type: null, description: null, distanceKm: null, lat: null, lng: null, tags: [],
  address: null, website: null, phone: null, openingHours: null, rating: null, isOpenNow: null,
});
it('a place repeated by the next page stays one card with the exposure it was first shown under', async () => {
  const answer = (...places: unknown[]) => ({ ok: true, data: { places, total: 4, destination: 'Cebu', cached: false } });
  mockPages.mockResolvedValueOnce(answer(row('one', 'p1'), row('two', 'p1')))
    .mockResolvedValueOnce(answer(row('two', 'p2'), row('three', 'p2')));
  const view = await render(<DiscoveryCategoryTab category="food" destination="Cebu" onSelectPlace={jest.fn()} onAddToPlan={jest.fn()} />);
  await screen.findByText('two:p1');
  await act(async () => { void fireEvent(screen.getByTestId('main-scroll'), 'onEndReached'); });
  expect(screen.getByText('three:p2')).toBeTruthy();
  expect(screen.queryAllByText(/^two:/).map(node => node.props.children)).toEqual(['two:p1']);
  await view.unmount();
});

const token = 'T'.repeat(22);
const author = { id: 'author', name: 'C', displayName: 'C', handle: 'c', avatarUrl: null };
const shared = { city: 'Cebu', source: 'traveler', status: 'provisional', verified: false, lat: null, lng: null, rating: null };
it.each([
  ['traveler pick', 'Add to Plan', (stamp: object) => <TravelerPickCard pick={{ ...shared, ...stamp, id: 'card', user: author, place: 'Card', note: '', tag: 'food', timeAgo: 'now' } as any} />],
  ['hidden gem', 'Trip', (stamp: object) => <HiddenGemCard gem={{ ...shared, ...stamp, id: 'card', name: 'Card', category: 'hidden_gem', neighborhood: '', blurb: '', savedCount: 0 } as any} />],
])('a %s added to a trip carries its own exposure, or claims none', async (_name, label, card) => {
  const view = await render(card({ recommendationId: token }));
  await fireEvent.press(screen.getByText(label));
  expect(mockOpen).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'card', rankSurface: 'discovery', rankRecommendationId: token }));
  await view.rerender(card({}));
  await fireEvent.press(screen.getByText(label));
  expect(mockOpen.mock.calls.at(-1)![0].rankSurface ?? null).toBeNull();
  await view.unmount();
});

describe('unfollowing a submitter', () => {
  const gem = (avatarUrl: string | null) => ({ ok: true, scope: currentDiscoveryScope(), data: { city: 'Cebu', total: 1, items: [{
    ...shared, id: 'gem', name: 'Gem', placeType: 'hidden_gem', category: 'hidden_gem', submittedBy: { ...author, avatarUrl },
    savedCount: 0, createdAt: new Date().toISOString() }] } });
  const reply = (status: number) => { global.fetch = jest.fn(async () => ({ ok: status < 300, status,
    json: async () => ({ following: false, userId: 'author' }) })) as unknown as typeof fetch; };
  const avatar = (state: ReturnType<typeof useCommunityDiscovery>) => state.gems[0]?.submittedBy?.avatarUrl;

  it('discards the answer that was in flight and asks again', async () => {
    const before: Array<(value: unknown) => void> = [];
    mockCommunity.mockImplementationOnce(() => new Promise(resolve => before.push(resolve)));
    const followed = gem('https://img.test/private.jpg');
    const hook = await renderHook(() => useCommunityDiscovery('InFlightCity', null));
    mockCommunity.mockImplementation(async () => gem(null));
    reply(200);
    await act(async () => { await unfollowUser('author'); });
    await act(async () => before[0]!(followed));
    expect(avatar(hook.result.current)).not.toBe('https://img.test/private.jpg');
    expect(mockCommunity).toHaveBeenCalledTimes(2);
    await hook.unmount();
  });

  it('does not repaint the follower-only answer from the cache', async () => {
    mockCommunity.mockImplementation(async () => gem('https://img.test/private.jpg'));
    const first = await renderHook(() => useCommunityDiscovery('CachedCity', null));
    expect(avatar(first.result.current)).toBe('https://img.test/private.jpg');
    await first.unmount();
    reply(200);
    await act(async () => { await unfollowUser('author'); });
    mockCommunity.mockImplementation(() => new Promise(() => {}));
    const second = await renderHook(() => useCommunityDiscovery('CachedCity', null));
    expect(second.result.current.gems).toEqual([]);
    await second.unmount();
  });

  it('control: a refused unfollow leaves the answers alone', async () => {
    const before = currentDiscoveryScope();
    reply(500);
    await unfollowUser('author');
    expect(currentDiscoveryScope()).toEqual(before);
  });
});
