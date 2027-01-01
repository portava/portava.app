/**
 * For You → Send to Telegraph → the card in the chat.
 *
 * The server resolves a shared card's source by its type and database id. A
 * Compass event or gem has both, so it is sent as that object. An item without
 * one (a live OpenStreetMap place, a place pick keyed by another table) is not
 * offered (owner decision D35-2). One sent before that rule still comes back
 * withheld: the chat then says so and keeps the sender's own words.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

const mockRead = jest.fn();
// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../services/discovery', () => ({
  getDiscoveryPlaces: (...args: unknown[]) => mockRead(...args), getCachedDiscoveryPlaces: () => null,
  getSavedPlaceIds: async () => ({ ok: true, ids: [] }), getDiscoveryFeed: async () => ({ ok: false, error: 'not under test' }),
}));
// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../services/compass', () => ({
  postCompassFrontloadEvent: jest.fn(async () => undefined), postCompassContext: jest.fn(async () => undefined),
  fetchCompassSettings: jest.fn(async () => ({})), fetchCompassPreferences: jest.fn(async () => ({})),
}));
// NOTE: intentional stub — the account is a precondition here.
jest.mock('../../../context/SessionContext', () => ({ useSession: () => ({ isAuthed: true, userId: 'traveler-a' }) }));
// NOTE: intentional stub — flags stay at their default, off.
jest.mock('../../../context/FeatureFlagsContext', () => ({ useFeatureFlags: () => ({ isEnabled: () => false, isLivePlacesEnabled: () => false, loading: false }) }));
const mockFeed = jest.fn();
// NOTE: intentionally exhaustive — the real hook opens the Compass transport.
jest.mock('../../../hooks/compass/useCompassFeed', () => ({ useCompassFeed: () => mockFeed() }));
// NOTE: intentionally exhaustive — the real hook fetches community posts.
jest.mock('../../../hooks/useCommunityDiscovery', () => ({ useCommunityDiscovery: () => ({ gems: [], picks: [], places: [], loading: false, refused: false }) }));
const Null = () => null;
const mockShared: { item?: any } = {};
// NOTE: the sheet is represented by the item it was given to send.
jest.mock('../../DiscoveryShareSheet', () => ({ DiscoveryShareSheet: ({ item }: any) => { if (item) mockShared.item = item; return null; } }));
// NOTE: intentional stubs — none of these take part in sharing.
jest.mock('../PlaceCard', () => ({ __esModule: true, default: ({ share }: { share?: React.ReactNode }) => { const { View } = require('react-native'); return <View testID="place-card">{share}</View>; } }));
// NOTE: not under test.
jest.mock('../PlaceDetailSheet', () => ({ PlaceDetailSheet: Null }));
// NOTE: not under test.
jest.mock('../DiscoveryMapView', () => ({ DiscoveryMapView: Null }));
// NOTE: not under test.
jest.mock('../PlaceSkeleton', () => ({ PlaceSkeletonList: Null }));
// NOTE: not under test.
jest.mock('../../compass/CompassFeedbackMenu', () => ({ CompassFeedbackMenu: Null }));
// NOTE: not under test.
jest.mock('../../compass/CompassWhySheet', () => ({ CompassWhySheet: Null }));
// NOTE: not under test.
jest.mock('../../compass/CompassTravelerRow', () => ({ CompassTravelerRow: Null }));
// NOTE: not under test.
jest.mock('../../compass/CompassPicksSection', () => ({ CompassPicksSection: Null }));
// NOTE: not under test.
jest.mock('../../icons/TelegraphSendIcon', () => ({ TelegraphSendIcon: Null }));
// NOTE: not under test.
jest.mock('../../DiscoveryWall', () => ({ HiddenGemsSection: Null, TravelerPicksSection: Null, prefillSavedPlaceIds: jest.fn() }));

import { ForYouTab } from '../ForYouTab.tsx';
import { DiscoveryCardMessage } from '../../DiscoveryCardMessage.tsx';

const UID = '00000000-0000-4000-8000-000000000006';
const place = { id: 'node/123', name: 'Noodles', category: 'food', type: null, description: null, distanceKm: null, lat: 1, lng: 1,
  tags: [], address: null, website: null, phone: null, openingHours: null, rating: null, isOpenNow: null };

async function open(item?: object, served: object = place) {
  mockShared.item = undefined;
  mockRead.mockResolvedValue({ ok: true, data: { places: item ? [] : [served], total: 1, destination: 'Cebu', cached: false } });
  mockFeed.mockReturnValue(item
    ? { compassEnabled: true, refresh: jest.fn(), data: { sections: [{ name: 'for_you', items: [{ category: 'food', title: 'Pick', ...item }] }], safeItems: [] } }
    : { data: null, compassEnabled: false, refresh: jest.fn() });
  const view = await render(<ForYouTab destination="Cebu" onAddToPlan={jest.fn()} />);
  await screen.findByTestId('place-card');
  return view;
}

async function share(item?: object, served?: object) {
  const view = await open(item, served);
  await fireEvent.press(screen.getByText('Send to Telegraph'));
  await view.unmount();
  return { sourceType: mockShared.item.sourceType, sourceId: mockShared.item.sourceId };
}

it.each([
  ['an event', { id: UID, type: 'event' }, { sourceType: 'event', sourceId: UID }],
  ['a gem', { id: 'gem:' + UID, type: 'hidden_gem' }, { sourceType: 'hidden_gem', sourceId: UID }],
])('sends %s with the object it is', async (_name, item, expected) => {
  expect(await share(item)).toEqual(expected);
});

it('sends a place of the places table with its id', async () => {
  expect(await share(undefined, { ...place, id: 'db/' + UID, canonicalPlaceId: UID })).toEqual({ sourceType: 'place', sourceId: 'db/' + UID });
});

it.each([
  ['a live OpenStreetMap place', undefined, place],
  ['a community place: the same shape of id, from another table', undefined, { ...place, id: 'db/' + UID }],
  ['a place pick', { id: 'place:' + UID, type: 'place' }, undefined],
  ['a pick without a database id', { id: 'editorial-1', type: 'event' }, undefined],
  ['a traveler', { id: UID, type: 'traveler_x' }, undefined],
])('does not offer to send %s', async (_name, item, served) => {
  await open(item, served);
  expect(screen.queryByText('Send to Telegraph')).toBeNull();
});

it.each([['a live OpenStreetMap place', { sourceType: 'place', sourceId: 'node/123' }], ['a place pick', { sourceType: 'for_you', sourceId: 'place:' + UID }]])(
  'the chat keeps the caption of %s sent earlier and says that it cannot be shown', async (_name, reference) => {
    // servedCardBody (services/telegraph/sharedCardTruth.ts) for a source nothing resolves.
    const body = JSON.stringify({ ...reference, caption: 'Dinner here?', cardSchemaVersion: 1, withheld: true });
    const card = { kind: 'discovery_card', state: 'withheld', reason: 'no_source' } as const;
    for (const mine of [true, false]) {
      const view = await render(<DiscoveryCardMessage body={body} mine={mine} threadId="thread-1" messageId="m1" serverCard={card} />);
      expect(screen.getByTestId('discovery-card-withheld')).toBeTruthy();
      expect(screen.getByText('"Dinner here?"')).toBeTruthy();
      expect(screen.getByText('This shared item can’t be shown right now.')).toBeTruthy();
      expect(screen.queryByText('Discovery card')).toBeNull();
      expect(screen.queryByTestId('discovery-card-view')).toBeNull();
      expect(screen.queryByTestId('discovery-card-save')).toBeNull();
      await view.unmount();
    }
  });

it('a source the server could not read stays a reference that can be opened, with its caption', async () => {
  const body = JSON.stringify({ sourceId: UID, sourceType: 'event', caption: 'Join us', cardSchemaVersion: 1, withheld: true });
  const card = { kind: 'discovery_card', state: 'unavailable', objectType: 'EVENT', objectId: UID, reason: 'unknown', deepLink: '/' } as const;
  await render(<DiscoveryCardMessage body={body} mine={false} threadId="thread-1" messageId="m1" serverCard={card} />);
  expect(screen.getByTestId('discovery-card-reference')).toBeTruthy();
  expect(screen.getByText('"Join us"')).toBeTruthy();
  expect(screen.getByTestId('discovery-card-view')).toBeTruthy();
});

it('an unreadable body stays the plain label (control)', async () => {
  await render(<DiscoveryCardMessage body="not json" mine={false} threadId="thread-1" messageId="m1" />);
  expect(screen.getByText('Discovery card')).toBeTruthy();
});
