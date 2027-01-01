/**
 * Privacy & Visibility: the Passport block, and what the page promises.
 *
 * Reading and saving the Passport had no time limit: with a server that never answers, the page kept its spinner and
 * the button stayed busy for good. A switch that was turned back meanwhile looked like no change at all, while the
 * server could hold the other choice. Now both end, the server is asked what it holds, and the page says that.
 *
 * The promises are those of the server: PassportAudience.ts (friends open a private Passport), profileVisibility.ts
 * (who opens a profile), follows.ts and interactionPermissions.ts (a private profile), TaggingService.ts (mentions).
 *
 * The real profile service runs; only the transport and the login are replaced.
 */
import React from 'react';
import { Alert } from 'react-native';
import { router } from 'expo-router';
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
// NOTE: intentionally exhaustive: the real module constructs a Supabase client at import time.
jest.mock('../../../../src/lib/supabase', () => ({ isSupabaseConfigured: true, supabase: { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } } }));
let mockUser = 'user-1';
jest.mock('../../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../../src/context/SessionContext'),
  useSession: () => ({ isAuthed: true, configured: true, userId: mockUser }),
}));
jest.mock('../../../../src/services/apiToken', () => ({ ...jest.requireActual('../../../../src/services/apiToken'), freshToken: jest.fn() }));
jest.mock('../../../../src/services/messagingOwnerRequest', () => ({ ...jest.requireActual('../../../../src/services/messagingOwnerRequest'), captureMessagingLogin: jest.fn() }));
/** Whether the page asks before it is left, as it was last drawn. */
let mockAsks = false;
jest.mock('../../../../src/hooks/useLeaveQuestion', () => ({ ...jest.requireActual('../../../../src/hooks/useLeaveQuestion'), useLeaveQuestion: (unsaved: boolean) => { mockAsks = unsaved; } }));
// NOTE: intentionally exhaustive: a leaf behind a flag, not under test.
jest.mock('../../../../src/features/media/components/ContributorViewOptInToggle', () => ({ ContributorViewOptInToggle: () => null }));
// NOTE: intentionally exhaustive: native inset hooks are absent under jest.
jest.mock('../../../../src/hooks/useBottomInset', () => ({ PlainBottomFiller: () => null, useBottomInset: () => 0, useLayoverAwareBottomInset: () => 0 }));

import PrivacyVisibilityScreen from '../privacy.tsx';
import { freshToken } from '../../../../src/services/apiToken.ts';
import { captureMessagingLogin } from '../../../../src/services/messagingOwnerRequest.ts';
import { UNCONFIRMED_CHANGE } from '../../../../src/lib/errorCopy.ts';

const LIMIT = 10_000;
const SETTINGS = {
  profile_visibility: 'public', show_profile_picture_publicly: true, show_current_city: true, show_upcoming_trips: true, show_stamps: true,
  show_friends: true, show_real_name: true, allow_friend_requests: true, allow_follow: true, allow_tagging: true, allow_profile_discovery: true,
};
type Part = 'privacy' | 'profile' | 'prefs';
type Answer = 'yes' | 'never' | 'refused' | 'lost' | 'arrives, never answered' | 'gateway';
const never = () => new Promise<never>(() => {});
const reply = (status: number, body: unknown) => Promise.resolve({ ok: status < 400, status, json: async () => body });
/** What the server holds, for each account, and how it answers a read and a save of each part. */
let holds: Record<string, Record<Part, Record<string, unknown>>>;
let reads: Record<Part, Answer>, saves: Record<Part, Answer>;
let sent: { part: Part; user: string; body: Record<string, unknown> }[];
let alert: jest.SpyInstance;
const realFetch = globalThis.fetch, realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const account = () => ({
  privacy: { ...SETTINGS }, profile: { id: 'x', passportVisibility: 'public' },
  prefs: { defaultStampVisibility: 'private', defaultMemoryVisibility: 'private', showCityMap: true, showPlanStamps: true },
});

