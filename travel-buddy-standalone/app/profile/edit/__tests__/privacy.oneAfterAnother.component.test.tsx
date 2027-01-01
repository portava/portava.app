/**
 * Privacy & Visibility: a second choice while the first is being saved.
 *
 * A tap on another switch during a save was dropped without a word: the switch
 * jumped back, and a person who had just hidden something still showed it.
 * Every choice now waits for its turn. What the page shows is what the server
 * confirmed, with the choices that are on their way on top; a failure brings
 * back the truth, and where that cannot be read the page says so.
 *
 * Run with: pnpm test:component
 */

import React from 'react';
import { Alert } from 'react-native';
import {
  render, act, waitFor, cleanup, screen, fireEvent,
} from '@testing-library/react-native';
import PrivacyVisibilityScreen from '../privacy.tsx';
import { getPrivacySettings, getMyProfile, updateMyProfile, updatePrivacySettings } from '../../../../src/services/profile.ts';
import { captureMessagingLogin } from '../../../../src/services/messagingOwnerRequest.ts';

// ── expo-router ───────────────────────────────────────────────────────────────

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useNavigation: () => ({ addListener: jest.fn(() => jest.fn()) }),
}));

// ── react-native-safe-area-context ────────────────────────────────────────────

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// ── profile service ───────────────────────────────────────────────────────────

jest.mock('../../../../src/services/profile', () => ({
  ...jest.requireActual('../../../../src/services/profile'),
  getPrivacySettings: jest.fn(),
  updatePrivacySettings: jest.fn(),
  getMyProfile: jest.fn(),
  updateMyProfile: jest.fn(),
}));

// ── session ───────────────────────────────────────────────────────────────────

let mockUser = 'user-1';

jest.mock('../../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../../src/context/SessionContext'),
  useSession: () => ({ isAuthed: true, configured: true, userId: mockUser }),
}));

// ── auth token — the screen uses the shared refresh-first helper ─────────────

jest.mock('../../../../src/services/apiToken', () => ({
  ...jest.requireActual('../../../../src/services/apiToken'),
  freshToken: jest.fn(async () => 'test-token'),
}));

// ── the login a choice belongs to ─────────────────────────────────────────────

jest.mock('../../../../src/services/messagingOwnerRequest', () => ({
  ...jest.requireActual('../../../../src/services/messagingOwnerRequest'),
  captureMessagingLogin: jest.fn(() => null),
}));

// ── media contributor toggle — flag-gated, not under test ────────────────────

// NOTE: intentionally exhaustive — requireActual would pull in
// FeatureFlagsContext and the view-request service; the module has exactly one
// component export and the screen renders it as a leaf, so a null stub is safe.
jest.mock('../../../../src/features/media/components/ContributorViewOptInToggle', () => ({
  ContributorViewOptInToggle: () => null,
}));

// ── useBottomInset — not under test ──────────────────────────────────────────

// NOTE: intentionally exhaustive — useBottomInset imports native inset hooks
// unavailable in the jest-expo environment; only these three are referenced by
// SettingsUI and their stubs are safe to hard-code.
jest.mock('../../../../src/hooks/useBottomInset', () => ({
  PlainBottomFiller: () => null,
  useBottomInset: () => 0,
  useLayoverAwareBottomInset: () => 0,
}));

// ── KeyboardSafeView — not under test ────────────────────────────────────────

jest.mock('../../../../src/components/ui/KeyboardSafeView', () => {
  const R = require('react');
  const { View } = require('react-native');
  return {
    KeyboardSafeView: ({ children }: { children: React.ReactNode }) =>
      R.createElement(View, null, children),
    KeyboardSafeScrollView: ({ children }: { children: React.ReactNode }) =>
      R.createElement(View, null, children),
  };
});

const mockGetPrivacySettings = getPrivacySettings as jest.Mock;
const mockUpdate = updatePrivacySettings as jest.Mock;
const mockGetMyProfile = getMyProfile as jest.Mock;
const mockUpdateMyProfile = updateMyProfile as jest.Mock;
const mockLogin = captureMessagingLogin as jest.Mock;

const SETTINGS = {
  profile_visibility: 'public', show_profile_picture_publicly: true, show_current_city: true, show_home_country: true,
  show_visited_places: true, show_upcoming_trips: true, show_past_trips: true, show_posts: true, show_stamps: true,
  show_friends: true, show_followers: true, show_real_name: true, allow_messages_from: 'everyone', allow_friend_requests: true,
  allow_follow: true, allow_tagging: true, allow_profile_discovery: true, delayed_posting_default: false, precise_location_visible: false,
};
const PREFS = { defaultStampVisibility: 'private', defaultMemoryVisibility: 'private', showCityMap: true, showPlanStamps: true };

