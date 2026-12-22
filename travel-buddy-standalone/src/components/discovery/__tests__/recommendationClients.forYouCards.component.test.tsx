/**
 * For You — an add or a hide applies to the card it was made on.
 *
 *   - a trip add carries the served exposure and serving surface of its card;
 *   - a hidden place stays hidden when the cached page is replaced by the live
 *     one, which rebuilds every row and reissues every exposure;
 *   - a hide the server refused puts exactly that card back;
 *   - a hide never survives into another account.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

const mockRead = jest.fn();
const mockCached = jest.fn();
// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../services/discovery', () => ({
  getDiscoveryPlaces: (...args: unknown[]) => mockRead(...args),
  getCachedDiscoveryPlaces: (...args: unknown[]) => mockCached(...args),
  getSavedPlaceIds: async () => ({ ok: true, ids: [] }),
  getDiscoveryFeed: async () => ({ ok: false, error: 'not under test' }),
}));
// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../services/compass', () => ({
  postCompassFrontloadEvent: jest.fn(async () => undefined), postCompassContext: jest.fn(async () => undefined),
  fetchCompassSettings: jest.fn(async () => ({})), fetchCompassPreferences: jest.fn(async () => ({})),
}));
// NOTE: intentional stub — the account is a precondition here.
jest.mock('../../../context/SessionContext', () => ({ useSession: () => ({ isAuthed: true, userId: 'traveler-a' }) }));
// NOTE: intentional stub — flags stay at their default, off.
jest.mock('../../../context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: () => false, isLivePlacesEnabled: () => false, loading: false }),
}));
const mockFeed = jest.fn();
// NOTE: intentionally exhaustive — the real hook opens the Compass transport.
jest.mock('../../../hooks/compass/useCompassFeed', () => ({ useCompassFeed: () => mockFeed() }));
// NOTE: intentionally exhaustive — the real hook fetches community posts.
jest.mock('../../../hooks/useCommunityDiscovery', () => ({
  useCommunityDiscovery: () => ({ gems: [], picks: [], places: [], loading: false, refused: false }),
}));
// NOTE: the card and the sheet expose only their add control.
jest.mock('../PlaceCard', () => {
  const R = require('react'); const { Pressable, Text } = require('react-native');
  return { __esModule: true, default: ({ place, onPress, onAddToPlan }: any) => R.createElement(R.Fragment, null,
    R.createElement(Text, { onPress }, 'card:' + place.name),
    R.createElement(Pressable, { onPress: onAddToPlan, testID: 'add:' + place.name })) };
});
// NOTE: the sheet exposes only its add control.
jest.mock('../PlaceDetailSheet', () => ({
  PlaceDetailSheet: ({ visible, place, onAddToPlan }: any) => visible && place
    ? require('react').createElement(require('react-native').Pressable, { testID: 'sheet-add', onPress: () => onAddToPlan(place) }) : null,
}));
// NOTE: the map hands back the pin it was given, as the real one does.
jest.mock('../DiscoveryMapView', () => ({
  DiscoveryMapView: ({ places, onSelectPlace }: any) => require('react').createElement(require('react-native').Pressable,
    { testID: 'first-pin', onPress: () => onSelectPlace(places[0]) }),
}));
const mockMenus = new Map<string, any>();
// NOTE: the menu is represented by the callbacks its host gives it.
jest.mock('../../compass/CompassFeedbackMenu', () => ({
  CompassFeedbackMenu: (props: any) => { mockMenus.set(props.recommendationId, props); return null; },
}));
const Null = () => null;
// NOTE: intentional stubs — none of these render recommendation cards under test.
jest.mock('../../DiscoveryShareSheet', () => ({ DiscoveryShareSheet: Null }));
// NOTE: not under test.
jest.mock('../../compass/CompassWhySheet', () => ({ CompassWhySheet: Null }));
// NOTE: not under test.
jest.mock('../../compass/CompassTravelerRow', () => ({ CompassTravelerRow: Null }));
// NOTE: not under test.
jest.mock('../../compass/CompassPicksSection', () => ({ CompassPicksSection: Null }));
// NOTE: not under test.
jest.mock('../../icons/TelegraphSendIcon', () => ({ TelegraphSendIcon: Null }));
// NOTE: not under test.
jest.mock('../PlaceSkeleton', () => ({ PlaceSkeletonList: Null }));
// NOTE: not under test.
jest.mock('../../DiscoveryWall', () => ({ HiddenGemsSection: Null, TravelerPicksSection: Null, prefillSavedPlaceIds: jest.fn() }));

import { ForYouTab } from '../ForYouTab.tsx';

const exposure = (letter: string) => letter.repeat(22);
const row = (id: string, recommendationId: string) => ({
  id, name: id, recommendationId, category: 'food', type: null, description: null, distanceKm: null, lat: 1, lng: 1, tags: [],
  address: null, website: null, phone: null, openingHours: null, rating: null, isOpenNow: null,
});
const page = (...places: ReturnType<typeof row>[]) => ({ places, total: places.length, destination: 'Cebu', cached: false });
const mount = (props: object = {}) => {
  const onAddToPlan = jest.fn();
  return render(<ForYouTab destination="Cebu" onAddToPlan={onAddToPlan} {...props} />).then(view => ({ view, onAddToPlan }));
};
const tap = async (id: string) => { await fireEvent.press(screen.getByTestId(id)); };

beforeEach(() => {
  jest.clearAllMocks(); mockMenus.clear();
  _resetDiscoveryViewerScopeForTests();
  setDiscoveryViewerFromSession('traveler-a');
  mockCached.mockReturnValue(null);
  mockFeed.mockReturnValue({ data: null, compassEnabled: false, refresh: jest.fn() });
  mockRead.mockResolvedValue({ ok: true, data: page(row('noodles', exposure('N')), row('bakery', exposure('B'))) });
});

it.each(['card', 'sheet', 'map'])('a trip add from the %s carries that card\'s exposure', async from => {
  const { view, onAddToPlan } = await mount(from === 'map' ? { viewMode: 'map' } : {});
  await act(async () => {});
  if (from === 'card') await tap('add:noodles');
  else {
    if (from === 'map') await tap('first-pin');
    else await fireEvent.press(screen.getByText('card:noodles'));
    await tap('sheet-add');
  }
  expect(onAddToPlan).toHaveBeenCalledTimes(1);
  expect(onAddToPlan).toHaveBeenCalledWith(expect.objectContaining({
    id: 'noodles', recommendationId: exposure('N'), rankSurface: 'discovery',
  }));
  await view.unmount();
});

it.each(['card', 'sheet'])('a Compass %s add claims no Discovery exposure, even when the place list has the same id', async from => {
  mockFeed.mockReturnValue({ compassEnabled: true, refresh: jest.fn(), data: { sections: [{ name: 'for_you',
    items: [{ id: 'noodles', type: 'place', category: 'cafe', title: 'Compass noodles', data: {} }] }], safeItems: [] } });
  const { view, onAddToPlan } = await mount();
  await screen.findByText('card:Compass noodles');
  if (from === 'card') await tap('add:Compass noodles');
  else {
    await fireEvent.press(screen.getByText('card:Compass noodles'));
    await tap('sheet-add');
  }
  expect(onAddToPlan.mock.calls[0]![0]).toEqual(expect.objectContaining({ id: 'noodles', rankSurface: null }));
  expect(onAddToPlan.mock.calls[0]![0].recommendationId ?? null).toBeNull();
  await view.unmount();
});

describe('hiding a place painted from the cache', () => {
  let answer!: (value: unknown) => void;
  beforeEach(() => {
    mockCached.mockReturnValue(page(row('noodles', exposure('N')), row('bakery', exposure('B'))));
    mockRead.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
  });
  const live = () => act(async () => answer({ ok: true, data: page(row('noodles', exposure('P')), row('bakery', exposure('Q'))) }));

  it('keeps it hidden when the live page lands, and hides nothing else', async () => {
    const { view } = await mount();
    await act(async () => mockMenus.get('noodles').onDismiss());
    expect(screen.queryByText('card:noodles')).toBeNull();
    await live();
    expect(screen.queryByText('card:noodles')).toBeNull();
    expect(screen.getByText('card:bakery')).toBeTruthy();
    await view.unmount();
  });

  it('puts it back when the server refuses the hide after the live page landed', async () => {
    const { view } = await mount();
    const menu = mockMenus.get('noodles');
    await act(async () => menu.onDismiss());
    await live();
    await act(async () => menu.onRestore());
    expect(screen.getByText('card:noodles')).toBeTruthy();
    expect(screen.getByText('card:bakery')).toBeTruthy();
    await view.unmount();
  });

  it('does not carry the hide into another account', async () => {
    const { view } = await mount();
    await act(async () => mockMenus.get('noodles').onDismiss());
    mockCached.mockReturnValue(null);
    await act(async () => setDiscoveryViewerFromSession('traveler-b'));
    await live();
    expect(screen.getByText('card:noodles')).toBeTruthy();
    await view.unmount();
  });
});