beforeEach(() => {
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  mockUser = 'user-1';
  holds = { 'user-1': account(), 'user-2': account() };
  reads = { privacy: 'yes', profile: 'yes', prefs: 'yes' }; saves = { ...reads };
  sent = [];
  (freshToken as jest.Mock).mockReset().mockImplementation(async () => mockUser);
  (captureMessagingLogin as jest.Mock).mockReset().mockReturnValue(null);
  (router.push as jest.Mock).mockReset();
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  (globalThis as { fetch: unknown }).fetch = jest.fn((url: string, init?: RequestInit) => {
    const part: Part = url.endsWith('/me/privacy') ? 'privacy' : url.endsWith('/me/profile') ? 'profile' : 'prefs';
    const user = String((init?.headers as Record<string, string>).Authorization).replace('Bearer ', '');
    const how = (init?.method === 'PATCH' ? saves : reads)[part];
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body));
      sent.push({ part, user, body });
      if (how === 'yes' || how === 'arrives, never answered') Object.assign(holds[user]![part], body);
    }
    if (how === 'yes') return reply(200, { ...holds[user]![part] });
    if (how === 'refused') return reply(400, { error: 'invalid_payload', message: 'That choice is not possible.' });
    if (how === 'gateway') return reply(504, null);
    if (how === 'lost') return Promise.reject(new TypeError('Network request failed'));
    return never();
  });
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
  (globalThis as { fetch: unknown }).fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});

const open = async () => { const page = await render(<PrivacyVisibilityScreen />); await wait(0); return page; };
const isOn = (name: string) => screen.queryByLabelText(name)?.props.value;
const flip = (name: string, on: boolean) => act(async () => { fireEvent(screen.getByLabelText(name), 'valueChange', on); });
const button = () => (['Save passport settings', 'Retry', 'Saved'] as const).map((name) => screen.queryByLabelText(name)).find(Boolean)!;
const pressSave = async () => { await act(async () => { fireEvent.press(button()); }); await wait(0); };
const passport = () => holds['user-1']!.profile.passportVisibility;
const LAST = 'Your last change is not saved yet.', PARTLY = 'Not all of this is saved yet. Try again.';

describe('reading it', () => {
  it.each(['profile', 'prefs'] as const)('ends when the server never answers (%s), and can be tried again', async (part) => {
    reads[part] = 'never';
    await open();
    await wait(LIMIT - 1);
    expect(screen.getByLabelText('Loading')).toBeTruthy();
    await wait(1);
    expect(screen.queryByLabelText('Loading')).toBeNull();
    expect(screen.getByText('Failed to load settings.')).toBeTruthy();
    expect(screen.queryByText('Public Passport')).toBeNull();
    reads[part] = 'yes';
    await act(async () => { fireEvent.press(screen.getByText('Try again')); });
    await wait(0);
    expect(isOn('Public Passport')).toBe(true);
  });

  it('is not answered by the account before, also when that answer comes last', async () => {
    holds['user-2']!.profile.passportVisibility = 'private';
    const answers = globalThis.fetch as unknown as (url: string, init?: RequestInit) => Promise<unknown>;
    let late!: () => void;
    (globalThis as { fetch: unknown }).fetch = (url: string, init?: RequestInit) => (mockUser === 'user-1' && url.endsWith('/visibility-preferences')
      ? new Promise((yes) => { late = () => yes(answers(url, init)); }) : answers(url, init));
    const page = await open();
    mockUser = 'user-2';
    await act(async () => { page.rerender(<PrivacyVisibilityScreen />); });
    await wait(0);
    expect(isOn('Public Passport')).toBe(false);
    await act(async () => { late(); });
    await wait(LIMIT);
    expect(isOn('Public Passport')).toBe(false);
  });
});

