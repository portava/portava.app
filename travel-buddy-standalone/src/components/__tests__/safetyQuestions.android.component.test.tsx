/**
 * Two safety acts on Android whose question has more than three buttons: Block in a circle, and
 * who may see the own area. The real components and React Native's real Alert, in front of a model
 * of the phone's dialog (lib/__tests__/androidDialogs.ts); only what goes to the server is replaced.
 * Without lib/androidAlert.ts Block is not shown, and the question who may see the area has no Cancel.
 */
// NOTE: Modal Proxy, hoisted above the imports: the card's own sheets render at once.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const R = require('react');
  const MockModal = ({ children, visible }: { children: React.ReactNode; visible: boolean }) => (visible ? R.createElement(actual.View, null, children) : null);
  return new Proxy(actual, { get: (target, prop, receiver) => (prop === 'Modal' ? MockModal : Reflect.get(target, prop, receiver)) });
});

import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (fn: () => void) => require('react').useEffect(fn, [fn]),
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
}));
jest.mock('../../services/blocks.ts', () => ({ ...jest.requireActual('../../services/blocks.ts'), blockUser: jest.fn() }));
jest.mock('../../services/safeReturn', () => ({
  ...jest.requireActual('../../services/safeReturn'),
  getSenderShares: jest.fn(async () => ({ shares: [], next: null })), getSessionContacts: jest.fn(), startLiveShare: jest.fn(),
}));

import { installAndroidAlert } from '../../lib/androidAlert.ts';
import { android } from '../../lib/__tests__/androidDialogs.ts';
import { CircleMemberRow } from '../circle/CircleMemberRow.tsx';
import { ActiveSafeReturnCard } from '../safeReturn/ActiveSafeReturnCard.tsx';
import { blockUser } from '../../services/blocks.ts';
import { getSessionContacts, startLiveShare } from '../../services/safeReturn.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

let now = Date.now();
beforeAll(() => { android.start(); installAndroidAlert(); });
beforeEach(() => {
  android.start();
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  setDiscoveryViewerFromSession('owner');
  seedObservedOwnerSession('owner', 'session');
});
afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  jest.restoreAllMocks();
});

/** An answer of a person who has read the question first. */
const answer = (text: string) => act(async () => { now += 1000; android.press(text); });

it('a member of the circle can be blocked', async () => {
  jest.mocked(blockUser).mockResolvedValue({ ok: true });
  await render(<CircleMemberRow member={{
    userId: 'b', username: 'bea', displayName: 'Bea', avatarUrl: null, status: 'active',
    statusLabel: null, visibilityMode: 'city_only', freshnessLabel: 'now', lastUpdatedAt: null,
    approximateLabel: null, venueLabel: null, publicLat: null, publicLng: null, isStale: false,
    canMessage: false, canViewProfile: true, safetyActionsAllowed: true, presenceAbsent: false,
  }} />);
  await fireEvent.press(screen.getByLabelText('More actions for Bea'));
  expect(android.shown()).toMatchObject({ title: 'Bea', rows: ['View profile', 'Hide from my Circle', 'Report', 'Block'], buttons: ['Cancel'] });
  await answer('Block');
  expect(android.shown()?.buttons).toEqual(['Cancel', 'Block']); // the question that was there before, with two buttons
  expect(blockUser).not.toHaveBeenCalled();
  await answer('Block');
  expect(blockUser).toHaveBeenCalledWith('b');
});

it('with three contacts the area is shared with the one who is chosen, and the question can be left', async () => {
  jest.mocked(getSessionContacts).mockResolvedValue(['Ana', 'Ben', 'Cleo'].map((name, i) => (
    { id: `c${i + 1}`, contactUserId: `user-${name}`, contactName: name, canReceiveLiveLocation: true })) as never);
  jest.mocked(startLiveShare).mockResolvedValue({ ok: true, share: { id: 'sh1', expiresAt: null }, recipientNotified: true } as never);
  const session = {
    id: 'sess-1', status: 'active', escalationLevel: 1, timerStartAt: new Date(now - 60_000).toISOString(), timerEndAt: new Date(now + 30 * 60_000).toISOString(),
    trustedCircleEnabled: true, liveShareEnabled: true, notifyHostEnabled: false, notifyTripCrewEnabled: false,
    planItemId: null, tripId: null, triggerReason: null, emergencyNote: null, closedAt: null, createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
  };
  await render(<ActiveSafeReturnCard session={session as never} />);
  const ask = async () => { await act(async () => { fireEvent.press(await screen.findByText('Share Location')); }); };

  await ask();
  expect(android.shown()).toMatchObject({ message: 'Choose a contact to share your approximate area with.', buttons: ['Cancel', 'Choose…'] });
  await answer('Choose…');
  expect(android.shown()).toMatchObject({ title: 'Share with…', rows: ['Ana', 'Ben', 'Cleo'], buttons: ['Cancel'] });
  await answer('Cancel');
  expect(android.shown()).toBeNull();
  expect(startLiveShare).not.toHaveBeenCalled();

  await ask();
  await answer('Choose…');
  await act(async () => { android.press('Ana'); }); // the second tap of a double tap on "Choose…"
  expect(startLiveShare).not.toHaveBeenCalled();
  await answer('Cleo');
  expect(jest.mocked(startLiveShare).mock.calls.map(([, contact]) => contact)).toEqual([{ recipientContactId: 'c3', reviewedRecipientUserId: 'user-Cleo' }]);
  expect(android.shown()?.title).toBe('Sharing started');
});
