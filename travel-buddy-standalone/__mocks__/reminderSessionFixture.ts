import { cleanup } from '@testing-library/react-native';
import { setDiscoveryViewerFromSession } from '../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../src/services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: intentionally exhaustive — synthetic sign-in transport for local reminder screens.
jest.mock('../src/lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    listeners,
    onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});

beforeEach(() => {
  setDiscoveryViewerFromSession('user-1');
  seedObservedOwnerSession('user-1', 'first');
});
afterEach(async () => {
  await cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});
