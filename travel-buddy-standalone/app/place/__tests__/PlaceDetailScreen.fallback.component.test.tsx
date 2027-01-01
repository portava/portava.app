/**
 * PlaceDetailScreen — living/fallback branching component tests.
 *
 * Covers:
 *  1. When getPlaceLiving returns null (endpoint unavailable), the canonical
 *     place renders in the classic PlaceCard layout — the
 *     "place-detail-report-btn" testID must be visible, confirming the screen
 *     does not produce a blank view.
 *  2. When getPlaceLiving returns a valid payload, LivingDestinationPage
 *     renders instead of the classic layout.
 *
 * Run with:  pnpm test:component
 */

import React from 'react';
import { NavigationRouteContext } from '@react-navigation/native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { loadSavedPlaces } from '../../../src/services/savedPlaces.ts';
jest.mock('../../../src/services/savedPlaces.ts', () => ({
  ...jest.requireActual('../../../src/services/savedPlaces.ts'), loadSavedPlaces: jest.fn(),
}));
import PlaceDetailScreen from '../[id].tsx';
import type { CanonicalPlace } from '../../../src/types/canonicalPlace.ts';
import type { PlaceLivingResponse } from '../../../src/types/placeLiving.ts';
import type { DiscoveryPlace } from '../../../src/services/discovery.ts';
import { checkSaved } from '../../../src/services/collections.ts';
import { getPlaceLiveStatus } from '../../../src/services/discovery.ts';
import { savedPlacePath } from '../../../src/lib/savedPlaceDestination.ts';

// ── Controllable mock state (must be `mock`-prefixed for jest hoisting) ────────

const mockGetCanonicalPlace = jest.fn<Promise<CanonicalPlace | null>, [string]>();
// The route params the screen receives; the discovery-fallback case swaps them.
let mockViewer = 'user-test-1';
let mockParams: Record<string, string | string[]> = { id: 'place-uuid-1' };
const mockGetPlaceLiving    = jest.fn<Promise<PlaceLivingResponse | null>, [string]>();

// ── Module mocks ───────────────────────────────────────────────────────────────

// Override useLocalSearchParams so the screen receives a canonical UUID id.
// jest.requireActual resolves through the moduleNameMapper to the global
// expo-router mock at src/__mocks__/expo-router.tsx — safe to spread.
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useLocalSearchParams: () => mockParams,
}));

jest.mock('../../../src/services/places.ts', () => ({
  ...jest.requireActual('../../../src/services/places.ts'),
  getCanonicalPlace: (...args: unknown[]) => mockGetCanonicalPlace(...(args as [string])),
  getPlaceLiving:    (...args: unknown[]) => mockGetPlaceLiving(...(args as [string])),
}));

// NOTE: intentionally exhaustive — the real module pulls Supabase native deps
// that are not safe under jest-expo.
jest.mock('../../../src/context/FeatureFlagsContext.tsx', () => ({
  useFeatureFlags: () => ({ isEnabled: () => true, isLivePlacesEnabled: () => true }),
}));

jest.mock('../../../src/context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../../src/context/SessionContext.tsx'),
  useSession: () => ({ isAuthed: !!mockViewer, userId: mockViewer }),
}));

// NOTE: intentionally exhaustive — react-native-safe-area-context pulls native
// modules unavailable in jest-expo; stubbing avoids a crash at SafeAreaView.
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: any) => {
    const { View } = require('react-native');
    return <View>{children}</View>;
  },
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentionally exhaustive — PlaceCard, PlaceInfoSection, and
// MapEntityActionRow pull in expo-image and other native-module-backed
// components that are not safe under jest-expo.
jest.mock('../../../src/components/place/PlaceCard.tsx', () => ({
  PlaceCard: () => {
    const { View } = require('react-native');
    return <View testID="place-card-stub" />;
  },
}));

// NOTE: intentionally exhaustive — PlaceInfoSection has the same native dep
// chain as PlaceCard.
jest.mock('../../../src/components/place/PlaceInfoSection.tsx', () => ({
  PlaceInfoSection: () => null,
}));

// NOTE: intentionally exhaustive — PlaceReportSheet pulls in bottom-sheet
// native dependencies unavailable in jest-expo.
jest.mock('../../../src/components/PlaceReportSheet.tsx', () => ({
  PlaceReportSheet: () => null,
}));

