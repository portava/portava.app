/**
 * The title and the way back of a page stand clear of the clock and can be used in every state. Only an iPhone sheet
 * begins below the clock by itself. Node lays nothing out, so the room above the title is what is checked.
 */
import React from 'react';
import { Platform, StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

const CLOCK = 59;
let mockParams: Record<string, string> = {};
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'), useLocalSearchParams: () => mockParams,
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn() },
}));
jest.mock('../../src/services/appeals', () => ({
  ...jest.requireActual('../../src/services/appeals'), getMyAppeals: async () => ({ appeals: [] }), getMyRestrictions: async () => [],
}));
jest.mock('../../src/services/reviews', () => ({
  ...jest.requireActual('../../src/services/reviews'), getMyReview: () => new Promise(() => {}),
}));
jest.mock('../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../src/context/SessionContext'), useSession: () => ({ isAuthed: true, userId: 'u1' }),
}));
// NOTE: intentionally exhaustive — the number comes from native code (MLS) that jest does not have.
jest.mock('../../src/lib/mlsSession.ts', () => ({ deriveSafetyNumberForThread: async () => '1234567890'.repeat(6) }));
// NOTE: intentionally exhaustive — the key store is native as well and is not asked here.
jest.mock('../../src/lib/cryptoIdentity.ts', () => ({ getIdentityPublicKey: async () => null }));

import Appeals from '../appeals';
import Review from '../review/[entityType]/[entityId]';
import SafetyNumber from '../safety-number';

const canGoBack = jest.mocked(router.canGoBack), own = Platform.OS;
beforeEach(() => { mockParams = {}; jest.clearAllMocks(); canGoBack.mockReturnValue(true); });
afterEach(() => { Platform.OS = own; });

/** The room above a text: what the boxes around it ask for on top. */
function roomAbove(title: string, found: unknown = screen.getByText(title)) {
  let room = 0;
  for (let n: any = found; n; n = n.parent) { const s = StyleSheet.flatten(n.props.style) as any; room += Number(s?.paddingTop ?? 0); }
  return room;
}

it('the appeals page', async () => {
  await render(<Appeals />);
  expect(roomAbove('Appeals')).toBeGreaterThanOrEqual(CLOCK);
  await fireEvent.press(screen.getByLabelText('Back'));
  expect(router.back).toHaveBeenCalledTimes(1);
  canGoBack.mockReturnValue(false); // opened by a link: nothing lies below
  await fireEvent.press(screen.getByLabelText('Back'));
  expect(router.replace).toHaveBeenCalledWith('/(tabs)');
});

it.each([['a review of an event', 'event'], ['a review of a place that is still being read', 'place']])('%s', async (_what, entityType) => {
  mockParams = { entityType, entityId: 'e1', entityName: 'Lab' };
  await render(<Review />);
  expect(screen.queryByText('Submit Review') === null).toBe(entityType === 'place');
  // Its headline is drawn in two parts and spoken as one.
  expect(roomAbove('Leave a Review', screen.getByRole('header', { name: 'Leave a Review' }))).toBeGreaterThanOrEqual(CLOCK);
  await fireEvent.press(screen.getByLabelText('Back'));
  expect(router.back).toHaveBeenCalledTimes(1);
});

it.each([
  ['an iPhone, as a sheet', 'ios', true, 16],
  ['an iPhone, as the first page', 'ios', false, CLOCK + 16],
  ['Android, where the page fills the screen', 'android', true, CLOCK + 16],
] as const)('the safety number on %s', async (_what, os, pageBelow, room) => {
  Platform.OS = os; canGoBack.mockReturnValue(pageBelow); mockParams = { peerName: 'Bea', threadId: 't1' };
  await render(<SafetyNumber />);
  await screen.findAllByText('12345 67890');
  expect(roomAbove('Safety Number')).toBe(room);
});
