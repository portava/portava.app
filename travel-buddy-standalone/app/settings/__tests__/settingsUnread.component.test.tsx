/**
 * Travel preferences and the tag choice when they cannot be read or saved.
 *
 * Settings used to show its defaults after a failed read, as if they were the
 * person's own. Every tap sends the whole list, so the first tap replaced their
 * saved interests with that one. A failed save and a failed reset said nothing,
 * or "Done". Connected Features showed "Anyone" as the chosen tag permission, and
 * a language that could not be read as none. An unread account status looked active.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react-native';
import Settings from '../index';
import Connected from '../../profile/edit/connected';
import { fetchPreferences, patchPreferences, resetLearnedPreferences } from '../../../src/services/intelligence.ts';
import { getTagPermission, updateTagPermission } from '../../../src/services/tagging.ts';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, right: 0, left: 0, bottom: 0 }),
}));
// NOTE: intentionally exhaustive — focused throughout the test, without native navigation.
jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]),
  useNavigation: () => ({ addListener: () => () => {} }),
  router: { push: jest.fn(), back: jest.fn() },
}));
const mockProfile = jest.fn();
const mockLanguage = { preferredLanguage: null as string | null, unread: false, reload: jest.fn(), updateLanguage: jest.fn() };
// NOTE: intentionally exhaustive — one signed-in person.
const mockSignOut = jest.fn(async () => {});
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: 'me', configured: true, isAuthed: true, signOut: mockSignOut }),
}));
// NOTE: intentionally exhaustive — the pages ask only for the session and the role.
jest.mock('../../../src/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: { user: { id: 'me' } } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => mockProfile() }) }) }),
  },
}));
jest.mock('../../../src/services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../src/services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => ({ ownerId: 'me', sessionId: 'me', isCurrent: () => true, invalidate: jest.fn() }),
}));
// NOTE: intentionally exhaustive — the question whose account an action belongs to has its own suite.
jest.mock('../../../src/services/forThisAccount', () => ({ forThisAccount: (run: () => unknown) => run }));
// NOTE: intentionally exhaustive — isolate the deletion lookup.
jest.mock('../../../src/services/profile', () => ({ getAccountDeletionRequest: async () => ({ ok: false }), deactivateAccount: async () => ({ ok: true }) }));
// NOTE: intentionally exhaustive — the question about a running location share has its own suite.
jest.mock('../../../src/features/trips/crew/ownShares.ts', () => ({ mayLogOut: async () => true }));
// NOTE: intentionally exhaustive — the three preference calls are the subject.
jest.mock('../../../src/services/intelligence', () => ({
  fetchPreferences: jest.fn(), patchPreferences: jest.fn(), resetLearnedPreferences: jest.fn(),
}));
jest.mock('../../../src/services/tagging', () => ({
  ...jest.requireActual('../../../src/services/tagging'),
  getTagPermission: jest.fn(),
  updateTagPermission: jest.fn(),
  fetchPendingTags: async () => ({ status: 'disabled' }),
}));
// NOTE: intentionally exhaustive — the Telegraph switches have their own suite.
jest.mock('../../../src/components/settings/TelegraphSettings', () => ({ useTelegraphSettings: () => ({ status: null, settings: null }) }));
// NOTE: intentionally exhaustive — no flag provider needed for rendering unrelated rows.
jest.mock('../../../src/context/FeatureFlagsContext', () => ({ useFeatureFlags: () => ({ isEnabled: () => false }) }));
// NOTE: intentionally exhaustive — no live feature configuration.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: false }) }));
// NOTE: intentionally exhaustive — isolate unrelated native input.
jest.mock('../../../src/platform/input-assistance/components/InputAssistanceSettings', () => ({ InputAssistanceSettings: () => null }));
// NOTE: intentionally exhaustive — the language store has its own suite.
jest.mock('../../../src/context/LanguagePreferenceContext', () => ({ useLanguagePreference: () => mockLanguage }));

const readPrefs = fetchPreferences as jest.Mock;
const savePrefs = patchPreferences as jest.Mock;
const reset = resetLearnedPreferences as jest.Mock;
const readTag = getTagPermission as jest.Mock;
const saveTag = updateTagPermission as jest.Mock;
const UNREAD = 'Your travel preferences could not be loaded. Nothing you saved was changed.';
const TAG_UNREAD = 'Who can tag you could not be loaded, so no choice is shown here.';
const mine = (interests: string[]) => ({ ok: true, data: { explicit: { interests } } });
const chip = (name: string) => screen.queryAllByRole('button', { name })[0] ?? null;
const picked = (name: string) => chip(name)?.props.accessibilityState?.selected;

let alert: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  mockProfile.mockResolvedValue({ data: { role: 'user', account_status: 'active' }, error: null });
  mockLanguage.unread = false;
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { alert.mockRestore(); });

describe('Settings, travel preferences', () => {
  it('offers no choices after a failed read, and the saved ones after a retry', async () => {
    readPrefs.mockResolvedValueOnce({ ok: false, error: 'offline' });
    readPrefs.mockResolvedValue(mine(['beach', 'culture']));
    await render(<Settings />);
    await screen.findByText(UNREAD);
    expect(chip('beach')).toBeNull();
    expect(chip('food')).toBeNull();
    expect(savePrefs).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByText('Try again'));
    await waitFor(() => expect(picked('beach')).toBe(true));
    expect(screen.queryByText(UNREAD)).toBeNull();
    for (const row of ['Reset learned preferences', 'Privacy settings', 'Blocked accounts', 'Reminders']) expect(chip(row)).toBeTruthy();

    savePrefs.mockResolvedValue({ ok: true });
    await fireEvent.press(chip('food')!);
    expect(savePrefs).toHaveBeenCalledWith({ interests: ['beach', 'culture', 'food'] });
    expect(alert).not.toHaveBeenCalled();
  });

  it('a choice that was not saved is told, and the page goes back to what is stored', async () => {
    readPrefs.mockResolvedValue(mine(['beach']));
    savePrefs.mockResolvedValue({ ok: false });
    await render(<Settings />);
    await waitFor(() => expect(picked('beach')).toBe(true));
    await fireEvent.press(chip('food')!);
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Not saved', expect.any(String)));
    await waitFor(() => expect(picked('food')).toBe(false));
    expect(picked('beach')).toBe(true);
  });

  it('the same for somebody who has saved nothing yet', async () => {
    readPrefs.mockResolvedValue({ ok: true, data: {} });
    savePrefs.mockResolvedValue({ ok: false });
    await render(<Settings />);
    await waitFor(() => expect(chip('food')).toBeTruthy());
    await fireEvent.press(chip('food')!);
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Not saved', expect.any(String)));
    await waitFor(() => expect(picked('food')).toBe(false));
  });

  it.each([
    [true, 'Done'],
    [false, 'Not reset'],
  ])('a reset that answered ok=%s says %s', async (ok, title) => {
    readPrefs.mockResolvedValue(mine([]));
    reset.mockResolvedValue({ ok });
    await render(<Settings />);
    await fireEvent.press(await screen.findByText(/^Reset learned/i));
    const buttons = alert.mock.calls[0][2] as Array<{ text: string; onPress?: () => unknown }>;
    await act(async () => { await buttons.find((b) => b.text === 'Reset')!.onPress!(); });
    expect(alert).toHaveBeenLastCalledWith(title, expect.any(String));
  });
});

describe('Settings, the account status', () => {
  const RETRY = 'Account status not loaded. Tap to try again.';
  it('offers neither change after a failed read, and the right one after a retry', async () => {
    readPrefs.mockResolvedValue(mine([]));
    mockProfile.mockResolvedValueOnce({ data: null, error: { message: 'busy' } });
    mockProfile.mockResolvedValue({ data: { role: 'user', account_status: 'deactivated' }, error: null });
    await render(<Settings />);
    await screen.findByText(RETRY);
    expect(screen.queryByText('Deactivate account')).toBeNull();
    expect(screen.queryByText('Reactivate account')).toBeNull();
    expect(screen.getByText('Delete account')).toBeTruthy();

    await fireEvent.press(screen.getByText(RETRY));
    await screen.findByText('Reactivate account');
    expect(screen.queryByText(RETRY)).toBeNull();
    expect(screen.queryByText('Deactivate account')).toBeNull();
  });

  it('CONTROL: an active account can be deactivated', async () => {
    readPrefs.mockResolvedValue(mine([]));
    await render(<Settings />);
    await screen.findByText('Deactivate account');
    expect(screen.queryByText(RETRY)).toBeNull();
  });

  it('signs out on every device after deactivating, and only on this one with "Log out"', async () => {
    readPrefs.mockResolvedValue(mine([]));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await render(<Settings />);
    await fireEvent.press(await screen.findByText('Deactivate account'));
    await act(async () => { alert.mock.calls.at(-1)![2]!.find((button) => button.text === 'Deactivate')!.onPress!(); });
    expect(mockSignOut.mock.calls).toEqual([['everywhere']]);
    await fireEvent.press(screen.getByText('Log out'));
    expect(mockSignOut.mock.calls).toEqual([['everywhere'], []]);
    alert.mockRestore();
  });
});

it('Connected Features: an unread language is read again, and "same as message settings" is not claimed', async () => {
  readTag.mockResolvedValue({ ok: true, data: { tagPermission: 'nobody' } });
  mockLanguage.unread = true;
  await render(<Connected />);
  await fireEvent.press(await screen.findByText('Could not be loaded. Tap to try again.'));
  expect(mockLanguage.reload).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Translation language')).toBeNull();
});

it('Connected Features: the language row says its language, and that a new one is being saved', async () => {
  readTag.mockResolvedValue({ ok: true, data: { tagPermission: 'nobody' } });
  let saved: (value: unknown) => void = () => {};
  mockLanguage.updateLanguage.mockReturnValue(new Promise((resolve) => { saved = resolve; }));
  await render(<Connected />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Preferred language', value: { text: 'Same as message settings' }, busy: false }));
  // One of several languages, of which one is chosen: said as that, not as a plain button.
  const french = await screen.findByRole('radio', { name: 'French', checked: false });
  expect(screen.getByRole('radio', { name: 'Same as message settings', checked: true })).toBeTruthy();
  await act(async () => { void french.props.onClick({ nativeEvent: {}, persist() {}, stopPropagation() {} }); }); // not awaited: the answer is still out
  expect(screen.getByRole('button', { name: 'Preferred language', busy: true })).toBeTruthy();
  await act(async () => { saved({ ok: true }); });
  expect(screen.getByRole('button', { name: 'Preferred language', busy: false })).toBeTruthy();
});

describe('Connected Features, who can tag you', () => {
  it('shows no choice as chosen after a failed read, and the saved one after a retry', async () => {
    readTag.mockResolvedValueOnce({ ok: false, error: 'offline' });
    readTag.mockResolvedValue({ ok: true, data: { tagPermission: 'nobody' } });
    await render(<Connected />);
    await screen.findByText(TAG_UNREAD);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);

    await fireEvent.press(screen.getByText('Try again'));
    await waitFor(() => expect(screen.queryAllByRole('radio').length).toBeGreaterThan(0));
    const on = screen.getAllByRole('radio').filter((r) => r.props.accessibilityState?.selected);
    expect(on).toHaveLength(1);
    expect(saveTag).not.toHaveBeenCalled();
  });
});
