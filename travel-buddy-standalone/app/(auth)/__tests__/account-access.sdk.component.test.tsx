// "Sign out of this device" as it runs on a phone: the screen, the session provider that Settings uses too, and the
// installed sign-in library, in front of a small sign-in server.
import { api, logouts, resetServer, server } from '../../../src/services/__tests__/signInServerFixture.ts';
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { createClient } from '@supabase/supabase-js';
import AccountAccessScreen from '../account-access.tsx';
import { SessionProvider } from '../../../src/context/SessionContext.tsx';
import { getSessionUserId, signIn } from '../../../src/services/auth.ts';
import * as push from '../../../src/services/pushTokenService.ts';

const wait = (ms = 100) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
async function enter(who: string) {
  const entered = signIn(`${who}@example.invalid`, 'fixture');
  await wait();
  expect(await entered).toEqual({ userId: who, error: null });
}

let reply: 'Log out' | 'Cancel';
beforeEach(async () => {
  reply = 'Log out';
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetServer();
  jest.spyOn(router, 'replace').mockImplementation(() => {});
  // Without a connection the app cannot tell whether a location share runs, and asks.
  jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => { buttons?.find(button => button.text === reply)?.onPress?.(); });
  jest.spyOn(push, 'unregisterPushDeviceOnSignOut').mockImplementation(async () => { server.asked.push('push registration'); return 'removed'; });
  await enter('first');
  await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
    <SessionProvider><AccountAccessScreen /></SessionProvider>
  </SafeAreaProvider>);
  await wait();
});
afterEach(async () => {
  await cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
});
async function pressSignOut(ms?: number) {
  server.asked.length = 0;
  await act(async () => { fireEvent.press(screen.getByText('Sign out of this device')); });
  await wait(ms);
}

it('asks about a location share, takes off the push registration once, then ends this login only', async () => {
  const { auth: other } = createClient(api, 'fixture-only', { auth: { persistSession: false, autoRefreshToken: false } });
  await Promise.all([other.signInWithPassword({ email: 'first@example.invalid', password: 'fixture' }), wait()]);
  await pressSignOut();
  expect(server.asked).toEqual(['GET /api/me/location-preferences?crewShares=1', 'push registration', 'POST /auth/v1/logout?scope=local']);
  expect(router.replace).toHaveBeenCalledWith('/(auth)/sign-in');
  expect(server.logins.map(login => login.alive)).toEqual([false, true]);
  expect(await other.refreshSession()).toMatchObject({ error: null });
});

it('leaves the login and the push registration alone when the question is answered with "Cancel"', async () => {
  server.offline = true;
  reply = 'Cancel';
  await pressSignOut();
  expect(server.asked).toEqual(['GET /api/me/location-preferences?crewShares=1']);
  expect(await getSessionUserId()).toBe('first');
  expect(router.replace).not.toHaveBeenCalled();
});

it.each([
  ['there is no connection', () => { server.offline = true; }],
  ['the server gives no answer', () => { server.held = { path: '/logout' }; }],
])('forgets the login also when %s, and the next person stays signed in', async (_when, begin) => {
  begin();
  await pressSignOut(15_000);
  expect(screen.queryByText(/Could not sign out/)).toBeNull();
  expect(router.replace).toHaveBeenCalledWith('/(auth)/sign-in');
  expect(await getSessionUserId()).toBeNull();
  server.offline = false;
  await enter('second');
  server.held?.release?.();
  await wait(60_000);
  expect(await getSessionUserId()).toBe('second');
  expect(logouts()).toHaveLength(1);
});