// NOTE: intentionally exhaustive — MapEntityActionRow depends on MapLibre and
// gesture-handler native modules unavailable in jest-expo.
jest.mock('../../../src/components/map/MapEntityActionRow.tsx', () => ({
  MapEntityActionRow: () => null,
}));

// NOTE: intentionally exhaustive — TripWishlistPicker pulls in bottom-sheet
// and other native dependencies unavailable in jest-expo.
jest.mock('../../../src/components/discovery/TripWishlistPicker.tsx', () => ({
  TripWishlistPicker: () => null,
}));

// NOTE: intentionally exhaustive — ReviewsSection pulls in rich text and
// image-picker native dependencies unavailable in jest-expo.
jest.mock('../../../src/components/ReviewsSection.tsx', () => ({
  ReviewsSection: () => null,
}));

// NOTE: intentionally exhaustive — WorthItVoteRow depends on Supabase-backed
// hooks that are not safe under jest-expo.
jest.mock('../../../src/components/WorthItVoteRow.tsx', () => ({
  WorthItVoteRow: () => null,
}));

// NOTE: intentionally exhaustive — LivingDestinationPage is the component
// under test here; it is replaced by a lightweight stub so the branch
// assertion does not drag in its full native-module dep chain.
jest.mock('../../../src/components/place/living/LivingDestinationPage.tsx', () => ({
  LivingDestinationPage: () => {
    const { View } = require('react-native');
    return <View testID="living-destination-page-stub" />;
  },
}));

// NOTE: intentionally exhaustive — useBottomInset/PlainBottomFiller has no
// useful native-free path under jest-expo.
jest.mock('../../../src/hooks/useBottomInset.ts', () => ({
  PlainBottomFiller: () => null,
  useBottomInset:    () => 0,
  useLayoverAwareBottomInset: () => 0,
}));

jest.mock('../../../src/services/collections.ts', () => ({
  ...jest.requireActual('../../../src/services/collections.ts'),
  checkSaved:  jest.fn().mockResolvedValue({ saved: false }),
  toggleSave:  jest.fn().mockResolvedValue(false),
}));

jest.mock('../../../src/services/discovery.ts', () => ({
  ...jest.requireActual('../../../src/services/discovery.ts'),
  getPlaceLiveStatus: jest.fn().mockResolvedValue(null),
}));

// NOTE: intentionally exhaustive — categoryColor is a pure helper exported
// from the discovery PlaceCard; importing the real module pulls in its full
// native-component tree.
jest.mock('../../../src/components/discovery/PlaceCard.tsx', () => ({
  categoryColor: () => '#888888',
}));

// ── Fixtures ──────────────────────────────────────────────────────────────────

function makePlace(overrides: Partial<CanonicalPlace> = {}): CanonicalPlace {
  return {
    id:           'place-uuid-1',
    name:         'Test Waterfall',
    category:     'nature',
    coordinates:  { lat: 14.5, lng: 121.0 },
    address:      '1 Falls Road',
    city:         'Quezon City',
    neighborhood: null,
    countryCode:  'PH',
    status:       'active',
    detailRoute:  '/place/place-uuid-1',
    attribution:  ['© OpenStreetMap contributors'],
    sources:      [],
    fieldFreshness: {},
    ...overrides,
  };
}

