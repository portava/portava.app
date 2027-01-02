/** Hiding a Buddy moves focus to the next card, and to a control beside the list after the last. */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

const mockParams = { city: 'Cebu' };
// NOTE: observe the lists without the device stack.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => false },
  useRouter: () => ({ push: jest.fn() }),
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => unknown) => { require('react').useEffect(cb, []); },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
const mockSearch = jest.fn();
const mockNow = jest.fn();
// NOTE: only the reads these lists make.
jest.mock('../../../src/services/rentABuddy', () => ({
  getLaunchStatus: async () => ({ ok: false, error: 'not under test' }),
  getAvailableNow: () => mockNow(),
  searchBuddies: () => mockSearch(),
  saveBuddy: jest.fn(), unsaveBuddy: jest.fn(),
}));
jest.mock('../../../src/hooks/compass/useCompassFeedback', () => ({
  ...jest.requireActual('../../../src/hooks/compass/useCompassFeedback'),
  useCompassFeedback: () => ({ sendFeedback: async () => true }),
}));
// NOTE: the city is a precondition here.
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({
  GlobalPlacePicker: ({ onSelect }: { onSelect: (place: unknown) => void }) => {
    require('react').useEffect(() => { onSelect({ city: 'Cebu', name: 'Cebu', lat: 1, lng: 1 }); }, []);
    return null;
  },
}));
// NOTE: replace only the native focus bridge.
jest.mock('../../../src/platform/input-assistance/components/a11yFocus', () => ({
  ...jest.requireActual('../../../src/platform/input-assistance/components/a11yFocus'),
  moveAccessibilityFocusTo: jest.fn(() => true),
}));

import { expectSeparateAction } from '../../../src/__fixtures__/accessibilityGroup.ts';
import { moveAccessibilityFocusTo } from '../../../src/platform/input-assistance/components/a11yFocus';
import Landing from '../index';
import Marketplace from '../marketplace';

const buddy = (id: string) => ({
  id, userId: `user-${id}`, displayName: id, city: 'Cebu', country: 'PH', categories: ['city'], languages: ['English'],
  verified: true, verifiedAt: null, averageRating: 5, reviewCount: 1, hourlyRateUsd: 1, status: 'active', galleryUrls: [],
});
const none = { ok: true, data: { buddies: [], total: 0 } };
const two = { ok: true, data: { buddies: [buddy('Ana'), buddy('Ben')], total: 2 } };
const focus = jest.mocked(moveAccessibilityFocusTo);
const later = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

/** Touchable boxes with nothing inside them. */
const emptyControls = (node: any): number => !node || typeof node === 'string' ? 0
  : (node.props.onClick && !(node.children ?? []).length ? 1 : 0)
    + (node.children ?? []).reduce((sum: number, child: any) => sum + emptyControls(child), 0);

/** A focus target's label, or the text written inside it. */
const says = (node: any): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(says).join('');
  return node?.props ? node.props.accessibilityLabel ?? says(node.props.children) : '';
};

beforeEach(() => { jest.useFakeTimers(); focus.mockClear(); });
afterEach(() => { jest.useRealTimers(); });

it.each([
  ['top Buddies', Landing, two, none, 'Saved Buddies'],
  ['available Buddies', Landing, none, two, 'Saved Buddies'],
  ['marketplace', Marketplace, two, none, '2 Buddies in Cebu'],
])('keeps focus in the %s list', async (_, Screen, found, now, beside) => {
  mockSearch.mockResolvedValue(found);
  mockNow.mockResolvedValue(now);
  await render(<Screen />);
  await later(1500);
  const menus = () => screen.getAllByLabelText('More options');
  expect(menus()).toHaveLength(2);
  // No card or wrapper may swallow the controls inside it.
  for (const name of ['More options', 'Book', 'View Profile']) for (const control of screen.getAllByRole('button', { name })) expectSeparateAction(control);
  const hideFirst = async () => {
    focus.mockClear();
    await fireEvent.press(menus()[0]!);
    await fireEvent.press(screen.getByText('Not interested'));
    await later(700);
    expect(focus).toHaveBeenCalledTimes(1);
    return says(focus.mock.calls[0]![0]);
  };
  expect(await hideFirst()).toBe('More options');
  expect(menus()).toHaveLength(1);
  // The hidden Buddy leaves nothing behind that still opens a profile.
  expect(screen.queryByText('Ana')).toBeNull();
  expect(emptyControls(screen.container)).toBe(0);
  expect(await hideFirst()).toContain(beside);
});
