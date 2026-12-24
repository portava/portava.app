/**
 * What the server ends up with. The login observer, the token checks and the request are the real ones; the server is
 * a small table that writes the profile of whoever the token names.
 */
import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { render } from '@testing-library/react-native';
import { AppLanguageSetup } from '../../components/AppLanguageSetup.tsx';
import { setActiveLocale } from '../../i18n/core.ts';
import { keepAppLanguageInProfile } from '../appLanguageProfile.ts';
import { _resetTestSupabase, _setTestSupabase } from '../apiToken.ts';
import { setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerAccessToken, observedOwnerSession, seedObservedOwnerSession } from './observedOwnerSessionFixture.ts';

// NOTE: SDK transport only; the observer, the token checks and the request are real.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; } } } };
});

let mockSession: { userId: string | null; sessionRevision: number };
jest.mock('../../context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../context/SessionContext.tsx'),
  useSession: () => mockSession,
}));

const real = { fetch: globalThis.fetch, base: process.env.EXPO_PUBLIC_API_BASE_URL };
let profiles: Record<string, { default_language: string | null }>;
let writes: string[];
/** Answers instead of the server. */
let trouble: (() => unknown) | null;
let token: string;
let stop: (() => void) | null = null;

const settle = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); };
function signIn(user: string) {
  token = observedOwnerAccessToken(user, `session-${user}`);
  setDiscoveryViewerFromSession(user);
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(user, `session-${user}`));
}
/** The app starts, with this account signed in. */
async function start(user: string, language: 'en' | 'vi' | 'ar') {
  stop?.();
  setActiveLocale(language, {});
  token = observedOwnerAccessToken(user, `session-${user}`);
  setDiscoveryViewerFromSession(user);
  seedObservedOwnerSession(user, `session-${user}`);
  stop = keepAppLanguageInProfile();
  await settle();
}

beforeEach(async () => {
  await AsyncStorage.clear();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  profiles = { alice: { default_language: null }, bob: { default_language: null } };
  writes = [];
  trouble = null;
  _setTestSupabase({ auth: { getSession: async () => ({ data: { session: { access_token: token, expires_at: Math.floor(Date.now() / 1000) + 3600 } } }) } } as never);
  globalThis.fetch = jest.fn(async (address: string, init: RequestInit) => {
    const user = JSON.parse(atob(new Headers(init.headers).get('Authorization')!.split('.')[1])).sub as string;
    expect([address, init.method]).toEqual(['https://api.test/api/me/profile', 'PATCH']);
    const { defaultLanguage, ...rest } = JSON.parse(String(init.body));
    expect(rest).toEqual({});
    writes.push(`${user}:${defaultLanguage}`);
    if (trouble) return trouble();
    profiles[user].default_language = defaultLanguage;
    return { ok: true, status: 200, json: async () => ({ id: user, defaultLanguage }) };
  }) as never;
});
afterEach(() => {
  stop?.(); stop = null;
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); _resetTestSupabase(); setActiveLocale('en', null);
  globalThis.fetch = real.fetch;
  if (real.base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = real.base;
});

it('is written once for an account, and again only when the language is another one', async () => {
  await start('alice', 'vi');
  await start('alice', 'vi');
  expect([profiles.alice.default_language, writes]).toEqual(['vi', ['alice:vi']]);
  await start('alice', 'ar');
  await start('alice', 'ar');
  expect([profiles.alice.default_language, writes]).toEqual(['ar', ['alice:vi', 'alice:ar']]);
  setActiveLocale('en', null);
  for (const end of [keepAppLanguageInProfile(), keepAppLanguageInProfile()]) end(); // the root may mount twice
  await settle();
  expect(writes.slice(2)).toEqual(['alice:en']);
});

it('is written for each account that uses this phone', async () => {
  await start('alice', 'vi');
  signIn('bob');
  await settle();
  await start('alice', 'vi');
  expect([profiles, writes]).toEqual([{ alice: { default_language: 'vi' }, bob: { default_language: 'vi' } }, ['alice:vi', 'bob:vi']]);
});

it.each(['the phone looks up what it wrote last', 'the token is fetched'])('never reaches the profile of somebody who signs in while %s', async (moment) => {
  let goOn!: () => void;
  const waiting = new Promise<void>((resolve) => { goOn = resolve; });
  if (moment === 'the token is fetched') {
    const { getSession } = { getSession: async () => ({ data: { session: { access_token: token, expires_at: Math.floor(Date.now() / 1000) + 3600 } } }) };
    _setTestSupabase({ auth: { getSession: () => waiting.then(getSession) } } as never);
  } else jest.mocked(AsyncStorage.getItem).mockImplementationOnce(() => waiting.then(() => null));
  await start('alice', 'vi');
  stop!(); // so that only the request for Alice is left
  signIn('bob');
  goOn();
  await settle();
  expect([writes, profiles.bob.default_language]).toEqual([[], null]);
  expect(await AsyncStorage.getAllKeys()).toEqual([]);
});

it('follows the session of the app, where the login is seen before the account is shown', async () => {
  setActiveLocale('vi', {});
  mockSession = { userId: null, sessionRevision: 0 };
  stop = keepAppLanguageInProfile(); stop(); // the observer listens from the start
  const { rerender, unmount } = await render(<AppLanguageSetup />);
  const signInAs = async (user: string, sessionRevision: number) => {
    token = observedOwnerAccessToken(user, `session-${user}`);
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(user, `session-${user}`));
    setDiscoveryViewerFromSession(user);
    mockSession = { userId: user, sessionRevision };
    await rerender(<AppLanguageSetup />);
    await settle();
  };
  await signInAs('alice', 1);
  await signInAs('bob', 2);
  expect(writes).toEqual(['alice:vi', 'bob:vi']);
  await unmount();
  await AsyncStorage.clear();
  signIn('alice');
  await settle();
  expect(writes).toHaveLength(2);
});

it.each([
  ['the server fails', () => ({ ok: false, status: 503, json: async () => ({}) })],
  ['there is no network', () => { throw new TypeError('Network request failed'); }],
  ['the column could not be written', () => ({ ok: true, status: 200, json: async () => ({ id: 'alice', defaultLanguage: null, unsavedFields: ['defaultLanguage'] }) })],
  ['the answer is about somebody else', () => ({ ok: true, status: 200, json: async () => ({ id: 'bob', defaultLanguage: 'vi' }) })],
])('is tried again at the next start, not before, when %s', async (_what, answer) => {
  trouble = answer;
  await start('alice', 'vi');
  expect(writes).toHaveLength(1);
  trouble = null;
  await start('alice', 'vi');
  expect([writes.length, profiles.alice.default_language]).toEqual([2, 'vi']);
});

it('waits for the login when the account is known first, and asks for nothing without one', async () => {
  setActiveLocale('ar', {});
  setDiscoveryViewerFromSession(null);
  stop = keepAppLanguageInProfile();
  await settle();
  expect(writes).toEqual([]);
  signIn('alice');
  await settle();
  expect([profiles.alice.default_language, writes]).toEqual(['ar', ['alice:ar']]);
});
