/**
 * The full-screen map in Vietnamese and Arabic. None of its own words may be English, and what a person sends from it
 * has to be what an English phone sends: a report carries the code of the answer and not its words, telemetry carries
 * codes, and a text that leaves the screen has none of the invisible direction marks an Arabic screen needs.
 */
import React from 'react';
import { inLanguage } from '../../../src/i18n/testing/inLanguage.ts';
import type { MapObject } from '../../../src/types/mapObjects.ts';

const PLACE: MapObject = {
  id: 'place:p1',
  kind: 'place',
  geometry: { type: 'Point', coordinates: [108.22, 16.06] },
  title: 'Cộng Cà Phê',
  privacyClass: 'place_level',
  renderingPriority: 55,
  activity: 'very_busy',
  trend: 'getting_busier',
  confidence: 'strong',
  freshness: 'live',
  observedAt: '2026-08-28T10:00:00.000Z',
  interaction: {
    actions: ['view', 'save', 'share', 'navigate', 'add_to_trip', 'meet_here', 'ask_compass', 'report'],
    detailRoute: '/place/p1',
    opensSheet: true,
    contributable: true,
  },
};
const mockObjects = [PLACE];

jest.setTimeout(60_000); // the whole map screen loads once per language
const SLOW = { timeout: 20_000 };

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn(), back: jest.fn() } }));
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => true }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the screen is drawn from fixed data, so nothing may load, open or be sent.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({
    userId: 'viewer-1', isAuthed: true, loading: false, configured: true, signOut: async () => {}, role: null, roleLoaded: true,
    accountStatus: null, accountStatusLoaded: true, deletionScheduledAt: null, refreshAccountStatus: async () => {},
  }),
}));
// NOTE: as above
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({
    isEnabled: (flag: string) => ['map_contributions_enabled', 'intel_capture_quick_signal', 'map_search_enabled'].includes(flag),
    isLivePlacesEnabled: () => false,
    loading: false,
  }),
}));
// NOTE: as above
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    locationState: { coords: { lat: 16.2, lng: 108.4 }, place: null, permissionStatus: 'granted' },
    resolvedLocation: { place: null, coords: { lat: 16.2, lng: 108.4 }, source: 'home', freshness: 'live' },
    requireLocation: jest.fn(),
  }),
}));
// NOTE: intentional stubs — the network behind the screen.
jest.mock('../../../src/services/passportStamps', () => ({ getPassportMap: jest.fn(async () => ({ ok: false })), _setTestAuthToken: jest.fn() }));
jest.mock('../../../src/services/discovery', () => ({ getDiscoveryPlaces: jest.fn(async () => ({ ok: false })) }));
jest.mock('../../../src/services/livePulse', () => ({ getLivePulseItems: jest.fn(async () => ({ ok: true, items: [] })) }));
jest.mock('../../../src/services/meetups.ts', () => ({ createMeetup: jest.fn(async () => ({ ok: true, data: { id: 'm1' } })), getMeetup: jest.fn(), NO_ANSWER: 'no_answer' }));
// NOTE: as above
jest.mock('../../../src/services/mapObservations.ts', () => ({
  submitMapObservation: jest.fn(async () => ({ ok: true, enabled: true, accepted: 1, observationId: 'o1' })),
}));
jest.mock('../../../src/features/map/telemetry/mapTelemetry', () => ({
  ...jest.requireActual('../../../src/features/map/telemetry/mapTelemetry'),
  emitMapEvent: jest.fn(),
}));
// NOTE: as above
jest.mock('../../../src/hooks/useMapEntities', () => ({
  useMapEntities: () => ({
    entities: require('../../../src/types/mapTypes.ts').mapObjectsToEntities(mockObjects), objects: mockObjects, liveEnrichment: null,
    loading: false, error: null, refresh: () => {}, source: 'gateway',
  }),
}));
// NOTE: intentional stubs — the bar belongs to Compass; the map itself needs a graphics chip, so it hands out its gestures.
jest.mock('../../../src/components/map/AskCompassBar', () => ({ AskCompassBar: () => null }));
jest.mock('../../../src/components/discovery/DiscoveryMapView', () => {
  const { View } = require('react-native');
  const gestures: Record<string, unknown> = {};
  return { __gestures: gestures, DiscoveryMapView: (props: Record<string, unknown>) => { Object.assign(gestures, props); return <View testID="map-view" />; } };
});

const WORDS = {
  vi: {
    chip: 'Dành cho bạn', crowd: 'Rất đông · Đang đông dần', share: 'Chia sẻ', shared: 'Xem Cộng Cà Phê trên Portava nhé!',
    report: 'Báo cáo', question: 'Ở đây đông đến mức nào?', answer: 'Đông',
    spot: 'Gần 16.05°B, 108.22°Đ', meetHere: 'Hẹn gặp ở đây', friends: 'Bạn bè', create: 'Tạo điểm hẹn', pin: 'Vị trí đã ghim',
  },
  ar: {
    chip: 'لك', crowd: 'مزدحم جدًا · يزداد ازدحامًا', share: 'مشاركة', shared: 'إليك Cộng Cà Phê على Portava!',
    report: 'إبلاغ', question: 'ما مدى الازدحام؟', answer: 'مزدحم',
    spot: 'بالقرب من 16.05° شمالًا، 108.22° شرقًا', meetHere: 'اللقاء هنا', friends: 'الأصدقاء', create: 'إنشاء نقطة اللقاء', pin: 'موقع مثبَّت',
  },
};

