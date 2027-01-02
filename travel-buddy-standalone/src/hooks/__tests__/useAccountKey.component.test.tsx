/**
 * The app's own sign-out makes Discovery anonymous first; the observed login ends later, and by then the Discovery
 * viewer does not change any more. Whoever is keyed by the account must still hear it, without a parent that renders.
 */
import React from 'react';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import { useAccountKey } from '../useAccountKey.ts';
import { LayoverCrewLocationCard } from '../../components/layover/LayoverCrewLocationCard.tsx';
import { openDiscoveryLease, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../services/apiToken.ts', () => ({ ...jest.requireActual('../../services/apiToken.ts'), freshToken: jest.fn(async () => 't') }));

beforeEach(() => { setDiscoveryViewerFromSession('me'); seedObservedOwnerSession('me', 's'); });
afterEach(() => { jest.restoreAllMocks(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });

const signOutInTheApp = async () => {
  await act(async () => { setDiscoveryViewerFromSession(null); });
  await act(async () => { emitObservedAuthEvent('SIGNED_OUT', null); });
  await act(async () => { setDiscoveryViewerFromSession(null); });
};

it('follows the login in the order of the app\'s own sign-out, and the next sign-in', async () => {
  const seen: unknown[] = [];
  const view = await renderHook(() => { const key = useAccountKey(); seen.push(key); return key; });
  await signOutInTheApp();
  expect(view.result.current).toBe('anon');
  await act(async () => { emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('other', 'o')); });
  expect(view.result.current).toBe('u:other');
  await act(async () => { setDiscoveryViewerFromSession('other'); });
  expect([...new Set(seen)]).toEqual(['u:me', 'anon', 'u:other']);
});

it('does not change while a token cannot be renewed, nor when it is renewed', async () => {
  const seen: unknown[] = [];
  await renderHook(() => { seen.push(useAccountKey()); });
  await act(async () => { openDiscoveryLease(null); });
  await act(async () => { emitObservedAuthEvent('TOKEN_REFRESHED', observedOwnerSession('me', 's')); });
  await act(async () => { setDiscoveryViewerFromSession('me'); });
  expect(new Set(seen)).toEqual(new Set(['u:me']));
});

it('the layover crew card withdraws every position at once, here and on the map', async () => {
  const ends = new Date(Date.now() + 3_600_000).toISOString();
  jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
    ok: true, available: true, inCrew: true, crewId: 'c', maxShareMinutes: 240, shareEndsBy: ends, preciseControl: { enabled: false }, mine: null, crewmatesWithheld: null,
    crewmates: [{ userId: 'a', label: 'Night market', precision: 'venue', purpose: 'presence_in_context', sharedAt: new Date().toISOString(), endsAt: ends, position: null, ring: null, proximity: 'close', handle: 'ann', name: 'Ann' }],
  }) } as unknown as Response).mockImplementation(() => new Promise(() => {}));
  const onRead = jest.fn();
  await render(<LayoverCrewLocationCard sessionId="s1" timezone="UTC" onRead={onRead} />);
  await waitFor(() => expect(screen.getByText(/Night market/)).toBeTruthy());
  await signOutInTheApp();
  expect(screen.queryByText(/Night market/)).toBeNull();
  expect(onRead.mock.lastCall[0].ok).toBe(false);
});
