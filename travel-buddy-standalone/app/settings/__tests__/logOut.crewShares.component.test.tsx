/**
 * "Log out" while a trip crew share runs. The share goes on after the login has ended, and then nobody can stop it
 * without logging in again, so the person is asked first. The real settings screen, over the answers of the server.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';

const mockSignOut = jest.fn(async () => {});
let mockCurrent = true;
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { ...jest.requireActual('expo-router').router, push: jest.fn(), replace: jest.fn() }, useFocusEffect: () => {},
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/lib/supabase.ts', () => ({
  ...jest.requireActual('../../../src/lib/supabase.ts'), isSupabaseConfigured: true,
  supabase: { auth: { getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } },
}));
jest.mock('../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: async () => mockToken }));
let mockToken: string | null = 'synthetic';
jest.mock('../../../src/services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../src/services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => ({ ownerId: 'alice', isCurrent: () => mockCurrent, invalidate: jest.fn() }),
}));
jest.mock('../../../src/services/observedOwnerSnapshot.ts', () => ({
  ...jest.requireActual('../../../src/services/observedOwnerSnapshot.ts'), captureOwnerWhileAnonymous: () => ({ ownerId: 'alice', isCurrent: () => true }),
}));
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => ({ isAuthed: true, configured: true, userId: 'alice', signOut: mockSignOut }),
}));
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  ...jest.requireActual('../../../src/context/FeatureFlagsContext'), useFeatureFlags: () => ({ isEnabled: () => false }),
}));
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({
  ...jest.requireActual('../../../src/hooks/useRentABuddyFlag'), useRentABuddyFlag: () => ({ enabled: false }),
}));
jest.mock('../../../src/services/telegraphChat', () => ({
  ...jest.requireActual('../../../src/services/telegraphChat'), getTelegraphChatSettings: jest.fn(async () => null),
}));
jest.mock('../../../src/services/intelligence', () => ({
  ...jest.requireActual('../../../src/services/intelligence'), fetchPreferences: jest.fn(async () => ({ ok: true, data: {} })),
}));
jest.mock('../../../src/platform/input-assistance/components/InputAssistanceSettings', () => ({
  ...jest.requireActual('../../../src/platform/input-assistance/components/InputAssistanceSettings'), InputAssistanceSettings: () => null,
}));

import Settings from '../index';
import { recordFor, sent } from '../../../src/features/trips/crew/sharingRecord.ts';

const prior = global.fetch;
let sharesReply: () => unknown, stopReply: (tripId: string) => unknown;
const calls: string[] = [];
const answer = (data: unknown, status = 200) => ({ ok: status < 300, status, json: async () => data });
const inAnHour = new Date(Date.now() + 3_600_000);
const share = (over: object = {}) => ({ tripId: 'trip-1', tripTitle: 'Cebu', expiresAt: inAnHour.toISOString(), secondsRemaining: 3600, ...over });
beforeEach(() => {
  calls.length = 0; mockCurrent = true; mockToken = 'synthetic'; mockSignOut.mockClear();
  sharesReply = () => answer({ crewSharesInView: [share()] }); stopReply = () => answer({ ok: true });
  global.fetch = jest.fn(async (url: any, init?: any) => {
    const path = String(url).split('/api/')[1]!, stop = /^trips\/(.+)\/crew\/live-share\/stop$/.exec(path);
    if (path === 'me/location-preferences?crewShares=1') { calls.push('ask'); return sharesReply(); }
    if (stop) { calls.push(`stop ${stop[1]}`); return stopReply(stop[1]!); }
    return answer({}, 404);
  }) as any;
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => { jest.useRealTimers(); await cleanup(); global.fetch = prior; jest.restoreAllMocks(); });

const logOut = async () => { await act(async () => { fireEvent.press(screen.getByText('Log out')); }); };
const open = async () => { await render(<Settings />); await logOut(); };
const asked = () => jest.mocked(Alert.alert).mock.calls.map(([title, message, buttons]) => ({ title, message: message!, labels: buttons!.map(b => b.text) }));
/** Presses this button of the last question. */
const press = async (label: string) => { const buttons = jest.mocked(Alert.alert).mock.calls.at(-1)![2]!; await act(async () => { buttons.find(b => b.text === label)!.onPress!(); }); };

it('without a running share, "Log out" logs out at once', async () => {
  sharesReply = () => answer({ crewSharesInView: [] });
  await open();
  expect(asked()).toEqual([]);
  expect(calls).toEqual(['ask']);
  expect(mockSignOut).toHaveBeenCalledTimes(1);
});

it('names each running share and its end, and does nothing before the answer', async () => {
  sharesReply = () => answer({ crewSharesInView: [share(), share({ tripId: 'trip-2', tripTitle: null })] });
  await open();
  const hour = inAnHour.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  expect(asked()).toEqual([{ title: 'You are sharing your location', message: expect.any(String), labels: ['Cancel', 'Log out, keep sharing', 'Stop and log out'] }]);
  expect(asked()[0]!.message).toContain('The people you chose on your trip “Cebu” can see your location share until');
  expect(asked()[0]!.message).toContain('The people you chose on one of your trips can see');
  expect(asked()[0]!.message).toContain(hour);
  expect(asked()[0]!.message).toContain('Logging out does not stop it. To stop it later, you must log in again.');
  expect(mockSignOut).not.toHaveBeenCalled();
  await press('Stop and log out');
  expect(calls).toEqual(['ask', 'stop trip-1', 'stop trip-2']);
  expect(mockSignOut).toHaveBeenCalledTimes(1);
  expect(asked()).toHaveLength(1);
});