function makeLiving(): PlaceLivingResponse {
  return {
    placeId:      'place-uuid-1',
    sparseMode:   true,
    hero:         { imageUrl: null, videoUrl: null },
    rating:       null,
    bestTime:     null,
    crowdLevel:   null,
    weather:      null,
    directionsUrl: null,
    // The real `LivingOfficialInfo` shape. This fixture used to carry
    // `{ name, openingHours, admissionFee, officialTips }` — an older API shape
    // in which NONE of the four fields PlaceOfficialInfoCard actually reads
    // (address, hours, priceLevel, isOpenNow) was present. The card's
    // `hasContent` check was therefore falsy for the wrong reason, and the test
    // passed by accident. All-null keeps `hasContent` falsy honestly.
    officialInfo: {
      hours: null,
      isOpenNow: null,
      address: null,
      phone: null,
      website: null,
      priceLevel: null,
      rating: null,
      reviewCount: null,
      bookingUrl: null,
      attribution: [],
    },
    aiSummary:    null,
    buckets:      [],
    timeline:     { slice: 'week', posts: [], crowdLevel: null, weatherBrief: null },
    bestOf:       null,
    dedupGroups:  [],
    topContributor: null,
    thinBuckets:  [],
    generatedAt:  '2026-07-28T00:00:00.000Z',
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

beforeEach(() => {
  mockViewer = 'user-test-1';
  mockGetCanonicalPlace.mockReset();
  mockGetPlaceLiving.mockReset();
  mockParams = { id: 'place-uuid-1' };
});

// The name stands on the photograph in two pieces, its last word hanging, and is spoken as one: it is found by its label.
it.each(['node/42', 'legacy-favourite'])('reopens %s from the current library without an invented canonical request', async id => {
  const synced = id === 'legacy-favourite';
  mockParams = { id, savedPlaceId: id };
  jest.mocked(getPlaceLiveStatus).mockClear();
  jest.mocked(checkSaved).mockClear();
  jest.mocked(loadSavedPlaces).mockResolvedValueOnce({ state: synced ? 'ready' : 'offline', unavailableSources: synced ? [] : ['wishlist'],
    places: [{ key: id, placeId: id, collectionEntityId: synced ? 'private-reference' : null, title: 'Pier market', pending: !synced,
      city: 'Lima', country: 'Peru', latitude: 0, longitude: -77, savedAt: null, sources: synced ? ['collections'] : ['wishlist'],
      listIds: synced ? [] : ['global'], collectionIds: synced ? ['mine'] : [] }] });
  const view = await render(<PlaceDetailScreen />);
  expect(await view.findByLabelText('Pier market')).toBeTruthy();
  expect(view.getByText('0.0000, -77.0000')).toBeTruthy();
  expect(getPlaceLiveStatus).not.toHaveBeenCalled();
  expect(checkSaved).not.toHaveBeenCalled();
  expect(mockGetCanonicalPlace).not.toHaveBeenCalled();
  expect(mockGetPlaceLiving).not.toHaveBeenCalled();
});

it.each(['mismatch', 'duplicate', 'gem', 'signed out'])('refuses a saved preview for %s', async scenario => {
  const id = 'node/42';
  mockParams = { id, savedPlaceId: scenario === 'mismatch' ? 'node/43' : id };
  const row = { key: id, placeId: id, collectionEntityId: null, title: 'Private title', pending: true,
    city: null, country: null, latitude: null, longitude: null, savedAt: null, sources: ['wishlist'] as ['wishlist'],
    listIds: ['global'], collectionIds: [], savedPlaceKind: scenario === 'gem' ? 'hidden_gem' as const : undefined };
  jest.mocked(loadSavedPlaces).mockReset().mockResolvedValue({ state: 'ready', unavailableSources: [],
    places: scenario === 'duplicate' ? [row, row] : [row] });
  if (scenario === 'signed out') mockViewer = '';
  const view = await render(<PlaceDetailScreen />);
  expect(await view.findByText('Place not available')).toBeTruthy();
  expect(view.queryByLabelText('Private title')).toBeNull();
  if (scenario === 'signed out') expect(loadSavedPlaces).not.toHaveBeenCalled();
});

it('discards a late library response after switching accounts', async () => {
  mockParams = { id: 'node/42', savedPlaceId: 'node/42' };
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  jest.mocked(loadSavedPlaces).mockImplementationOnce(async () => {
    await pending;
    return { state: 'ready', unavailableSources: [], places: [{ key: 'node/42', placeId: 'node/42',
      title: 'Previous owner', pending: false, city: null, country: null, latitude: 1, longitude: 2,
      collectionEntityId: null, savedAt: null, sources: ['wishlist'], listIds: [], collectionIds: [] }] };
  }).mockResolvedValueOnce({ state: 'ready', places: [], unavailableSources: [] });
  const view = await render(<PlaceDetailScreen />);
  mockViewer = 'other';
  await view.rerender(<PlaceDetailScreen />);
  await act(async () => { finish(); });
  expect(await view.findByText('Place not available')).toBeTruthy();
  expect(view.queryByLabelText('Previous owner')).toBeNull();
});

it('does not replace a refused library read with a place supplied in the link', async () => {
  mockParams = { id: 'node/42', savedPlaceId: 'node/42',
    placeJson: encodeURIComponent(JSON.stringify({ id: 'node/42', name: 'Stale title' })) };
  mockGetCanonicalPlace.mockResolvedValue(null);
  mockGetPlaceLiving.mockResolvedValue(null);
  jest.mocked(loadSavedPlaces).mockResolvedValueOnce({ state: 'unavailable', unavailableSources: ['wishlist'], places: [] });
  const view = await render(<PlaceDetailScreen />);
  expect(await view.findByText('Place not available')).toBeTruthy();
  expect(view.queryByLabelText('Stale title')).toBeNull();
});

describe('PlaceDetailScreen — living endpoint unavailable (null)', () => {
  it('renders the classic PlaceCard fallback — place-detail-report-btn is visible', async () => {
    mockGetCanonicalPlace.mockResolvedValue(makePlace());
    mockGetPlaceLiving.mockResolvedValue(null);

    const { getByTestId } = await render(<PlaceDetailScreen />);

    await waitFor(() => {
      expect(getByTestId('place-detail-report-btn')).toBeTruthy();
    });
  });

  it('does not render the LivingDestinationPage stub when living is null', async () => {
    mockGetCanonicalPlace.mockResolvedValue(makePlace());
    mockGetPlaceLiving.mockResolvedValue(null);

    const { queryByTestId } = await render(<PlaceDetailScreen />);

    await waitFor(() => {
      expect(queryByTestId('living-destination-page-stub')).toBeNull();
    });
  });
});

it('says that a picture was generated only while it is there: when it does not load, the words go with it', async () => {
  mockGetCanonicalPlace.mockResolvedValue(makePlace({ headerImageUrl: 'https://example.com/drawn.jpg', headerImageSource: 'ai_generated' }));
  mockGetPlaceLiving.mockResolvedValue(null);
  const view = await render(<PlaceDetailScreen />);
  expect(await view.findByTestId('canonical-place-ai-label')).toBeTruthy();
  const picture = () => view.container.queryAll(el => JSON.stringify(el.props.source ?? null).includes('https://example.com/drawn.jpg'));
  expect(picture().length).toBeGreaterThan(0);
  await act(async () => { fireEvent(picture()[0], 'error'); });
  expect(picture()).toHaveLength(0);
  expect(view.queryByTestId('canonical-place-ai-label')).toBeNull();
  expect(view.getByLabelText('Test Waterfall')).toBeTruthy();
});

describe('PlaceDetailScreen — living endpoint returns valid payload', () => {
  it('renders LivingDestinationPage when getPlaceLiving returns a payload', async () => {
    mockGetCanonicalPlace.mockResolvedValue(makePlace());
    mockGetPlaceLiving.mockResolvedValue(makeLiving());

    const { getByTestId } = await render(<PlaceDetailScreen />);

    await waitFor(() => {
      expect(getByTestId('living-destination-page-stub')).toBeTruthy();
    });
  });

  it('does not render the classic report button when LivingDestinationPage is active', async () => {
    mockGetCanonicalPlace.mockResolvedValue(makePlace());
    mockGetPlaceLiving.mockResolvedValue(makeLiving());

    const { queryByTestId } = await render(<PlaceDetailScreen />);

    await waitFor(() => {
      expect(queryByTestId('place-detail-report-btn')).toBeNull();
    });
  });
});

describe('PlaceDetailScreen — discovery-place fallback (lead ruling D-67)', () => {
  const discoveryPlace: DiscoveryPlace = {
    id: 'osm/node/1', name: 'Kawasan Falls Kiosk', category: 'food', type: null, description: null,
    distanceKm: null, lat: 9.8063, lng: 123.3739, tags: [], address: null, website: null, phone: null,
    openingHours: null, rating: null, isOpenNow: null,
  };

  beforeEach(() => {
    mockGetCanonicalPlace.mockResolvedValue(null);
    mockGetPlaceLiving.mockResolvedValue(null);
    jest.mocked(getPlaceLiveStatus).mockClear();
    jest.mocked(checkSaved).mockClear();
  });

  it.each(['parsed', 'legacy'])('preserves a bare percent sign in a %s map preview', async kind => {
    const name = '100% vegan + 米';
    const json = JSON.stringify({...discoveryPlace, name, description:'Dinner 50% off'});
    const query = 'placeJson=' + encodeURIComponent(json);
    mockParams = {id:discoveryPlace.id, placeJson:kind === 'parsed'
      ? new URLSearchParams(query).get('placeJson')! : encodeURIComponent(json)};
    const view = await render(<PlaceDetailScreen />);
    expect(await view.findByText('Dinner 50% off')).toBeTruthy();
    expect(getPlaceLiveStatus).toHaveBeenCalledWith(name,{lat:discoveryPlace.lat,lng:discoveryPlace.lng});
  });

  it('preserves literal escape text from Map when the local hook decodes it again', async () => {
    const params = {id:discoveryPlace.id,placeJson:JSON.stringify({...discoveryPlace,description:'Gate%20A'})};
    mockParams = {...params,placeJson:decodeURIComponent(params.placeJson)};
    const view = await render(<NavigationRouteContext.Provider value={{key:'p1',name:'place/[id]',params}}>
      <PlaceDetailScreen />
    </NavigationRouteContext.Provider>);
    expect(await view.findByText('Gate%20A')).toBeTruthy();
  });

  it.each(['repeated','mismatched','malformed','missing tags','invalid latitude','wrong canonical ID'])(
    'withholds a %s map preview from display, live status and saves', async kind => {
      const p: Record<string,unknown> = {...discoveryPlace};
      if (kind === 'missing tags') delete p.tags;
      if (kind === 'invalid latitude') p.lat = 'north';
      if (kind === 'wrong canonical ID') p.canonicalPlaceId = 'another';
      const json = JSON.stringify(p);
      mockParams = {id:kind === 'mismatched' ? 'other' : discoveryPlace.id,
        placeJson:kind === 'repeated' ? [json,json] : kind === 'malformed' ? '%broken' : json};
      const view = await render(<PlaceDetailScreen />);
      expect(await view.findByText('Place not available')).toBeTruthy();
      expect(getPlaceLiveStatus).not.toHaveBeenCalled();
      expect(checkSaved).not.toHaveBeenCalled();
    },
  );

  it('refreshes live status when Map corrects a name without changing the canonical ID', async () => {
    const id = 'bbbbaaaa-1111-4444-8111-111111111111';
    const preview = (name:string) => ({id, placeJson:JSON.stringify({...discoveryPlace,canonicalPlaceId:id,name})});
    mockParams = preview('Old kiosk');
    const view = await render(<PlaceDetailScreen />);
    await waitFor(() => expect(getPlaceLiveStatus).toHaveBeenCalledWith('Old kiosk',expect.anything()));
    mockParams = preview('New kiosk 100%');
    await view.rerender(<PlaceDetailScreen />);
    await waitFor(() => expect(getPlaceLiveStatus).toHaveBeenCalledWith('New kiosk 100%',expect.anything()));
    expect(getPlaceLiveStatus).toHaveBeenCalledTimes(2);
  });

  it('looks the place up live with its own coordinates', async () => {
    mockParams = { id: 'osm/node/1', placeJson: encodeURIComponent(JSON.stringify(discoveryPlace)) };
    mockGetCanonicalPlace.mockResolvedValue(null);
    mockGetPlaceLiving.mockResolvedValue(null);
    await render(<PlaceDetailScreen />);
    await waitFor(() => expect(getPlaceLiveStatus).toHaveBeenCalledWith('Kawasan Falls Kiosk', { lat: 9.8063, lng: 123.3739 }));
  });

  it('labels the stored hours "Listed hours", with the can\'t-verify note when the server could not confirm the place', async () => {
    (getPlaceLiveStatus as jest.Mock).mockResolvedValueOnce({
      available: false, openNow: null,
      confidence: { sourceClass: 'historical', label: 'Historical', checkedAt: '2026-10-06T00:00:00Z' },
    });
    mockParams = { id: 'osm/node/1', placeJson: encodeURIComponent(JSON.stringify({ ...discoveryPlace, openingHours: 'Mo-Su 07:00-17:00' })) };
    mockGetCanonicalPlace.mockResolvedValue(null);
    mockGetPlaceLiving.mockResolvedValue(null);
    const { findByTestId, findByText, queryByText } = await render(<PlaceDetailScreen />);
    expect(await findByText(/can't verify live/)).toBeTruthy();
    expect(await findByTestId('place-fallback-listed-hours')).toHaveTextContent(/^Listed hours: Mo-Su 07:00-17:00/);
    expect(queryByText('Mo-Su 07:00-17:00')).toBeNull();
  });
});

import * as tagging from '../../../src/services/tagging.ts';

it('rechecks a community mention, retries on the same ID and never substitutes a canonical or saved place', async () => {
  const id = '33333333-3333-4333-8333-000000000002';
  mockParams = { id, mention: '1' };
  const read = jest.spyOn(tagging, 'getMentionPlace').mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ id, name: 'Pier gallery', type: 'museum', category: 'for_you', address: 'Lisbon',
      lat: null, lng: null, tags: [], description: null, distanceKm: null, website: null,
      phone: null, openingHours: null, rating: null, isOpenNow: null });
  jest.mocked(loadSavedPlaces).mockClear();
  try {
    const view = await render(<PlaceDetailScreen />);
    await fireEvent.press(await view.findByRole('button', { name: 'Try again' }));
    expect(await view.findByLabelText('Pier gallery')).toBeTruthy();
    expect(read.mock.calls.map(([key]) => key)).toEqual([id, id]);
    mockViewer = '';
    await view.rerender(<PlaceDetailScreen />);
    expect(view.queryByLabelText('Pier gallery')).toBeNull();
    expect(view.getByText('Place not available')).toBeTruthy();
    mockViewer = 'other';
    mockParams = { id, mention: '1', placeJson: JSON.stringify({ id, name: 'Fake preview' }) };
    await view.rerender(<PlaceDetailScreen />);
    expect(view.queryByLabelText('Fake preview')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
    expect(loadSavedPlaces).not.toHaveBeenCalled();
    expect(mockGetCanonicalPlace).not.toHaveBeenCalled();
  } finally { read.mockRestore(); }
});

describe('a saved place that the registry has no page for', () => {
  const uuid = '44444444-4444-4444-8444-000000000003';
  const saved = { key: uuid, placeId: 'node/42', collectionEntityId: uuid, title: 'Pier market', pending: false, city: 'Lima', country: 'Peru',
    latitude: 0, longitude: -77, savedAt: null, sources: ['wishlist'] as ['wishlist'], listIds: ['global'], collectionIds: [] };
  const inLibrary = (...places: Array<typeof saved & { savedPlaceKind?: 'hidden_gem' }>) =>
    jest.mocked(loadSavedPlaces).mockReset().mockResolvedValue({ state: 'ready', unavailableSources: [], places });
  beforeEach(() => {
    mockGetCanonicalPlace.mockResolvedValue(null);
    mockGetPlaceLiving.mockResolvedValue(null);
    jest.mocked(getPlaceLiveStatus).mockClear();
    jest.mocked(checkSaved).mockClear();
  });

  it.each([['a map place that the server knows', 'node/42'], ['a community place from Discovery', `db/${uuid}`], ['a community place from a collection', uuid]])(
    'opens %s from the saved list', async (_what, placeId) => {
      inLibrary({ ...saved, placeId }, { ...saved, key: 'node/7', placeId: 'node/7', title: 'Another place' });
      const path = savedPlacePath(placeId, undefined, { ...saved, placeId })!;
      expect(path).toBe(`/place/${uuid}`);
      mockParams = { id: path.slice('/place/'.length) };
      const view = await render(<PlaceDetailScreen />);
      expect(await view.findByLabelText('Pier market')).toBeTruthy();
      expect(view.getByText('Lima, Peru')).toBeTruthy();
      expect(view.queryByText('Place not available')).toBeNull();
      // What somebody keeps for themselves is asked nowhere else.
      expect(getPlaceLiveStatus).not.toHaveBeenCalled();
      expect(checkSaved).not.toHaveBeenCalled();
    });

  it.each(['not in the list', 'gem', 'signed out'])('still says that a place is not available: %s', async scenario => {
    if (scenario === 'not in the list') inLibrary({ ...saved, key: 'node/42' });
    else inLibrary({ ...saved, savedPlaceKind: scenario === 'gem' ? 'hidden_gem' : undefined });
    if (scenario === 'signed out') mockViewer = '';
    mockParams = { id: uuid };
    const view = await render(<PlaceDetailScreen />);
    expect(await view.findByText('Place not available')).toBeTruthy();
    expect(view.queryByLabelText('Pier market')).toBeNull();
    if (scenario === 'signed out') expect(loadSavedPlaces).not.toHaveBeenCalled();
  });

  it('CONTROL: shows the registry page where there is one, without reading the saved list', async () => {
    inLibrary(saved);
    mockGetCanonicalPlace.mockResolvedValue(makePlace({ id: uuid }));
    mockParams = { id: uuid };
    const view = await render(<PlaceDetailScreen />);
    expect(await view.findByTestId('place-detail-report-btn')).toBeTruthy();
    expect(loadSavedPlaces).not.toHaveBeenCalled();
  });
});
