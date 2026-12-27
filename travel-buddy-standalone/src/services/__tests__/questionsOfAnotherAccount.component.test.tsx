/**
 * A question of a list of people ("Unblock?", "Unmute?", "Remove from Close
 * Friends?") that is still on the screen after somebody else has signed in: the
 * same person can be in the list of that account too, so an answer would change
 * it there. The real screens and services; only the login, the hardware and the
 * network are synthetic.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import BlockedUsersScreen from '../../../app/blocked-users.tsx';
import CloseFriendsScreen from '../../../app/close-friends.tsx';
import MutedUsersScreen from '../../../app/muted-users.tsx';
import { CloseFriendsSheet } from '../../components/CloseFriendsSheet.tsx';
import { setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';

// NOTE: intentional stub — TESTING.md Rule 6. Only the `Modal` key is replaced.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return new Proxy(actual, {
    get(target, prop, receiver) {
      if (prop === 'Modal') return ({ children, visible }: any) => (visible ? require('react').createElement(target.View, null, children) : null);
      return Reflect.get(target, prop, receiver);
    },
  });
});
// NOTE: intentionally exhaustive — the native safe-area provider is unavailable under jest-expo.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — the real client opens a connection and a refresh timer.
jest.mock('../../lib/supabase', () => ({
  isSupabaseConfigured: true, authedClient: () => null,
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'tok', expires_at: Math.floor(Date.now() / 1000) + 3600 } } }) } },
}));
// NOTE: intentionally exhaustive — the real handler calls Reanimated internals.
jest.mock('../../hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => () => {}, NavBarFiller: () => null }));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (run: () => void) => jest.requireActual('react').useEffect(run, [run]),
}));

const ANA = { id: 'ana', userId: 'ana', handle: 'ana', name: 'Ana', avatarUrl: null, muteTypes: [], addedAt: '2026-10-01T00:00:00Z' };
const realFetch = global.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
let changes: string[];
let answer = 204;
let alert: jest.SpyInstance;
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  changes = []; answer = 204;
  setDiscoveryViewerFromSession('me');
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const change = Boolean(init?.method && init.method !== 'GET');
    if (change) changes.push(`${init!.method} ${new URL(url).pathname}`);
    const status = change ? answer : 200;
    return { ok: status < 300, status, json: async () => ({ blocked: [ANA], muted: [ANA], mutes: [ANA], closeFriends: [ANA] }) };
  }) as never;
});
afterEach(() => { alert.mockRestore(); setDiscoveryViewerFromSession(null); global.fetch = realFetch; if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase; });

const QUESTIONS = [
  ['blocked accounts', <BlockedUsersScreen />, 'Unblock', 'DELETE /api/users/ana/block'],
  ['muted accounts', <MutedUsersScreen />, 'Unmute', 'DELETE /api/users/ana/mute'],
  ['close friends', <CloseFriendsScreen />, 'Remove', 'DELETE /api/users/me/close-friends/ana'],
  ['the close friends sheet', <CloseFriendsSheet visible onClose={() => {}} />, 'Remove', 'DELETE /api/users/me/close-friends/ana'],
] as const;

async function ask(what: React.ReactElement, label: string) {
  await render(what);
  await waitFor(() => expect(screen.getByText('Ana')).toBeTruthy());
  const row = screen.queryByRole('button', { name: new RegExp(`^${label}`) }) ?? screen.getByText(label);
  await fireEvent.press(row);
  const buttons = alert.mock.calls[0]![2] as Array<{ text: string; onPress?: () => unknown }>;
  return () => act(async () => { await buttons.find((button) => button.text === label)!.onPress!(); });
}

it.each(QUESTIONS)('%s: an answer from another account changes nothing', async (_name, what, label) => {
  const press = await ask(what, label);
  setDiscoveryViewerFromSession('other');
  await press();
  expect(changes).toEqual([]);
  expect(screen.getByText('Ana')).toBeTruthy();
  expect(alert).toHaveBeenCalledTimes(1);
});

it.each(QUESTIONS)('CONTROL: %s: the account that was asked can answer', async (_name, what, label, request) => {
  await (await ask(what, label))();
  expect(changes).toEqual([request]);
  expect(screen.queryByText('Ana')).toBeNull();
});

it.each([QUESTIONS[2], QUESTIONS[3]])('%s: somebody who shows no name is "@handle", once, on the button and in the question', async (_name, what) => {
  const nameless = { ...ANA, name: null, handle: 'lab_ana' };
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ closeFriends: [nameless] }) })) as never;
  await render(what);
  await waitFor(() => expect(screen.getAllByText('@lab_ana')).toHaveLength(1));
  await fireEvent.press(screen.getByRole('button', { name: 'Remove @lab_ana' }));
  expect(alert.mock.calls[0]![1]).toBe('@lab_ana will no longer see your Close Friends stories.');
});

it('the close friends sheet keeps somebody whom the server did not remove, and says so', async () => {
  answer = 500;
  await (await ask(<CloseFriendsSheet visible onClose={() => {}} />, 'Remove'))();
  expect(screen.getByText('Ana')).toBeTruthy();
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Remove from Close Friends?', 'Not removed']);
});
