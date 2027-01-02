import React from 'react';
import { render, act } from '@testing-library/react-native';
import Settings from '../index';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

let mockViewer = 'guest';
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
// NOTE: intentionally exhaustive — focused throughout the test, without native navigation.
jest.mock('expo-router', () => ({ useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]), router: {} }));
// NOTE: intentionally exhaustive — local viewer and the SDK stub below share the same identity.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: mockViewer, configured: true, isAuthed: true }),
}));
// NOTE: intentionally exhaustive — real observer, fake SDK transport.
jest.mock('../../../src/lib/supabase', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: {
    auth: {
      listeners,
      getSession: async () => ({ data: { session: { user: { id: mockViewer } } } }),
      onAuthStateChange: (listener: unknown) => {
        listeners.add(listener);
        return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
      },
    },
    from: () => ({ select: () => ({ eq: (_field: string, id: string) => ({
      maybeSingle: async () => ({ data: { role: id === 'staff' ? 'admin' : 'user', account_status: 'active' } }),
    }) }) }),
  } };
});
// NOTE: intentionally exhaustive — issue a synthetic token to the current viewer.
jest.mock('../../../src/services/apiToken.ts', () => ({
  freshToken: async () => require('../../../src/services/__tests__/observedOwnerSessionFixture.ts').observedOwnerAccessToken(mockViewer, mockViewer),
}));
// NOTE: intentionally exhaustive — isolate unrelated deletion lookup.
jest.mock('../../../src/services/profile', () => ({ getAccountDeletionRequest: async () => ({ ok: false }) }));
// NOTE: intentionally exhaustive — isolate unrelated chat preferences.
jest.mock('../../../src/services/telegraphChat', () => ({ getTelegraphChatSettings: async () => null }));
// NOTE: intentionally exhaustive — isolate unrelated preference reads.
jest.mock('../../../src/services/intelligence', () => ({ fetchPreferences: async () => ({ ok: false }) }));
// NOTE: intentionally exhaustive — no flag provider needed for rendering unrelated rows.
jest.mock('../../../src/context/FeatureFlagsContext', () => ({ useFeatureFlags: () => ({ isEnabled: () => false }) }));
// NOTE: intentionally exhaustive — no live feature configuration.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: false }) }));
// NOTE: intentionally exhaustive — isolate unrelated native input.
jest.mock('../../../src/platform/input-assistance/components/InputAssistanceSettings', () => ({ InputAssistanceSettings: () => null }));

const originalFetch = global.fetch;
const origin = process.env.EXPO_PUBLIC_API_BASE_URL;
function switchTo(id: string) {
  mockViewer = id;
  setDiscoveryViewerFromSession(id);
  seedObservedOwnerSession(id, id);
}
beforeEach(() => {
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  global.fetch = jest.fn(async () => ({
    ok: true, status: 200, json: async () => ({ flags: [{ flag: 'disable_posting', enabled: true }] }),
  } as Response));
});
afterEach(() => {
  jest.useRealTimers();
  if (origin === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = origin;
  global.fetch = originalFetch;
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

it('polls only for the current admin and removes the count when a member signs in', async () => {
  switchTo('guest');
  const screen = await render(<Settings />);
  await act(async () => { jest.advanceTimersByTime(120_000); });
  expect(global.fetch).not.toHaveBeenCalled();
  await act(async () => { switchTo('staff'); });
  await screen.rerender(<Settings />);
  expect(screen.getByText('1 active')).toBeTruthy();
  expect(global.fetch).toHaveBeenCalledTimes(1);
  await act(async () => { jest.advanceTimersByTime(60_000); });
  expect(global.fetch).toHaveBeenCalledTimes(2);
  await act(async () => { switchTo('member'); });
  await screen.rerender(<Settings />);
  await act(async () => { jest.advanceTimersByTime(120_000); });
  expect(screen.queryByText('Admin')).toBeNull();
  expect(screen.queryByText('1 active')).toBeNull();
  expect(global.fetch).toHaveBeenCalledTimes(2);
  await screen.unmount();
});