describe.each(['vi', 'ar'] as const)('the map in %s', (locale) => {
  const words = WORDS[locale];
  // NOTE: a window without height. The place sheet cannot be drawn in another one while React Native checks its ranges
  // (see LivePlaceSheet.contributionGate.component.test.tsx), and nothing here depends on where a thing stands.
  const app = inLanguage(locale, () => (jest.spyOn((require('react-native') as typeof import('react-native')).Dimensions, 'get').mockReturnValue({ width: 390, height: 0, scale: 2, fontScale: 1 }), {
    Screen: (require('../index.tsx') as typeof import('../index.tsx')).default,
    ...require('../../../src/components/map/LivePlaceSheet.tsx') as typeof import('../../../src/components/map/LivePlaceSheet.tsx'),
    ...require('../../../src/i18n/index.ts') as typeof import('../../../src/i18n/index.ts'), ...require('../../../src/lib/location/shownPlace.ts') as typeof import('../../../src/lib/location/shownPlace.ts'),
    gestures: require('../../../src/components/discovery/DiscoveryMapView').__gestures as {
      onSelectEntity: (entity: unknown) => void; onLongPressMap: (press: { lat: number; lng: number; screenX: number; screenY: number }) => void;
    },
    entity: require('../../../src/types/mapTypes.ts').mapObjectsToEntities(mockObjects)[0],
    sent: {
      ...require('../../../src/services/mapObservations.ts') as { submitMapObservation: jest.Mock },
      ...require('../../../src/services/meetups.ts') as { createMeetup: jest.Mock },
      ...require('../../../src/features/map/telemetry/mapTelemetry') as { emitMapEvent: jest.Mock },
    },
    Share: (require('react-native') as typeof import('react-native')).Share,
    ...require('expo-router') as { router: { push: jest.Mock } },
  }));

  it('shows a place, shares it and reports about it with the codes of the English app', async () => {
    const { Screen, render, screen, act, fireEvent, waitFor, englishOnScreen, gestures, entity, sent, Share } = app();
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    await render(<Screen />);
    expect(await screen.findByText(words.chip, {}, SLOW)).toBeTruthy();
    expect(englishOnScreen('map')).toEqual([]);

    await act(async () => gestures.onSelectEntity(entity));
    expect(await screen.findByText(words.crowd, {}, SLOW)).toBeTruthy();
    expect(englishOnScreen('map')).toEqual([]);

    await fireEvent.press(screen.getAllByLabelText(words.share).at(-1)!); // the sheet's own, in front of the map's
    await waitFor(() => expect(share).toHaveBeenCalled(), SLOW);
    expect(share.mock.calls[0][0]).toEqual({ message: words.shared, url: expect.stringMatching(/^https:\/\/[^/]+\/place\/p1$/) });

    await fireEvent.press(screen.getAllByLabelText(words.report).at(-1)!);
    expect(await screen.findByText(words.question, {}, SLOW)).toBeTruthy();
    expect(englishOnScreen('map')).toEqual([]);
    await fireEvent.press(screen.getByText(words.answer));
    await waitFor(() => expect(sent.submitMapObservation).toHaveBeenCalled(), SLOW);
    expect(sent.submitMapObservation).toHaveBeenCalledWith('place:p1', 'place', expect.objectContaining({ kind: 'crowd_level', value: 'busy' }));
    await waitFor(() => expect(screen.queryByText(words.question)).toBeNull(), SLOW); // the page closes the sheet when a report is on its way
    expect(englishOnScreen('map')).toEqual([]);
  });

  it('tells the statistics codes and not the words on the sheet', async () => {
    const { LivePlaceSheet, render, screen, sent } = app();
    await render(<LivePlaceSheet object={PLACE} initialSnap="half" onClose={() => {}} />);
    expect(screen.getByText(words.crowd)).toBeTruthy();
    expect(sent.emitMapEvent).toHaveBeenCalledWith('live_state_viewed', expect.objectContaining({ activity: 'very_busy', trend: 'getting_busier' }));
  });

  it('names a spot on the bare map in its own words and saves a meeting there', async () => {
    const { Screen, render, screen, act, fireEvent, waitFor, englishOnScreen, withoutMarks, shownName, gestures, sent, router } = app();
    await render(<Screen />);
    await screen.findByTestId('map-view', {}, SLOW);
    await act(async () => gestures.onLongPressMap({ lat: 16.05, lng: 108.22, screenX: 180, screenY: 400 }));
    expect(withoutMarks((await screen.findByTestId('map-long-press-title', {}, SLOW)).props.children)).toBe(words.spot);
    expect(englishOnScreen('map')).toEqual([]);

    await fireEvent.press(screen.getByTestId('map-long-press-meet_here'));
    await fireEvent.press(await screen.findByText(words.friends, {}, SLOW));
    expect(englishOnScreen('map')).toEqual([]);
    await fireEvent.press(screen.getByLabelText(words.create));
    await waitFor(() => expect(sent.createMeetup).toHaveBeenCalled(), SLOW);
    // The name is a text of ours that others will read, so it is sent in English and said in the language of each reader.
    expect(sent.createMeetup.mock.calls[0][0]).toEqual({ title: 'Dropped pin', locationName: 'Dropped pin', visibility: 'friends' });
    expect(shownName('Dropped pin')).toBe(words.pin);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/meetup/m1'), SLOW);
  });
});
