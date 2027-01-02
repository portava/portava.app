/**
 * Privacy & Visibility while the connection opens and never answers.
 *
 * The real profile service runs; only the transport and the login are replaced. Without a time limit the page kept its
 * spinner for good, and a choice whose answer never came was called "Could not update setting", although the server may
 * have it. Now both end, the page asks the server again, and it never says that such a choice failed or worked.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useNavigation: () => ({ addListener: jest.fn(() => jest.fn()) }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the real module constructs a Supabase client at import time.
jest.mock('../../../../src/lib/supabase', () => ({ isSupabaseConfigured: true, supabase: { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } } }));
jest.mock('../../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../../src/context/SessionContext'),
  useSession: () => ({ isAuthed: true, configured: true, userId: 'user-1' }),
}));
jest.mock('../../../../src/services/apiToken', () => ({ ...jest.requireActual('../../../../src/services/apiToken'), freshToken: jest.fn(async () => 't') }));
jest.mock('../../../../src/services/messagingOwnerRequest', () => ({ ...jest.requireActual('../../../../src/services/messagingOwnerRequest'), captureMessagingLogin: jest.fn(() => null) }));
// NOTE: intentionally exhaustive — flag-gated leaf, not under test.
jest.mock('../../../../src/features/media/components/ContributorViewOptInToggle', () => ({ ContributorViewOptInToggle: () => null }));
// NOTE: intentionally exhaustive — native inset hooks are absent under jest.
jest.mock('../../../../src/hooks/useBottomInset', () => ({ PlainBottomFiller: () => null, useBottomInset: () => 0, useLayoverAwareBottomInset: () => 0 }));

import PrivacyVisibilityScreen from '../privacy.tsx';
import { UNCONFIRMED_CHANGE } from '../../../../src/lib/errorCopy.ts';

const LIMIT = 10_000;
const SETTINGS = {
  profile_visibility: 'public', show_profile_picture_publicly: true, show_current_city: true, show_upcoming_trips: true, show_stamps: true,
  show_friends: true, show_real_name: true, allow_friend_requests: true, allow_follow: true, allow_tagging: true, allow_profile_discovery: true,
};
const never = () => new Promise<never>(() => {});
const ok = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => body });
let stored: Record<string, unknown>;
/** What becomes of a read and of a save of the privacy settings. */
let onRead: () => Promise<unknown>, onSave: (patch: object) => Promise<unknown>;
let alert: jest.SpyInstance;
const realFetch = globalThis.fetch, realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const isOn = () => screen.queryByLabelText('Show stamps')?.props.value;
const hideStamps = () => act(async () => { fireEvent(screen.getByLabelText('Show stamps'), 'valueChange', false); });
const said = () => alert.mock.calls.map(([, message]) => message);

beforeEach(async () => {
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  stored = { ...SETTINGS };
  onRead = () => ok({ ...stored });
  onSave = (patch) => { stored = { ...stored, ...patch }; return ok({ ...stored }); };
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  (globalThis as { fetch: unknown }).fetch = jest.fn((url: string, init?: RequestInit) => {
    if (url.endsWith('/api/me/privacy')) return init?.method === 'PATCH' ? onSave(JSON.parse(String(init.body))) : onRead();
    if (url.endsWith('/api/me/profile')) return ok({ id: 'user-1', passportVisibility: 'public' });
    return ok({ defaultStampVisibility: 'private', defaultMemoryVisibility: 'private', showCityMap: true, showPlanStamps: true });
  });
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
  (globalThis as { fetch: unknown }).fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});
const open = async () => { await render(<PrivacyVisibilityScreen />); await wait(0); };

it('settings that never come end in words and a way to try again, and trying again reads them', async () => {
  onRead = never;
  await open();
  await wait(LIMIT - 1);
  expect(screen.getByLabelText('Loading')).toBeTruthy();
  await wait(1);
  expect(screen.getByText('Failed to load settings.')).toBeTruthy();
  onRead = () => ok({ ...stored });
  await act(async () => { fireEvent.press(screen.getByText('Try again')); });
  await wait(0);
  expect(isOn()).toBe(true);
});

it.each([
  ['that arrived', true],
  ['that did not', false],
])('a choice without an answer %s: the page says that it is unclear, asks, and shows what the server holds', async (_name, arrived) => {
  await open();
  onSave = (patch) => { if (arrived) stored = { ...stored, ...patch }; return never(); };
  await hideStamps();
  await wait(LIMIT - 1);
  expect(screen.getByLabelText('Saving privacy settings')).toBeTruthy();
  expect(alert).not.toHaveBeenCalled();
  await wait(1);
  expect(said()).toEqual([UNCONFIRMED_CHANGE]);
  expect(isOn()).toBe(!arrived);
  expect(screen.queryByLabelText('Saving privacy settings')).toBeNull();
});

it('and when the server cannot be asked either, no switch is left that claims to know', async () => {
  await open();
  onSave = never; onRead = never;
  await hideStamps();
  await wait(LIMIT);
  expect(said()).toEqual([UNCONFIRMED_CHANGE]);
  await wait(LIMIT);
  expect(isOn()).toBeUndefined();
  expect(screen.getByText('Failed to load settings.')).toBeTruthy();
});
