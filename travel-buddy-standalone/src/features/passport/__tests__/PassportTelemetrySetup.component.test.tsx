import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
// NOTE: intentionally exhaustive — record SDK events for the real session observer.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    listeners,
    onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
import { setDiscoveryViewerFromSession, invalidateDiscoveryCaches } from '../../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, observedOwnerAccessToken } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { PassportTelemetrySetup } from '../PassportTelemetrySetup.tsx';
import { currentPassportTelemetry } from '../installPassportTelemetry.ts';
import { trackPassportViewed } from '../passportTelemetry.ts';
import { freshToken } from '../../../services/apiToken.ts';

jest.mock('../../../services/apiToken', () => ({
  ...jest.requireActual('../../../services/apiToken'),
  freshToken: jest.fn(),
}));

const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const original = global.fetch;
const requests: string[][] = [];
let actor = 'first';
let session = 'one';
let status = 202;
function transport() { return currentPassportTelemetry()!.transport; }
async function change(next: string, id: string) {
  await act(async () => {
    actor = next;
    session = id;
    setDiscoveryViewerFromSession(actor || null);
    emitObservedAuthEvent(actor ? 'SIGNED_IN' : 'SIGNED_OUT', actor ? observedOwnerSession(actor, id) : null);
  });
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  requests.length = 0;
  actor = 'first';
  session = 'one';
  status = 202;
  setDiscoveryViewerFromSession(actor);
  seedObservedOwnerSession(actor, session);
  (freshToken as jest.Mock).mockReset().mockImplementation(async () => actor ? observedOwnerAccessToken(actor, session) : null);
  global.fetch = jest.fn(async (_url: string, init: RequestInit) => {
    const batch = JSON.parse(String(init.body));
    const matched = (init.headers as Record<string, string>).Authorization === 'Bearer ' + observedOwnerAccessToken(actor, session);
    requests.push([matched ? actor : 'wrong credentials', ...batch.events.map((e: any) => e.payload.subjectId)]);
    return { ok: status === 202, status };
  }) as unknown as typeof fetch;
});

afterEach(() => {
  currentPassportTelemetry()?.dispose();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch = original;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

it.each([['second', 'two'], ['first', 'replacement']])('retires queued events on %s / %s', async (user, id) => {
  await render(<PassportTelemetrySetup />);
  trackPassportViewed('old', 'follower');
  const old = transport();
  await change(user, id);
  trackPassportViewed('new', 'self');
  await transport().flush();
  expect(requests).toEqual([[user, 'new']]);
  expect(old.diagnostics().queueDepth).toBe(0);
});

it('drops signed-out events instead of attaching them to the next account', async () => {
  await render(<PassportTelemetrySetup />);
  trackPassportViewed('private');
  await change('', '');
  trackPassportViewed('anonymous');
  await change('second', 'two');
  trackPassportViewed('new');
  await transport().flush();
  expect(requests).toEqual([['second', 'new']]);
});

it('keeps ordinary token refresh and retries a transient failure for the same viewer only', async () => {
  await render(<PassportTelemetrySetup />);
  status = 503;
  trackPassportViewed('first-event');
  await transport().flush();
  await act(async () => { emitObservedAuthEvent('TOKEN_REFRESHED', observedOwnerSession(actor, session)); });
  status = 202;
  await transport().flush();
  expect(requests).toEqual([['first', 'first-event'], ['first', 'first-event']]);
  status = 503;
  trackPassportViewed('stale');
  await transport().flush();
  status = 202;
  await act(async () => { invalidateDiscoveryCaches(); });
  trackPassportViewed('after-withdrawal');
  await transport().flush();
  expect(requests.slice(2)).toEqual([['first', 'stale'], ['first', 'after-withdrawal']]);
});

it('checks the current session again after token refresh, before sending', async () => {
  await render(<PassportTelemetrySetup />);
  let done!: (s: string) => void;
  (freshToken as jest.Mock).mockImplementationOnce(() => new Promise(resolve => { done = resolve; }));
  trackPassportViewed('stale');
  const old = transport();
  const sending = old.flush();
  await waitFor(() => expect(freshToken).toHaveBeenCalledTimes(1));
  await change('second', 'two');
  done(observedOwnerAccessToken(actor, session));
  await sending;
  expect(requests).toEqual([]);
  expect(old.diagnostics().queueDepth).toBe(0);
});

it('does not requeue a failed request that returned after logout', async () => {
  await render(<PassportTelemetrySetup />);
  let done!: (r: Response) => void;
  (global.fetch as jest.Mock).mockImplementationOnce(() => new Promise(resolve => { done = resolve; }));
  trackPassportViewed('stale');
  const old = transport();
  const sending = old.flush();
  await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
  await change('', '');
  done({ ok: false, status: 500 } as Response);
  await sending;
  expect(old.diagnostics().queueDepth).toBe(0);
  expect(old.diagnostics().nextFlushInMs).toBeNull();
});

it('rejects a mismatched credential even without a session notification and recovers on a valid retry', async () => {
  await render(<PassportTelemetrySetup />);
  (freshToken as jest.Mock).mockResolvedValueOnce(observedOwnerAccessToken('other', 'two'));
  trackPassportViewed('private');
  await transport().flush();
  expect(requests).toEqual([]);
  await transport().flush();
  expect(requests).toEqual([['first', 'private']]);
});