/** What the server has stored, and its answers: each one waits until the test lets it go. */
let stored: Record<string, unknown>;
let open: Array<(outcome?: 'refused' | 'lost' | 'half') => Promise<void>>;
const sent = () => mockUpdate.mock.calls.map(([patch]) => patch);
const isOn = (name: string) => screen.getByLabelText(name).props.value;
const flip = (name: string, on: boolean) => act(async () => { fireEvent(screen.getByLabelText(name), 'valueChange', on); });
const realFetch = globalThis.fetch;
let alert: jest.SpyInstance;

beforeEach(() => {
  stored = { ...SETTINGS };
  open = [];
  mockUser = 'user-1';
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockLogin.mockReturnValue(null);
  mockGetMyProfile.mockResolvedValue({ ok: true, data: { passportVisibility: 'public' } });
  mockGetPrivacySettings.mockImplementation(async () => ({ ok: true, data: { ...stored } }));
  mockUpdate.mockImplementation((patch: object) => new Promise(resolve => {
    open.push(outcome => act(async () => {
      if (outcome !== 'refused') stored = { ...stored, ...patch };
      resolve(outcome ? { ok: false, data: null, message: outcome === 'half' ? 'It could not be applied everywhere.' : undefined } : { ok: true, data: { ...stored } });
    }));
  }));
  (globalThis as unknown as { fetch: unknown }).fetch = async () => ({ ok: true, status: 200, json: async () => PREFS });
});

