/** The settings screen in Arabic: its words change, what it does and what it stores does not. */
import React from 'react';
import { inLanguage } from '../../../src/i18n/testing/inLanguage.ts';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, right: 0, left: 0, bottom: 0 }),
}));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]), // focused throughout
}));
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => ({ userId: 'me', configured: true, isAuthed: true, signOut: jest.fn() }),
}));
let mockStatus = 'active';
// NOTE: intentionally exhaustive — the page asks only for the session, the role and the status.
jest.mock('../../../src/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: 'admin', account_status: mockStatus }, error: null }) }) }) }),
  },
}));
jest.mock('../../../src/services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../src/services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => ({ ownerId: 'me', sessionId: 'me', isCurrent: () => true, invalidate: jest.fn() }),
}));
let mockDeletion: { ok: boolean; data?: object } = { ok: false };
jest.mock('../../../src/services/profile', () => ({
  ...jest.requireActual('../../../src/services/profile'),
  getAccountDeletionRequest: async () => mockDeletion, deactivateAccount: jest.fn(),
}));
jest.mock('../../../src/services/intelligence', () => ({
  ...jest.requireActual('../../../src/services/intelligence'),
  fetchPreferences: jest.fn(), patchPreferences: jest.fn(async () => ({ ok: true })),
}));
jest.mock('../../../src/services/telegraphChat', () => ({
  ...jest.requireActual('../../../src/services/telegraphChat'),
  getTelegraphChatSettings: async () => ({ show_telegraph_dm: true, show_telegraph_trip: false, show_telegraph_circle: true }),
}));
jest.mock('../../../src/services/ownedApiRequest', () => ({
  ...jest.requireActual('../../../src/services/ownedApiRequest'),
  fetchOwnedApi: async () => ({ ok: true, status: 200, json: async () => ({ flags: [{ flag: 'disable_posting', enabled: true }] }) }),
}));
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  ...jest.requireActual('../../../src/context/FeatureFlagsContext'), useFeatureFlags: () => ({ isEnabled: () => true }),
}));
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({
  ...jest.requireActual('../../../src/hooks/useRentABuddyFlag'), useRentABuddyFlag: () => ({ enabled: true }),
}));
// NOTE: intentionally exhaustive — the consent rows are an area of their own.
jest.mock('../../../src/platform/input-assistance/components/InputAssistanceSettings', () => ({ InputAssistanceSettings: () => null }));

const { act, fireEvent, render, screen, waitFor, englishOnScreen } = inLanguage('ar');
const { default: Settings } = require('../index') as typeof import('../index');
const { Alert } = require('react-native') as typeof import('react-native');
const { router } = require('expo-router') as typeof import('expo-router');
const { fetchPreferences, patchPreferences } = require('../../../src/services/intelligence.ts') as typeof import('../../../src/services/intelligence.ts');
const { deactivateAccount } = require('../../../src/services/profile.ts') as typeof import('../../../src/services/profile.ts');

const STREET_FOOD = 'طعام الشارع';
const SEAFOOD = 'المأكولات البحرية';

beforeEach(() => {
  jest.clearAllMocks();
  mockStatus = 'active'; mockDeletion = { ok: false };
  jest.mocked(fetchPreferences).mockResolvedValue({ ok: true, data: { explicit: { foodPreferences: ['seafood'] } } } as never);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(router, 'push').mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); });

it('shows no English, for an administrator with everything switched on', async () => {
  await render(<Settings />);
  await screen.findByText('واحد مفعّل');
  await screen.findByText(STREET_FOOD);
  expect(englishOnScreen('settings')).toEqual([]);
});

it('opens the same pages', async () => {
  await render(<Settings />);
  await fireEvent.press(await screen.findByText('الحسابات المحظورة'));
  await fireEvent.press(screen.getByLabelText('لغة التطبيق: \u2068العربية\u2069'));
  expect(jest.mocked(router.push).mock.calls).toEqual([['/blocked-users'], ['/settings/language']]);
});

it('stores a choice under its English value', async () => {
  await render(<Settings />);
  await fireEvent.press(await screen.findByText(STREET_FOOD));
  expect(patchPreferences).toHaveBeenCalledWith({ foodPreferences: ['seafood', 'street food'] });
  const picked = (label: string) => screen.getByRole('button', { name: label }).props.accessibilityState.selected;
  await waitFor(() => expect([picked(STREET_FOOD), picked(SEAFOOD)]).toEqual([true, true]));
});

it('asks and answers in the language, dates included', async () => {
  jest.mocked(deactivateAccount).mockResolvedValue({ ok: false, data: null });
  await render(<Settings />);
  await fireEvent.press(await screen.findByText('تعطيل الحساب'));
  const [question, , buttons] = jest.mocked(Alert.alert).mock.calls[0];
  expect(question).toBe('تعطيل الحساب؟');
  await act(async () => { await buttons!.find((button) => button.text === 'تعطيل')!.onPress!(); });
  expect(Alert.alert).toHaveBeenLastCalledWith('خطأ', 'تعذّر التعطيل. يُرجى إعادة المحاولة.');
  await screen.unmount();

  mockDeletion = { ok: true, data: { pending: true, scheduledAt: '2126-01-02T00:00:00Z', selfRecoverableUntil: '2126-03-04T12:00:00Z' } };
  await render(<Settings />);
  await screen.findByText(/^يمكنك استعادة ملفك الشخصي حتى .*2126/);
  expect(englishOnScreen('settings')).toEqual([]);
});
