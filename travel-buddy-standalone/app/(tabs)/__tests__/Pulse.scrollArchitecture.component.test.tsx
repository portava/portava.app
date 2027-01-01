/** Landing page scroll and data ownership. */
import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';

// NOTE: exhaustive by design — a reader of a working app. Without a backend the page is a preview, and shows no city sections at all.
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => ({ configured: true, isAuthed: false, userId: null }),
}));

// ── Reanimated ────────────────────────────────────────────────────────────────
jest.mock('react-native-reanimated', () => {
  const RN = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: { View: RN.View, ScrollView: RN.ScrollView, createAnimatedComponent: (component: unknown) => component },
    useAnimatedStyle: () => ({}),
    // The moving top of Pulse has one frame callback. Here it never runs.
    useSharedValue: (v: unknown) => ({ value: v, get: () => v, set: () => {} }),
    useFrameCallback: () => ({ setActive: () => {}, isActive: false, callbackId: 0 }),
    useAnimatedReaction: () => {},
    interpolate: (_v: number, _in: number[], out: number[]) => out[0],
    makeMutable: (v: number) => ({ value: v }),
    withSpring: (v: number) => v,
    runOnJS: (fn: any) => fn,
    useReducedMotion: () => false,
  };
});

// ── Safe-area ─────────────────────────────────────────────────────────────────
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: any) => children,
}));

// NOTE: all src/ modules are 3 directories up from app/(tabs)/__tests__/.
// Path: __tests__ → (tabs) → app → package-root → src/

// ── Nav-bar collapse ──────────────────────────────────────────────────────────
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => () => {},
  navBarProgress: { value: 0 },
  NAV_BAR_FILLER_HEIGHT: 96,
}));

// ── expo-router ───────────────────────────────────────────────────────────────
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useFocusEffect: (cb: () => void) => { cb(); },
}));

// ── Screen timing / snapshot cache — stub ─────────────────────────────────────
// index.tsx gained useScreenTiming + useSnapshotCache. The real useScreenTiming
// calls setEpoch() inside useFocusEffect, which this file's synchronous
// useFocusEffect mock runs during render → "Too many re-renders". Stub both to
// inert values (not under test here).
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useScreenTiming', () => ({
  useScreenTiming: () => ({ markFirstContent: () => {}, epoch: 0 }),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useSnapshotCache', () => ({
  useSnapshotCache: () => ({ snapshot: null, isStale: false, save: () => {}, clear: () => {} }),
}));

// ── Comment count store ───────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/lib/commentCountStore', () => ({
  getCommentCountSnapshot: () => new Map(),
  subscribeCommentCount:   () => () => {},
}));

// ── ScreenErrorBoundary — passthrough ─────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('@/components/ScreenErrorBoundary', () => ({
  ScreenErrorBoundary: ({ children }: any) => children,
}));

const mockRefreshCity = jest.fn();
const mockOpenCityPicker = jest.fn();

// ── Feed / city-pulse hooks ───────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useCityPulse', () => ({
  useCityPulse: jest.fn(() => ({
    buckets: { fitsAvailability: [], openNearby: [], flexible: [] },
    events: [],
    status: 'not_set',
    refresh: mockRefreshCity,
  })),
}));

// A wall feed read is a regression even when its cards are hidden.
const mockWallFeed = jest.fn();
const mockFollowingFeed = jest.fn();
// NOTE: intentional stubs — detect any request to mount either post feed.
jest.mock('../../../src/hooks/usePulseFeed', () => ({ usePulseFeed: () => mockWallFeed() }));
jest.mock('../../../src/hooks/usePosts', () => ({ useFollowingFeed: () => mockFollowingFeed() }));

jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({
  useRentABuddyFlag: () => ({ enabled: false }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useCircleFlag', () => ({
  useCircleFlag: () => ({ enabled: false }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useLivePulse', () => ({
  useLivePulse: () => ({ refresh: jest.fn() }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/intelligence', () => ({
  fetchPreferences: jest.fn().mockResolvedValue({ ok: false }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    setSessionLocation: jest.fn(),
    clearSessionLocation: jest.fn(),
    locationState: {
      place: { city: 'Cebu City' },
      coords: null,
    },
    openCityPicker: mockOpenCityPicker,
  }),
}));

// ── PulseHeader — kept for import compat (index.tsx no longer imports it) ─────
// NOTE: intentional stub — PulseHeader was replaced by AppHeader; kept so any
// residual transitive import doesn't crash the test suite.
jest.mock('../../../src/components/PulseHeader', () => ({
  PulseHeader: () => null,
}));

// ── AppHeader — sentinel stub ─────────────────────────────────────────────────
// Renders a Text node so toJSON tree-walking can confirm AppHeader appears
// as a direct sibling ABOVE the FlatList (fixed-header position, same as
// the old PulseHeader). Overflow actions not under test here.
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ui/AppHeader.tsx', () => ({
  AppHeader: () => {
    const { Text } = require('react-native');
    return <Text>__AppHeaderSentinel__</Text>;
  },
  OVERLAY_HEADER_HEIGHT: 44,
}));

// ── LivePulseRail — sentinel stub ─────────────────────────────────────────────
// Renders a Text node inside ListHeaderComponent so we can confirm the header
// content appears INSIDE the FlatList ScrollView.
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/LivePulseRail', () => ({
  LivePulseRail: () => {
    const { Text } = require('react-native');
    return <Text>__LivePulseRailSentinel__</Text>;
  },
}));

