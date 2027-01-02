/**
 * What a person can do on a gem in the Gems feed, and where its areas look.
 *
 * "Follow" did nothing, "Share" only counted a share that never happened, and "This City" and "My Trip" asked the
 * server without a city or a trip, which it refuses: they always said "Couldn't load gems".
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';

const mockFollow = jest.fn(), mockUnfollow = jest.fn(), mockShare = jest.fn(), mockRecord = jest.fn(), mockFeed = jest.fn();
let mockTrips: { data: unknown[]; loading: boolean; error: string | null; reload: jest.Mock };

// NOTE: intentional exhaustive stub — insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
// NOTE: intentional exhaustive stub — the viewer is not under test.
jest.mock('../../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'viewer-1', isAuthed: true }) }));
// NOTE: the login comes through the production observer, over an in-memory SDK.
jest.mock('../../../lib/supabase.ts',()=>{const listeners=new Set();return {isSupabaseConfigured:true,supabase:{auth:{listeners,onAuthStateChange:(cb:unknown)=>{listeners.add(cb);return {data:{subscription:{unsubscribe:()=>listeners.delete(cb)}}};}}}};});
// NOTE: intentional exhaustive stub — the scrim is decoration only.
jest.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
// NOTE: intentional exhaustive stub — no layover session is under test.
jest.mock('../../../hooks/useBottomInset.ts', () => ({ useLayoverAwareBottomInset: () => 0 }));
// NOTE: intentional exhaustive stub — the feed answers what each test sets, and writes down what it is asked for.
jest.mock('../../../hooks/useGemsFeed.ts', () => ({ useGemsFeed: (options: unknown) => mockFeed(options) }));
// NOTE: intentional exhaustive stub — the trips each test sets.
jest.mock('../../../hooks/useBackend.ts', () => ({ useMyTrips: () => mockTrips }));
// NOTE: intentional exhaustive stub — saving has its own suite.
jest.mock('../../../hooks/useMediaSave.ts', () => ({ useMediaSave: () => ({ seed: jest.fn(), isSaved: () => false, setSaved: jest.fn() }) }));
jest.mock('../../../services/follows.ts', () => ({
  ...jest.requireActual('../../../services/follows.ts'),
  followUser: (id: string) => mockFollow(id), unfollowUser: (id: string) => mockUnfollow(id),
}));
jest.mock('../../../services/hiddenGems.ts', () => ({ ...jest.requireActual('../../../services/hiddenGems.ts'), shareGemToTelegraph: (gem: string, thread: string) => mockShare(gem, thread) }));
jest.mock('../../../services/mediaInteractions.ts', () => ({ ...jest.requireActual('../../../services/mediaInteractions.ts'), recordMediaShare: (...args: unknown[]) => mockRecord(...args) }));
jest.mock('../../../services/messaging.ts', () => ({
  ...jest.requireActual('../../../services/messaging.ts'),
  getMyThreads: jest.fn(async () => ({ ok: true, data: { threads: [{ id: 'chat-1', title: 'Our chat', threadType: 'trip', otherMembers: [], archivedAt: null }] } })),
}));
// NOTE: intentional exhaustive stubs — not under test here.
jest.mock('../../stamps/StampButton.tsx', () => ({ StampButton: () => null }));
// NOTE: intentional exhaustive stub — not under test here.
jest.mock('../../PlaceQuickActions.tsx', () => ({ PlaceQuickActions: () => null }));
// NOTE: intentional exhaustive stub — not under test here.
jest.mock('../../SaveToCollectionSheet.tsx', () => ({ SaveToCollectionSheet: () => null }));
// NOTE: intentional exhaustive stub — not under test here.
jest.mock('../MediaCommentSheet.tsx', () => ({ MediaCommentSheet: () => null }));
// NOTE: intentional exhaustive stub — not under test here.
jest.mock('../MediaMoreMenu.tsx', () => ({ MediaMoreMenu: () => null }));
// NOTE: intentional exhaustive stub — not under test here.
jest.mock('../WhyThisSheet.tsx', () => ({ WhyThisSheet: () => null }));

import { ResolvedLocationContext } from '../../../context/locationContextValue.ts';
import { tripForGems } from '../../../hooks/useGemsArea.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { GemsFeed } from '../GemsFeed.tsx';

const gem = {
  id: 'media-1', sourceType: 'gem', gemId: 'gem-1', caption: null, tags: [], createdAt: '2026-10-01T00:00:00Z',
  creator: { id: 'ana', username: 'ana', displayName: 'Ana', avatarUrl: null, isPrivate: false, isVerified: false, followersCount: null, followingCount: null, bio: null },
  media: [], stats: { viewCount: 0, likeCount: 0, saveCount: 0, commentCount: 0 },
  location: { name: 'The back stairs', city: 'Lisbon', country: 'Portugal', canonicalPlaceId: null, placeType: 'views', isVerified: false, lat: null, lng: null },
  viewerState: { hasLiked: false, hasSaved: false, isFollowingCreator: false, hasFollowRequestPending: false },
};
const feed = (items: unknown[]) => ({ items, loading: false, loadingMore: false, error: null, errorKind: null, hasMore: false, manual: false, refresh: jest.fn(), loadMore: jest.fn() });
const trip = (id: string, startDate: string | null, endDate: string | null, more: object = {}) => ({ id, destinationCity: 'Porto', startDate, endDate, status: 'planning' as const, timezone: 'UTC', ...more });
const asked = () => mockFeed.mock.calls.at(-1)![0] as { areaMode: string; city: string | null; tripId: string | null };
const inCity = (city: string) => ({ place: { city }, coords: null, source: 'home', freshness: 'stale' }) as never;
const show = async (city = 'Lisbon') => { await render(<ResolvedLocationContext.Provider value={inCity(city)}><GemsFeed /></ResolvedLocationContext.Provider>); };

let alert: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  setDiscoveryViewerFromSession('viewer-1'); seedObservedOwnerSession('viewer-1', 'session-1');
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockFeed.mockReturnValue(feed([gem]));
  mockTrips = { data: [], loading: false, error: null, reload: jest.fn() };
  mockRecord.mockResolvedValue({ ok: true });
});
afterEach(() => { alert.mockRestore(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });
const said = () => alert.mock.calls.map((call) => call[0]);

it('"Follow" follows, says so on the button, and takes it back', async () => {
  mockFollow.mockResolvedValue({ ok: true, data: { following: true } });
  mockUnfollow.mockResolvedValue({ ok: true, data: { following: false } });
  await show();
  await fireEvent.press(screen.getByLabelText('Follow Ana'));
  expect(mockFollow).toHaveBeenCalledWith('ana');
  await fireEvent.press(await screen.findByLabelText('Unfollow Ana'));
  expect(mockUnfollow).toHaveBeenCalledWith('ana');
  expect(await screen.findByLabelText('Follow Ana')).toBeTruthy();
  expect(said()).toEqual([]);
});

it('a private account is asked, and a refused follow is said', async () => {
  mockFollow.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network_unreachable' });
  await show();
  await fireEvent.press(screen.getByLabelText('Follow Ana'));
  await waitFor(() => expect(said()).toEqual(['Could not follow this traveler']));
  mockFollow.mockResolvedValueOnce({ ok: true, data: { following: false, friendRequest: true, status: 'outgoing_pending' } });
  await fireEvent.press(screen.getByLabelText('Follow Ana'));
  expect(await screen.findByLabelText('Requested Ana')).toBeTruthy();
  expect(said().at(-1)).toBe('Friend request sent');
});

it('"Share" sends the gem to a chat and counts it only once it is there', async () => {
  mockShare.mockRejectedValueOnce(new Error('refused'));
  await show();
  await fireEvent.press(screen.getByLabelText('Share'));
  expect(mockRecord).not.toHaveBeenCalled();
  await fireEvent.press(await screen.findByText('Our chat'));
  await waitFor(() => expect(said()).toEqual(['Could not share this gem']));
  expect(mockRecord).not.toHaveBeenCalled();
  mockShare.mockResolvedValueOnce({ ok: true });
  await fireEvent.press(screen.getByLabelText('Share'));
  await fireEvent.press(await screen.findByText('Our chat'));
  await waitFor(() => expect(said().at(-1)).toBe('Shared'));
  expect(mockShare).toHaveBeenLastCalledWith('gem-1', 'chat-1');
  expect(mockRecord).toHaveBeenCalledWith('media-1', 'telegraph');
});

it('the person who found the gem can be opened', async () => {
  await show();
  await fireEvent.press(screen.getByLabelText('Open the profile of Ana'));
  expect(router.push).toHaveBeenCalledWith('/u/ana');
});

it('"This City" asks for the city the person is in', async () => {
  await show('Lisbon');
  expect(asked()).toMatchObject({ areaMode: 'all', city: null, tripId: null });
  await fireEvent.press(screen.getByLabelText('This City'));
  expect(asked()).toMatchObject({ areaMode: 'this_city', city: 'Lisbon', tripId: null });
});

it('"My Trip" asks for the trip of today', async () => {
  mockTrips.data = [trip('next', '2199-01-01', '2199-01-05'), trip('now', '2020-01-01', '2198-01-01')];
  await show();
  await fireEvent.press(screen.getByLabelText('My Trip'));
  expect(asked()).toMatchObject({ areaMode: 'my_trip', city: null, tripId: 'now' });
});

it('without a city or a trip it says what is missing', async () => {
  mockFeed.mockReturnValue(feed([]));
  await show('');
  await fireEvent.press(screen.getByLabelText('This City'));
  expect(screen.getByRole('header', { name: 'Your city is not known yet' })).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('My Trip'));
  await fireEvent.press(screen.getByText('Plan a trip'));
  expect(router.push).toHaveBeenCalledWith('/trip/new');
});

it('trips that could not be read are not "no trip planned"', async () => {
  mockFeed.mockReturnValue(feed([]));
  mockTrips.error = 'no answer';
  await show();
  await fireEvent.press(screen.getByLabelText('My Trip'));
  expect(screen.queryByRole('header', { name: 'No trip planned' })).toBeNull();
  await fireEvent.press(screen.getByText('Try again'));
  expect(mockTrips.reload).toHaveBeenCalled();
});

it('chooses the running trip, then the next one, never a past, cancelled or cityless one', () => {
  const now = Date.parse('2026-06-10T12:00:00Z');
  const past = trip('past', '2026-05-01', '2026-05-05'), running = trip('running', '2026-06-08', '2026-06-12'), next = trip('next', '2026-07-01', '2026-07-05');
  const open = trip('open', null, null), off = trip('off', '2026-06-09', '2026-06-20', { status: 'cancelled' }), nowhere = trip('nowhere', '2026-06-09', '2026-06-20', { destinationCity: ' ' });
  expect(tripForGems([open, next, past, running, off, nowhere], now)?.id).toBe('running');
  expect(tripForGems([open, next, past, off], now)?.id).toBe('next');
  expect(tripForGems([past, open], now)?.id).toBe('open');
  expect(tripForGems([past, off, nowhere], now)).toBeNull();
});
