/**
 * Buddy home opened by a block: Android leaves TalkBack on an unnamed view, so
 * the screen asks for focus on Back once the window has settled.
 */
import React from 'react';
import { act, cleanup, render } from '@testing-library/react-native';
import { AccessibilityInfo, AppState, Platform } from 'react-native';
import { moveAccessibilityFocusTo } from '../../../src/platform/input-assistance/components/a11yFocus.ts';
import { announceResult, _resetMenuAnnouncementsForTests } from '../../../src/components/interaction/menuAnnouncements.ts';
import { currentDiscoveryScope } from '../../../src/services/discoveryViewerScope.ts';
import RentABuddyLanding from '../index';

let mockParams: Record<string, string> = {};
// NOTE: intentional stub — navigation is not under test.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => false },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => unknown) => { require('react').useEffect(cb, []); },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: replace only the native focus bridge.
jest.mock('../../../src/platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../../src/platform/input-assistance/components/a11yFocus.ts'),
  moveAccessibilityFocusTo: jest.fn(() => true),
}));
// NOTE: intentional stub — the only reads this screen makes.
jest.mock('../../../src/services/rentABuddy', () => ({
  getAvailableNow: jest.fn().mockResolvedValue({ ok: false }),
  searchBuddies: jest.fn().mockResolvedValue({ ok: false }),
  getLaunchStatus: jest.fn().mockResolvedValue({ ok: false }),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/BuddyCard', () => ({ BuddyCard: () => null, BuddyCardSkeleton: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({ GlobalPlacePicker: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/rentBuddy/OfflineMeetingCard', () => ({ OfflineMeetingCard: () => null }));

const focus = jest.mocked(moveAccessibilityFocusTo);
const announce = jest.mocked(AccessibilityInfo.announceForAccessibilityWithOptions);
const later = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
const native = Platform.OS;
beforeEach(() => {
  jest.useFakeTimers();
  Platform.OS = 'android';
  mockParams = { afterBlock: '1' };
  _resetMenuAnnouncementsForTests();
  focus.mockClear(); announce.mockClear();
});
afterEach(async () => { await cleanup(); jest.useRealTimers(); Platform.OS = native; });

it('focuses Back once the window has settled, then speaks the result', async () => {
  const listen = jest.mocked(AppState.addEventListener).mockClear();
  await render(<RentABuddyLanding />);
  announceResult('Ana blocked', currentDiscoveryScope().viewer);
  await later(700);
  await act(async () => { for (const [event, handler] of listen.mock.calls) if (event === 'focus') (handler as () => void)(); });
  await later(1799);
  expect(focus).not.toHaveBeenCalled();
  await later(1);
  expect(focus.mock.calls.map(([node]) => (node as any).props.accessibilityLabel)).toEqual(['Back']);
  expect(announce).not.toHaveBeenCalled();
  await later(1200);
  expect(announce.mock.calls).toEqual([['Ana blocked', { queue: true }]]);
});

it('leaves focus alone when opened any other way', async () => {
  mockParams = {};
  await render(<RentABuddyLanding />);
  await later(5000);
  expect(focus).not.toHaveBeenCalled();
});

it('leaves iOS to place focus itself', async () => {
  Platform.OS = 'ios';
  await render(<RentABuddyLanding />);
  await later(5000);
  expect(focus).not.toHaveBeenCalled();
});