describe('a save without an answer', () => {
  it.each(['profile', 'prefs'] as const)('that arrived (%s) is asked for, and called saved then', async (part) => {
    await open();
    await flip('Public Passport', false);
    saves[part] = 'arrives, never answered';
    await pressSave();
    await wait(LIMIT - 1);
    expect(button().props.accessibilityState.busy).toBe(true);
    await wait(1);
    expect(screen.queryByText(UNCONFIRMED_CHANGE)).toBeNull();
    expect(passport()).toBe('private');
    expect(button().props.accessibilityLabel).toBe('Saved');
    expect(isOn('Public Passport')).toBe(false);
  });

  it.each([['the connection was lost', 'lost'], ['a gateway stopped waiting', 'gateway']] as const)('that did not arrive (%s) is not called saved, and can be sent again', async (_why, how) => {
    await open();
    await flip('Public Passport', false);
    saves.profile = how;
    await pressSave();
    expect(screen.getByText(PARTLY)).toBeTruthy();
    expect(button().props).toMatchObject({ accessibilityLabel: 'Retry', accessibilityState: { disabled: false } });
    expect(isOn('Public Passport')).toBe(false);
    saves.profile = 'yes';
    await pressSave();
    expect(button().props.accessibilityLabel).toBe('Saved');
    expect(passport()).toBe('private');
  });

  it('of the second half (a gateway stopped waiting) is asked for too', async () => {
    await open();
    await flip('Public Passport', false);
    await flip('Show City Map', false);
    saves.prefs = 'gateway';
    await pressSave();
    expect(screen.getByText(PARTLY)).toBeTruthy();
    expect(button().props).toMatchObject({ accessibilityLabel: 'Retry', accessibilityState: { disabled: false } });
  });

  it('is not guessed when the same person has signed in again meanwhile: the page is read again', async () => {
    let current = true;
    (captureMessagingLogin as jest.Mock).mockReturnValue({ isCurrent: () => current });
    await open();
    await flip('Public Passport', false);
    saves.profile = 'lost'; reads.profile = 'never';
    await pressSave();
    expect(screen.getByText(UNCONFIRMED_CHANGE)).toBeTruthy();
    current = false; reads.profile = 'yes';
    await wait(LIMIT);
    expect(isOn('Public Passport')).toBe(true); // it never arrived
    expect(screen.queryByText(PARTLY)).toBeNull();
    expect(button().props).toMatchObject({ accessibilityLabel: 'Save passport settings', accessibilityState: { disabled: true } });
  });

  it('that cannot be asked about says that it is unclear, and never that it is saved', async () => {
    await open();
    await flip('Public Passport', false);
    saves.profile = reads.profile = 'lost';
    await pressSave();
    expect(screen.getByText(UNCONFIRMED_CHANGE)).toBeTruthy();
    expect(button().props).toMatchObject({ accessibilityLabel: 'Retry', accessibilityState: { disabled: false } });
    // Going back to what was stored before is a change too: nobody knows what is stored now.
    await flip('Public Passport', true);
    expect(button().props.accessibilityState.disabled).toBe(false);
  });
});

it('a half that was saved is in force although the other was refused: going back to the old choice is a change', async () => {
  await open();
  await flip('Public Passport', false);
  await flip('Show City Map', false);
  saves.prefs = 'refused';
  await pressSave();
  expect(button().props.accessibilityLabel).toBe('Retry');
  expect(passport()).toBe('private');
  await flip('Show City Map', true);
  expect(button().props.accessibilityState.disabled).toBe(true); // all that is chosen now is stored
  await flip('Public Passport', true);
  expect(button().props.accessibilityState.disabled).toBe(false);
  saves.prefs = 'yes';
  await pressSave();
  expect(passport()).toBe('public');
});

it('two presses in one moment save once', async () => {
  await open();
  await flip('Show City Map', false);
  const save = button();
  await act(async () => { fireEvent.press(save); fireEvent.press(save); });
  await wait(0);
  expect(sent.map(({ part }) => part)).toEqual(['profile', 'prefs']);
});

// The save of one person is answered when another has the page: nothing of it is said there, and nothing of it is taken over.
it.each([['profile', 'refused'], ['profile', 'yes'], ['prefs', 'refused'], ['prefs', 'yes']] as const)('an answer for the account before is not for this page (%s, %s)', async (part, how) => {
  holds['user-2']!.prefs.showCityMap = true;
  const answers = globalThis.fetch as unknown as (url: string, init?: RequestInit) => Promise<unknown>;
  let late!: () => void;
  (globalThis as { fetch: unknown }).fetch = (url: string, init?: RequestInit) => (init?.method === 'PATCH' && url.endsWith(part === 'profile' ? '/me/profile' : '/visibility-preferences')
    ? new Promise((yes) => { late = () => { saves[part] = how; yes(answers(url, init)); }; }) : answers(url, init));
  const page = await open();
  await flip('Show City Map', false);
  await pressSave();
  mockUser = 'user-2';
  await act(async () => { page.rerender(<PrivacyVisibilityScreen />); });
  await wait(0);
  await flip('Public Passport', false);
  await act(async () => { late(); });
  await wait(0);
  expect([isOn('Public Passport'), isOn('Show City Map')]).toEqual([false, true]);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button().props).toMatchObject({ accessibilityLabel: 'Save passport settings', accessibilityState: { disabled: false, busy: false } });
  expect(sent.filter(({ user }) => user === 'user-2')).toEqual([]);
  // What is chosen here is compared with what this account holds.
  await flip('Public Passport', true);
  expect(button().props.accessibilityState.disabled).toBe(true);
});

