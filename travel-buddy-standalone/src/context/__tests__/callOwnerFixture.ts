import { jest, beforeEach, afterEach } from '@jest/globals';

// NOTE: Only the auth transport is synthetic. The SDK observer and scope
// change notifications run in the same order as the app.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return {
    isSupabaseConfigured: true,
    supabase: { auth: { listeners, onAuthStateChange(listener: unknown) {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    } } },
  };
});
import { seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent,
  observedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';

export function changeSession(uid: string | null, sid = 'next') {
  if (uid) emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(uid, sid));
  else emitObservedAuthEvent('SIGNED_OUT', null);
  setDiscoveryViewerFromSession(uid);
}

beforeEach(() => {
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 'initial');
});
afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});
