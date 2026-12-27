/**
 * When a login ends, the pages stay where they are until the sign-in page takes their place.
 *
 * The gate used to draw its waiting screen in between, for as long as the old account's storage took to erase. All pages
 * were thrown away at once, also under a camera or photo library that was open above one of them: on an iPhone the
 * picture of that page stayed on the screen for good.
 */
import React from 'react';
import { Text } from 'react-native';
import { act, render, waitFor } from '@testing-library/react-native';

let mockAuthCallback: ((uid: string | null, sessionId?: string) => void) | null = null;
let mockErased: () => void = () => {};
// NOTE: exhaustive by design: the real module reaches the API client chain at import time.
jest.mock('../../services/profile.ts', () => ({
  TOKEN_UNAVAILABLE: 'token_unavailable',
  getAccountStatus: jest.fn(async () => ({ ok: true, data: { accountStatus: 'active', deletionScheduledAt: null } })),
  reactivateAccount: jest.fn(), cancelAccountDeletion: jest.fn(),
}));
// NOTE: exhaustive by design: the login's events are what these cases are about.
jest.mock('../../services/auth.ts', () => ({
  getSessionUserId: async () => 'first',
  onAuthChange: (listener: typeof mockAuthCallback) => { mockAuthCallback = listener; return () => { mockAuthCallback = null; }; },
  signOut: jest.fn(async () => {}), ensureProfile: jest.fn(async () => {}),
}));
// NOTE: exhaustive by design: the real module constructs a Supabase client at import time.
jest.mock('../../lib/supabase.ts', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: { getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) },
    from: () => ({ select: () => ({ eq: () => ({ abortSignal: () => ({ maybeSingle: async () => ({ data: { role: null } }) }) }) }) }),
  },
}));
// NOTE: exhaustive by design: these four reach the API client chain at import time and only do work beside the login.
jest.mock('../../services/circle.ts', () => ({ pauseOnSessionEnd: jest.fn(async () => {}) }));
// NOTE: exhaustive by design: see above.
jest.mock('../../services/savedPostsCache.ts', () => ({ clearForUser: jest.fn(), primeSaved: jest.fn() }));
// NOTE: exhaustive by design: see above.
jest.mock('../../services/postEngagement.ts', () => ({ fetchMySavedPostIds: jest.fn(async () => []) }));
// NOTE: exhaustive by design: see above.
jest.mock('../../services/compass.ts', () => ({ clearCachedFeed: jest.fn(async () => {}) }));
// NOTE: exhaustive by design: the erasure takes as long as a case wants. The change of login and the list of ended logins
// each ask for one; mockErased() ends them all.
jest.mock('../../features/telegraph/outbox/runtime.ts', () => ({ clearTelegraphOutboxForOwner: () => new Promise<boolean>((resolve) => { const earlier = mockErased; mockErased = () => { earlier(); resolve(true); }; }) }));

import { SessionProvider, useSession } from '../../context/SessionContext.tsx';
import { AccountStatusGate } from '../AccountStatusGate.tsx';

let opened = 0, closed = 0;
function Pages() {
  const { userId } = useSession();
  React.useEffect(() => { opened += 1; return () => { closed += 1; }; }, []);
  return <Text>{userId ?? 'nobody'}</Text>;
}
beforeEach(() => { opened = 0; closed = 0; });

async function signedIn() {
  const view = await render(<SessionProvider><AccountStatusGate><Pages /></AccountStatusGate></SessionProvider>);
  await waitFor(() => expect(view.getByText('first')).toBeTruthy());
  opened = 0; closed = 0;
  return view;
}

it('keeps the pages of an ended login until they make way themselves, however long the erasure takes', async () => {
  const view = await signedIn();
  await act(async () => { mockAuthCallback!(null); });
  expect(view.getByText('nobody')).toBeTruthy();
  expect([opened, closed]).toEqual([0, 0]);
  await act(async () => { mockErased(); });
  expect(view.getByText('nobody')).toBeTruthy();
  expect([opened, closed]).toEqual([0, 0]);
});

it('still lets nobody in before the erasure of the login before is through', async () => {
  const view = await signedIn();
  await act(async () => { mockAuthCallback!(null); });
  await act(async () => { mockAuthCallback!('second', 'two'); });
  expect(view.queryByText('second')).toBeNull();
  await act(async () => { mockErased(); });
  await waitFor(() => expect(view.getByText('second')).toBeTruthy());
});

it('takes the pages of one person away before another one comes in without a sign-out between', async () => {
  const view = await signedIn();
  await act(async () => { mockAuthCallback!('second', 'two'); });
  expect([view.queryByText('first'), closed]).toEqual([null, 1]);
  await act(async () => { mockErased(); });
  await waitFor(() => expect(view.getByText('second')).toBeTruthy());
  expect(opened).toBe(1);
});