describe('a switch turned back while the save is still open', () => {
  it('asks before the page is left: the other choice may be stored in a moment', async () => {
    await open();
    await flip('Public Passport', false);
    saves.profile = 'never';
    await pressSave();
    await flip('Public Passport', true);
    expect(mockAsks).toBe(true);
    await wait(LIMIT);
    expect(mockAsks).toBe(false); // it never arrived
  });

  it.each([
    ['answered', 'yes', 0],
    ['never answered', 'arrives, never answered', LIMIT],
  ] as const)('is not saved, says so, and is what the next save sends (%s)', async (_how, how, after) => {
    await open();
    await flip('Public Passport', false);
    saves.profile = how;
    // The answer is held back until the switch was turned back.
    let go!: () => void;
    (freshToken as jest.Mock).mockImplementationOnce(() => new Promise((yes) => { go = () => yes('user-1'); }));
    await act(async () => { fireEvent.press(button()); });
    await flip('Public Passport', true);
    await act(async () => { go(); });
    await wait(after);
    expect(passport()).toBe('private');
    expect(isOn('Public Passport')).toBe(true);
    expect(screen.getByText(LAST)).toBeTruthy();
    expect(button().props).toMatchObject({ accessibilityLabel: 'Save passport settings', accessibilityState: { disabled: false } });
    saves.profile = 'yes';
    await pressSave();
    expect(passport()).toBe('public');
    expect(screen.queryByText(LAST)).toBeNull();
    expect(button().props.accessibilityLabel).toBe('Saved');
  });

  it('has nothing left to save when the first one never arrived', async () => {
    await open();
    await flip('Public Passport', false);
    saves.profile = 'never';
    await pressSave();
    await flip('Public Passport', true);
    await wait(LIMIT);
    expect(passport()).toBe('public');
    expect(button().props).toMatchObject({ accessibilityLabel: 'Save passport settings', accessibilityState: { disabled: true } });
    expect(screen.queryByText(PARTLY)).toBeNull();
  });

  it('the same for a choice that is saved at once: the last one is sent', async () => {
    await open();
    saves.privacy = 'arrives, never answered';
    await flip('Show stamps', false);
    await wait(LIMIT);
    expect(alert.mock.calls).toEqual([['Not confirmed', UNCONFIRMED_CHANGE]]);
    expect(holds['user-1']!.privacy.show_stamps).toBe(false);
    expect(isOn('Show stamps')).toBe(false);
    saves.privacy = 'never';
    await flip('Show stamps', true);
    await wait(1);
    saves.privacy = 'yes';
    await flip('Show stamps', false);
    await flip('Show stamps', true);
    await wait(LIMIT);
    expect(holds['user-1']!.privacy.show_stamps).toBe(true);
    expect(isOn('Show stamps')).toBe(true);
  });

  it('and it stands there as chosen, not as it was before, while the server is asked', async () => {
    await open();
    saves.privacy = 'lost'; reads.privacy = 'never';
    await flip('Show stamps', false);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(isOn('Show stamps')).toBe(false);
    expect(screen.getByLabelText('Saving privacy settings')).toBeTruthy();
    // The question ends too. Until then a page that is opened again would wait for it.
    await wait(LIMIT);
    expect(screen.getByText('Failed to load settings.')).toBeTruthy();
  });
});

it('says "Not saved" only when that is known', async () => {
  await open();
  saves.privacy = 'refused';
  await flip('Show stamps', false);
  (freshToken as jest.Mock).mockImplementationOnce(never);
  await flip('Show stamps', false);
  await wait(LIMIT);
  expect(alert.mock.calls).toEqual([
    ['Not saved', 'That choice is not possible.'],
    ['Not saved', 'Your choice was not sent. Check your connection and try again.'],
  ]);
});

