/**
 * Circle. Blocking someone removes their row, and with it the button that
 * opened the menu. Screen reader focus moves to the nearest remaining row, or
 * to the selected tab when no row is left.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
// NOTE: intentionally exhaustive — use the real observer with a synthetic signed-in owner.
jest.mock('../../src/lib/supabase.ts', () => require('../../src/services/__tests__/observedAuthStub.ts'));
import { setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../src/services/__tests__/observedOwnerSessionFixture.ts';
beforeEach(() => {
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 'picker');
});
afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});
import { act, render, screen, fireEvent } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';
import { moveAccessibilityFocusTo } from '../../src/platform/input-assistance/components/a11yFocus.ts';

// NOTE: replace only the native focus bridge.
jest.mock('../../src/platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../src/platform/input-assistance/components/a11yFocus.ts'),
  moveAccessibilityFocusTo: jest.fn(() => true),
}));
// NOTE: intentionally exhaustive. No account writes.
jest.mock('../../src/services/blocks.ts', () => ({ blockUser: jest.fn(async () => ({ ok: true })) }));

// NOTE: intentionally exhaustive — no trip param; router is a stub.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({}),
}));

const mockFollowing = jest.fn();
const mockFollowers = jest.fn();
// NOTE: intentionally exhaustive — the two reads the Circle screen makes.
jest.mock('../../src/services/follows', () => ({
  getMyFollowing: (...a: unknown[]) => mockFollowing(...a),
  getMyFollowers: (...a: unknown[]) => mockFollowers(...a),
}));
// NOTE: intentionally exhaustive — invites, trips and chat are not opened here.
jest.mock('../../src/services/friends', () => ({ sendTripInvite: jest.fn() }));
// NOTE: intentionally exhaustive — no trip param, so getTrip is never called.
jest.mock('../../src/services/trips', () => ({ getTrip: jest.fn() }));
// NOTE: intentionally exhaustive — Circle Chat is not opened here.
jest.mock('../../src/services/messaging', () => ({ openCircleChat: jest.fn() }));
// NOTE: intentionally exhaustive — age settings are read and left closed.
jest.mock('../../src/services/circleAgeSettings', () => ({
  getMyCircleAgeSettings: jest.fn(() => Promise.resolve({ ok: true, data: null })),
  updateCircleAgeSettings: jest.fn(),
}));
// NOTE: intentionally exhaustive — no availability in these cases.
jest.mock('../../src/services/availability', () => ({
  getCircleAvailability: jest.fn(() => Promise.resolve({ ok: true, data: { members: [] } })),
}));
let mockSessionRevision = 1;
// NOTE: intentionally exhaustive — signed in, configured.
jest.mock('../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: 'me', isAuthed: true, configured: true, sessionRevision: mockSessionRevision }),
}));
// NOTE: a live block list without the network load. A confirmed block hides the row, as in the app.
jest.mock('../../src/context/BlockedIdsContext', () => {
  const React = jest.requireActual('react');
  const Ctx = React.createContext(null);
  return {
    useBlockedIds: () => React.useContext(Ctx),
    BlockedIdsProvider: ({ children }: any) => {
      const [blockedIds, set] = React.useState(new Set());
      const addBlock = (id: string) => set((prev: Set<unknown>) => new Set([...prev, id]));
      return React.createElement(Ctx.Provider, { value: { blockedIds, blockerIds: new Set(), addBlock } }, children);
    },
  };
});
// NOTE: intentional stub — header chrome is not under test.
jest.mock('../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));
// NOTE: intentional stub — availability UI is not under test.
jest.mock('../../src/components/AvailabilityGrid', () => ({ AvailabilityGrid: () => null }));
// NOTE: intentional stub — availability UI is not under test.
jest.mock('../../src/components/BestDaysBanner', () => ({ BestDaysBanner: () => null }));
// NOTE: intentional stub — the meetup sheet stays closed.
jest.mock('../../src/components/MeetupCreationSheet', () => ({ MeetupCreationSheet: () => null }));
let mockHighlights = false;
// NOTE: intentional stub — the highlight viewer stays closed.
jest.mock('../../src/components/HighlightViewer', () => ({ HighlightViewer: () => null }));
// NOTE: intentionally exhaustive — the real hook reads the API. No highlights unless a case asks for them.
jest.mock('../../src/hooks/useHighlightRingState', () => ({ useHighlightRingState: () => ({ hasActive: mockHighlights, allViewed: false, highlights: [] }) }));
// NOTE: intentional stub — the row's interactive name/avatar/menu are not under test.
jest.mock('../../src/components/interaction/UserAvatarButton', () => ({ UserAvatarButton: () => null }));
// NOTE: intentional stub — the row's interactive name/avatar/menu are not under test.
jest.mock('../../src/components/interaction/UserNameButton', () => {
  const { Text } = jest.requireActual('react-native');
  return { UserNameButton: ({ name, handle }: { name?: string; handle?: string }) => <Text>{name ?? handle}</Text> };
});
// NOTE: intentionally exhaustive — the nav-bar collapse needs Reanimated internals.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => jest.fn(), NavBarFiller: () => null }));
// NOTE: intentionally exhaustive — a fixed inset.
jest.mock('../../src/hooks/useBottomInset', () => ({ usePlainBottomInset: () => 0 }));
// NOTE: intentional stub — the members panel reads the API.
jest.mock('../../src/components/circle/MyCircleMembersPanel', () => ({ MyCircleMembersPanel: () => null }));
// NOTE: intentional stub — the joined circles are read from the API (circle.joinedCircleChat has them).
jest.mock('../../src/components/circle/JoinedCirclesPanel', () => ({ JoinedCirclesPanel: () => null }));

import CircleScreen from '../circle';
import { BlockedIdsProvider } from '../../src/context/BlockedIdsContext';

const person = (id: string, name: string) => ({ id, name, handle: id, avatarUrl: null });
const focus = moveAccessibilityFocusTo as jest.Mock;
const announce = AccessibilityInfo.announceForAccessibilityWithOptions as jest.Mock;
const more = (name: string) => screen.getByRole('button', { name: `More options for ${name}` });

beforeEach(() => {
  jest.clearAllMocks();
  mockFollowers.mockResolvedValue({ ok: true, data: [] });
  mockFollowing.mockResolvedValue({ ok: true, data: [person('a', 'Ana'), person('b', 'Ben'), person('c', 'Cy')] });
});
afterEach(() => { jest.useRealTimers(); });

async function block(name: string) {
  focus.mockClear();
  await fireEvent.press(more(name));
  const { Platform } = require('react-native');
  const native = Platform.OS;
  // The Jest Modal has no native dismissal event, so open the sheet the Android way.
  Platform.OS = 'android';
  await fireEvent.press(screen.getByRole('button', { name: 'Block' }));
  Platform.OS = native;
  jest.useFakeTimers();
  await fireEvent.press(screen.getByRole('button', { name: 'Block' }));
  await act(async () => { jest.advanceTimersByTime(2000); });
  jest.useRealTimers();
  expect(screen.queryByRole('button', { name: `More options for ${name}` })).toBeNull();
}

it('the ring of each person says whose highlights it opens', async () => {
  mockHighlights = true;
  try {
    await render(<BlockedIdsProvider><CircleScreen /></BlockedIdsProvider>);
    expect(await screen.findByRole('button', { name: 'Open highlights for Ben' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open highlights for Cy' })).toBeTruthy();
  } finally { mockHighlights = false; }
});

it('somebody who shows no name has one line, "@handle", and is spoken of the same way', async () => {
  mockHighlights = true;
  mockFollowing.mockResolvedValue({ ok: true, data: [{ id: 'l', name: null, handle: 'lab_ana', avatarUrl: null }, person('b', 'Ben')] });
  try {
    await render(<BlockedIdsProvider><CircleScreen /></BlockedIdsProvider>);
    expect(await screen.findByRole('button', { name: 'Open highlights for @lab_ana' })).toBeTruthy();
    expect(more('@lab_ana')).toBeTruthy();
    // The name button is a stub that prints no name, so the only "@lab_ana" text would be a second line.
    expect(screen.queryByText('@lab_ana')).toBeNull();
    expect(screen.getByText('@b')).toBeTruthy();
  } finally { mockHighlights = false; }
});

it('moves to the next row, then the previous one, then the selected tab', async () => {
  await render(<BlockedIdsProvider><CircleScreen /></BlockedIdsProvider>);
  await screen.findByRole('button', { name: 'More options for Ben' });

  await block('Ben');
  expect(focus).toHaveBeenCalledTimes(1);
  expect(focus.mock.lastCall![0].props.accessibilityLabel).toBe('More options for Cy');
  expect(announce.mock.calls).toEqual([['Ben blocked', { queue: true }]]);
  expect(announce.mock.invocationCallOrder[0]).toBeGreaterThan(focus.mock.invocationCallOrder[0]);

  await block('Cy');
  expect(focus).toHaveBeenCalledTimes(1);
  expect(focus.mock.lastCall![0].props.accessibilityLabel).toBe('More options for Ana');

  await block('Ana');
  expect(focus).toHaveBeenCalledTimes(1);
  expect(focus.mock.lastCall![0].props.testID).toBe('circle-tab-circle');
});

it.each(['ready', 'loading', 'empty', 'followers', 'new session'])('returns Android focus once when the new private list is %s', async state => {
  const { Platform } = require('react-native');
  const { blockUser } = require('../../src/services/blocks.ts');
  const { invalidateDiscoveryCaches } = require('../../src/services/discoveryViewerScope.ts');
  const original = Platform.OS;
  try {
    Platform.OS = 'android';
    await render(<BlockedIdsProvider><CircleScreen /></BlockedIdsProvider>);
    await screen.findByRole('button', { name: 'More options for Ben' });
    if (state === 'followers') {
      mockFollowers.mockResolvedValue({ ok: true, data: [person('b', 'Ben'), person('d', 'Dan')] });
      await act(async () => { invalidateDiscoveryCaches(); });
      await fireEvent.press(screen.getByTestId('circle-tab-followers'));
      await screen.findByRole('button', { name: 'More options for Dan' });
    }
    blockUser.mockImplementationOnce(async () => {
      if (state === 'new session') mockSessionRevision++;
      if (state === 'followers') mockFollowers.mockResolvedValue({ ok: true, data: [person('d', 'Dan')] });
      if (state === 'loading') mockFollowing.mockImplementationOnce(() => new Promise(() => {}));
      else mockFollowing.mockResolvedValue({ ok: true, data: state === 'empty' ? [] : [person('a', 'Ana'), person('c', 'Cy')] });
      invalidateDiscoveryCaches();
      return { ok: true };
    });
    await block('Ben');
    expect(mockFollowing.mock.calls.length).toBeGreaterThan(1);
    if (state === 'new session') {
      expect(focus).not.toHaveBeenCalled();
      return;
    }
    expect(focus).toHaveBeenCalledTimes(1);
    const target = focus.mock.lastCall![0].props;
    if (state === 'ready') expect(target.accessibilityLabel).toBe('More options for Cy');
    else if (state === 'followers') expect(target.accessibilityLabel).toBe('More options for Dan');
    else expect(target.testID).toBe('circle-tab-circle');
  } finally {
    Platform.OS = original;
  }
});