// ── Other heavy UI sub-components ─────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PulseFits',               () => ({ FitsCard: () => null, FlexibleStrip: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PulseFeedCard',           () => ({ PulseFeedCard:          () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PulseCreate',             () => ({ PulseFilterSheet: () => null, UnifiedPostComposer: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/primitives',              () => ({ TravelEmptyState:        () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/LocationPermissionPrompt',() => ({ LocationPermissionPrompt: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ManualCityPicker',        () => ({ ManualCityPicker:        () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({ LayoverModeSheet:       jest.fn(() => null) }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/layover/ActiveLayoverPill',() => ({ ActiveLayoverPill:      () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PeopleYouMayKnow',        () => ({ PeopleYouMayKnow:        () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/CircleCompassSuggestions', () => ({ CircleCompassSuggestions: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ui',                      () => ({ Chip:                    () => null }));

// ── Tree-walking helpers ───────────────────────────────────────────────────────

function findScrollViews(node: any): any[] {
  if (!node || typeof node !== 'object') return [];
  const res: any[] = [];
  if (node.type === 'ScrollView' || node.type === 'RCTScrollView') res.push(node);
  for (const child of (node.children ?? [])) res.push(...findScrollViews(child));
  return res;
}

function subtreeHasText(node: any, text: string): boolean {
  if (typeof node === 'string') return node === text || node.includes(text);
  if (!node || typeof node !== 'object') return false;
  return (node.children ?? []).some((c: any) => subtreeHasText(c, text));
}

// ── Tests ─────────────────────────────────────────────────────────────────────

it('keeps the header and Live Pulse rail in the overview scroll container', async () => {
  const Pulse = require('../index.tsx').default;
  const screen = await render(<Pulse />);
  const views = findScrollViews(screen.toJSON());
  expect(views.some(view => subtreeHasText(view, '__AppHeaderSentinel__') &&
    subtreeHasText(view, '__LivePulseRailSentinel__'))).toBe(true);
});

it('opens Pulse without rendering or loading a post wall', async () => {
  const Pulse = require('../index.tsx').default;
  const screen = await render(<Pulse />);
  expect(screen.getByText('__LivePulseRailSentinel__')).toBeTruthy();
  expect(screen.queryByText('Pulse Wall')).toBeNull();
  expect(mockWallFeed).not.toHaveBeenCalled();
  expect(mockFollowingFeed).not.toHaveBeenCalled();
});


it('opens Trips and Events from the landing page even when there are no live cards', async () => {
  const Pulse = require('../index.tsx').default;
  const { router } = require('expo-router');
  const screen = await render(<Pulse />);
  await fireEvent.press(screen.getByText('My trips'));
  expect(router.push).toHaveBeenCalledWith('/(tabs)/trips');
  await fireEvent.press(screen.getByText('Events'));
  expect(router.push).toHaveBeenCalledWith('/(tabs)/events');
});


it('uses the explicit interests returned by the preference owner', async () => {
  const Pulse = require('../index.tsx').default;
  const { fetchPreferences } = require('../../../src/services/intelligence');
  const { useCityPulse } = require('../../../src/hooks/useCityPulse');
  fetchPreferences.mockResolvedValueOnce({ ok: true, data: {
    explicit: { interests: [' Culture ', 'Food'] }, inferred: { categoryAffinities: { nightlife: 5 } },
  } });
  await render(<Pulse />);
  const options = useCityPulse.mock.lastCall[0];
  expect(options.interests).toEqual(['culture', 'food']);
  expect(options.categoryAffinities).toBeUndefined();
});


it('publishes preferences for the displayed city and refreshes its events', async () => {
  const Pulse = require('../index.tsx').default;
  const module = jest.requireActual<typeof import('../../../src/features/eventMenu/EventSession')>('../../../src/features/eventMenu/EventSession');
  const editor = jest.spyOn(module, 'EventSession');
  try {
    const view = await render(<Pulse />);
    expect(view.getByLabelText('Event preferences')).toBeTruthy();
    expect(editor.mock.lastCall![0].scope).toEqual({ surface: 'pulse', city: 'Cebu City' });
    editor.mock.lastCall![0].onPublished();
    expect(mockRefreshCity).toHaveBeenCalled();
  } finally {
    editor.mockRestore();
  }
});

it('opens the city picker, recovers city events and returns from the Layover sheet to Pulse', async () => {
  const Pulse = require('../index.tsx').default;
  const { useCityPulse } = require('../../../src/hooks/useCityPulse');
  const { LayoverModeSheet } = require('../../../src/components/layover/LayoverModeSheet');
  const base = useCityPulse.getMockImplementation();
  try {
    useCityPulse.mockImplementation(() => ({ ...base(), error: 'offline' }));
    const view = await render(<Pulse />);
    await fireEvent.press(view.getByLabelText('Change city'));
    expect(mockOpenCityPicker).toHaveBeenCalled();
    expect(view.getByText('City events are not loading')).toBeTruthy();
    await fireEvent.press(view.getByText('Try again'));
    expect(mockRefreshCity).toHaveBeenCalled();
    useCityPulse.mockImplementation(base);
    await view.rerender(<Pulse />);
    expect(view.queryByText('City events are not loading')).toBeNull();
    await fireEvent.press(view.getByText('Layover'));
    const sheet = LayoverModeSheet.mock.lastCall[0];
    expect(sheet).toMatchObject({ visible: true, initialCity: 'Cebu City' });
    const { act } = require('@testing-library/react-native');
    await act(async () => { sheet.onClose(); });
    expect(LayoverModeSheet.mock.lastCall[0].visible).toBe(false);
    expect(view.getByText('My trips')).toBeTruthy();
  } finally {
    useCityPulse.mockImplementation(base);
  }
});