it('another choice does not open a Passport that is kept to followers', async () => {
  holds['user-1']!.profile.passportVisibility = 'followers_only';
  await open();
  expect(screen.getByText('Your followers and friends can open your Passport')).toBeTruthy();
  await flip('Show City Map', false);
  await pressSave();
  expect(passport()).toBe('followers_only');
  // Neither does closing it and thinking better of it before it was saved.
  await wait(1500);
  await flip('Public Passport', false);
  await flip('Public Passport', true);
  expect(button().props.accessibilityState.disabled).toBe(true);
  // Nor does it when nobody can say what is stored.
  await flip('Public Passport', false);
  saves.profile = reads.profile = 'lost';
  await pressSave();
  await flip('Public Passport', true);
  saves.profile = reads.profile = 'yes';
  await pressSave();
  expect(passport()).toBe('followers_only');
});

it('never writes the choices of one account into another', async () => {
  let current = true;
  (captureMessagingLogin as jest.Mock).mockReturnValue({ isCurrent: () => current });
  await open();
  await flip('Show City Map', false);
  // Signed out and in as somebody else, between the two halves of the save.
  (freshToken as jest.Mock).mockImplementationOnce(async () => 'user-1').mockImplementationOnce(async () => { current = false; mockUser = 'user-2'; return 'user-2'; });
  await pressSave();
  expect(sent.map(({ part, user }) => [part, user])).toEqual([['profile', 'user-1']]);
  expect(holds['user-2']!.prefs.showCityMap).toBe(true);
});

it.each([
  ['the first half of the Passport', async () => { await flip('Public Passport', false); await pressSave(); }],
  ['a choice that is saved at once', async () => { await flip('Show stamps', false); await wait(0); }],
])('nor when somebody else signed in while the token was fetched: %s', async (_what, change) => {
  let current = true;
  (captureMessagingLogin as jest.Mock).mockReturnValue({ isCurrent: () => current });
  await open();
  (freshToken as jest.Mock).mockImplementation(async () => { current = false; mockUser = 'user-2'; return 'user-2'; });
  await change();
  expect(sent).toEqual([]);
  expect(holds['user-2']).toEqual(account());
});

describe('what the page promises', () => {
  const words = () => screen.getByText(/you and your friends can open your Passport/).props.children.join('');

  it('a Passport that is not public is open to friends, and what else others see is set above', async () => {
    holds['user-1']!.profile.passportVisibility = 'private';
    await open();
    expect(words()).toBe('Only you and your friends can open your Passport. Others may still see your name, photo and bio, as set above.');
    expect(screen.queryByText(/Only you can (see|view)/)).toBeNull();
  });

  it('and before it is saved nothing is claimed', async () => {
    await open();
    await flip('Public Passport', false);
    expect(words()).toMatch(/^Once this is saved, only you and your friends can open your Passport\./);
    await pressSave();
    expect(words()).toMatch(/^Only you and your friends can open your Passport\./);
  });

  it('who can see the profile, as the server lets them in', async () => {
    await open();
    for (const line of ['Anyone can view your profile', 'Only your followers and friends can view', 'Only you and your friends can view',
      'Others can see your upcoming public trips', 'Others can see who you follow and the circles you are in', 'Anyone who can see your profile can open your Passport',
      'These choices are saved, but your Passport does not use them yet.', 'Your exact GPS coordinates are never shared publicly. A place you add to a post can be shown by its name.']) expect(screen.getByText(line)).toBeTruthy();
  });

  it('a private profile still gets friend requests, and a follow becomes one', async () => {
    await open();
    expect(screen.getByText('People can send you friend requests')).toBeTruthy();
    expect(screen.getByText('People can follow you')).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByLabelText(/^Private:/)); });
    expect(screen.getByText('While your profile is private, people can send you friend requests even when this is off')).toBeTruthy();
    expect(screen.getByText('While your profile is private, a follow is sent to you as a friend request')).toBeTruthy();
  });

  it('tags are set where the server looks', async () => {
    await open();
    expect(screen.queryByText('Allow tagging')).toBeNull();
    await act(async () => { fireEvent.press(screen.getByTestId('privacy-tag-settings-link')); });
    expect(router.push).toHaveBeenCalledWith('/profile/edit/connected');
  });
});