afterEach(() => {
  (globalThis as unknown as { fetch: unknown }).fetch = realFetch;
  cleanup();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

async function openPage() {
  await act(async () => { render(<PrivacyVisibilityScreen />); });
  await waitFor(() => expect(screen.getByLabelText('Show stamps')).toBeTruthy());
}

describe('Privacy & Visibility: one choice after another', () => {
  it('keeps a choice made during a save, and sends it after the first', async () => {
    await openPage();
    await flip('Show stamps', false);
    await flip('Show who I follow', false);
    expect(sent()).toEqual([{ show_stamps: false }]);
    expect([isOn('Show stamps'), isOn('Show who I follow')]).toEqual([false, false]);
    expect(screen.getByLabelText('Saving privacy settings')).toBeTruthy();

    await open[0]();
    expect(sent()).toEqual([{ show_stamps: false }, { show_friends: false }]);
    expect(isOn('Show who I follow')).toBe(false);
    await open[1]();
    expect([isOn('Show stamps'), isOn('Show who I follow')]).toEqual([false, false]);
    expect(screen.queryByLabelText('Saving privacy settings')).toBeNull();
    expect(alert).not.toHaveBeenCalled();
  });

  it('sends only the last of several choices for one setting that still wait', async () => {
    await openPage();
    await flip('Show stamps', false);
    await flip('Show who I follow', false);
    await flip('Show who I follow', true);
    await flip('Show stamps', true);
    await open[0]();
    await open[1]();
    await open[2]();
    expect(sent()).toEqual([{ show_stamps: false }, { show_friends: true }, { show_stamps: true }]);
    expect(isOn('Show stamps')).toBe(true);
  });

  it('a refused choice goes back to the true one, and the next is still sent', async () => {
    await openPage();
    await flip('Show stamps', false);
    await flip('Show who I follow', false);
    await open[0]('refused');
    expect(alert).toHaveBeenCalledTimes(1);
    expect([isOn('Show stamps'), isOn('Show who I follow')]).toEqual([true, false]);
    await open[1]();
    expect([isOn('Show stamps'), isOn('Show who I follow')]).toEqual([true, false]);
  });

  it('shows what the server holds when only its answer was lost', async () => {
    stored.show_real_name = false;
    await openPage();
    await flip('Show my real name', true);
    await open[0]('lost');
    expect(alert).toHaveBeenCalledTimes(1);
    // The name is shown to others by now. "Off" would be a false comfort.
    expect(isOn('Show my real name')).toBe(true);
  });

  it('shows no switch at all when nobody can say what is in force', async () => {
    await openPage();
    mockGetPrivacySettings.mockResolvedValue({ ok: false, data: null });
    await flip('Show stamps', false);
    await open[0]('refused');
    expect(screen.queryByLabelText('Show stamps')).toBeNull();
    expect(screen.getByText('Failed to load settings.')).toBeTruthy();

    mockGetPrivacySettings.mockResolvedValue({ ok: true, data: { ...stored } });
    await act(async () => { fireEvent.press(screen.getByText('Try again')); });
    await waitFor(() => expect(isOn('Show stamps')).toBe(true));
  });

  it('does not call a profile private that the server could not hide everywhere', async () => {
    await openPage();
    const chosen = (name: RegExp) => screen.getByLabelText(name).props.accessibilityState.checked;
    await act(async () => { fireEvent.press(screen.getByLabelText(/^Private:/)); });
    expect(chosen(/^Private:/)).toBe(true);
    await open[0]('half');
    expect(alert).toHaveBeenCalledWith('Not confirmed', 'It could not be applied everywhere.');
    expect([chosen(/^Private:/), chosen(/^Public:/)]).toEqual([false, true]);
  });

  it('still does not, when another choice is saved or the page is read again', async () => {
    await openPage();
    const chosen = () => ['Private', 'Public'].filter(name => screen.getByLabelText(new RegExp(`^${name}:`)).props.accessibilityState.checked);
    await act(async () => { fireEvent.press(screen.getByLabelText(/^Private:/)); });
    await open[0]('half');
    // Each of these answers carries the whole row, and the row says "private".
    await flip('Show stamps', false);
    await open[1]();
    expect([chosen(), isOn('Show stamps')]).toEqual([['Public'], false]);
    mockGetPrivacySettings.mockResolvedValueOnce({ ok: false, data: null });
    await flip('Show stamps', true);
    await open[2]('refused');
    await act(async () => { fireEvent.press(screen.getByText('Try again')); });
    await waitFor(() => expect(chosen()).toEqual(['Public']));

    // Saved whole: now it is true.
    await act(async () => { fireEvent.press(screen.getByLabelText(/^Private:/)); });
    await open[3]();
    expect(chosen()).toEqual(['Private']);
  });

  it('shows the choices of another account from its own answer only, also when the older one comes last', async () => {
    let late: (() => void) | undefined;
    mockGetPrivacySettings.mockImplementationOnce(() => new Promise(resolve => { late = () => resolve({ ok: true, data: { ...SETTINGS, show_stamps: false } }); }));
    const page = await render(<PrivacyVisibilityScreen />);
    await act(async () => {});
    mockUser = 'user-2';
    await act(async () => { page.rerender(<PrivacyVisibilityScreen />); });
    await waitFor(() => expect(isOn('Show stamps')).toBe(true));
    await act(async () => { late!(); });
    expect(isOn('Show stamps')).toBe(true);
  });

  it('a page that is opened again waits for the choices that are still on their way', async () => {
    const page = await render(<PrivacyVisibilityScreen />);
    await waitFor(() => expect(screen.getByLabelText('Show stamps')).toBeTruthy());
    await flip('Show stamps', false);
    await act(async () => { page.unmount(); });
    const readsBefore = mockGetPrivacySettings.mock.calls.length;
    await act(async () => { render(<PrivacyVisibilityScreen />); });
    expect(mockGetPrivacySettings).toHaveBeenCalledTimes(readsBefore);
    expect(screen.queryByLabelText('Show stamps')).toBeNull();
    await open[0]();
    await waitFor(() => expect(isOn('Show stamps')).toBe(false));
  });

  it('asks again when the login changed under a choice, so that none stands there unsent', async () => {
    let current = true;
    mockLogin.mockImplementation(() => ({ isCurrent: () => current }));
    await openPage();
    await flip('Show stamps', false);
    await flip('Show who I follow', false);
    current = false;
    await open[0]();
    // The first was stored, the second never left the phone.
    await waitFor(() => expect([isOn('Show stamps'), isOn('Show who I follow')]).toEqual([false, true]));
    expect(sent()).toEqual([{ show_stamps: false }]);
  });

  it('never sends a waiting choice into the account of someone who signed in meanwhile', async () => {
    let current = true;
    mockLogin.mockReturnValue({ isCurrent: () => current });
    await openPage();
    await flip('Show stamps', false);
    await flip('Show who I follow', false);
    current = false;
    await open[0]();
    expect(sent()).toEqual([{ show_stamps: false }]);
  });

  it('a Passport choice changed during its save is not called saved', async () => {
    let answer: (() => void) | undefined;
    mockUpdateMyProfile.mockImplementation(() => new Promise(resolve => { answer = () => resolve({ ok: true, data: {} }); }));
    await openPage();
    await flip('Show City Map', false);
    await act(async () => { fireEvent.press(screen.getByLabelText('Save passport settings')); });
    await flip('Show Plan Stamps', false);
    await act(async () => { answer!(); });
    expect(screen.queryByLabelText('Saved')).toBeNull();
    expect(screen.getByLabelText('Save passport settings').props.accessibilityState.disabled).toBe(false);
  });
});