it('Cancel and a dismissed question keep the login and the share; "keep sharing" ends only the login', async () => {
  await open();
  await press('Cancel');
  await logOut();
  await act(async () => { jest.mocked(Alert.alert).mock.calls.at(-1)![3]!.onDismiss!(); });
  expect(mockSignOut).not.toHaveBeenCalled();
  await logOut();
  await press('Log out, keep sharing');
  expect(mockSignOut).toHaveBeenCalledTimes(1);
  expect(calls).toEqual(['ask', 'ask', 'ask']);
});

it.each([
  ['a refusal', () => answer({ message: 'x' }, 503)],
  ['no answer', () => { throw new TypeError('Network request failed'); }],
  ['a reply without a yes', () => answer({})],
])('one Stop of two gets %s: it says so, and logs out only when told to', async (_what, reply) => {
  sharesReply = () => answer({ crewSharesInView: [share(), share({ tripId: 'trip-2' })] });
  stopReply = tripId => (tripId === 'trip-2' ? reply() : answer({ ok: true }));
  await open();
  await press('Stop and log out');
  expect(mockSignOut).not.toHaveBeenCalled();
  expect(asked().at(-1)).toEqual({ title: 'Could not confirm that sharing stopped', message: expect.stringMatching(/^You may still be visible\./), labels: ['Cancel', 'Log out anyway'] });
  await press('Cancel');
  expect(mockSignOut).not.toHaveBeenCalled();
  await logOut(); await press('Stop and log out'); await press('Log out anyway');
  expect(mockSignOut).toHaveBeenCalledTimes(1);
});

it.each([
  ['the server could not look', () => answer({ crewSharesInView: null })],
  ['an older server', () => answer({ locationMode: 'nearby' })],
  ['an error', () => answer({}, 503)],
  ['no network', () => { throw new TypeError('Network request failed'); }],
  ['something else than an answer', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('x'); } })],
])('%s: it says that sharing may go on, and the person can still log out', async (_what, reply) => {
  sharesReply = reply;
  await open();
  expect(asked()).toEqual([{ title: 'Could not check your location sharing', message: expect.stringMatching(/logging out does not stop it\. To stop it first, open the trip/), labels: ['Cancel', 'Log out'] }]);
  expect(mockSignOut).not.toHaveBeenCalled();
  await press('Log out');
  expect(mockSignOut).toHaveBeenCalledTimes(1);
});

it('an expired login cannot be asked either; a restricted account has no share left', async () => {
  mockToken = null;
  await open();
  expect(asked().map(q => q.title)).toEqual(['Could not check your location sharing']);
  expect(calls).toEqual([]);
  mockToken = 'synthetic'; sharesReply = () => answer({ error: 'forbidden' }, 403);
  await logOut();
  expect(asked()).toHaveLength(1);
  expect(mockSignOut).toHaveBeenCalledTimes(1);
});

it('a server that never answers holds nobody for longer than five seconds, and a second press meanwhile asks nothing', async () => {
  sharesReply = () => new Promise(() => {});
  await render(<Settings />);
  jest.useFakeTimers();
  await logOut(); await logOut();
  expect(calls).toEqual(['ask']);
  await act(async () => { await jest.advanceTimersByTimeAsync(4_900); });
  expect(asked()).toEqual([]);
  await act(async () => { await jest.advanceTimersByTimeAsync(200); });
  expect(asked().map(q => q.title)).toEqual(['Could not check your location sharing']);
  sharesReply = () => answer({ crewSharesInView: [] });
  await logOut();
  expect(mockSignOut).toHaveBeenCalledTimes(1); // the check is free again
});

it('somebody else has signed in while the question was open: nobody is logged out', async () => {
  await open();
  mockCurrent = false;
  await press('Log out, keep sharing');
  expect(mockSignOut).not.toHaveBeenCalled();
});

it('a start that may still arrive is asked about too, and a Stop alone does not settle it', async () => {
  sharesReply = () => answer({ crewSharesInView: [] });
  sent(recordFor('trip-9')!, { kind: 'start' });
  await open();
  expect(asked()).toEqual([{ title: 'You may be sharing your location', message: expect.stringContaining('Your earlier request to share may still arrive'), labels: ['Cancel', 'Log out, keep sharing', 'Stop and log out'] }]);
  await press('Stop and log out');
  expect(calls).toEqual(['ask', 'stop trip-9']);
  expect(mockSignOut).not.toHaveBeenCalled();
  expect(asked().at(-1)!.title).toBe('Could not confirm that sharing stopped');
  await press('Log out anyway');
  expect(mockSignOut).toHaveBeenCalledTimes(1);
});
