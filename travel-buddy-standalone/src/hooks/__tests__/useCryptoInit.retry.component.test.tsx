/**
 * This phone is registered for encrypted chats once per login. Without a server at that moment it stayed unregistered,
 * and encrypted chats closed, until the app was left and opened again. A registration whose answer was lost can have
 * been made, so it is not simply repeated: a harmless read waits for the server first.
 */
import { AppState, type AppStateStatus } from 'react-native';
import { act, cleanup, renderHook } from '@testing-library/react-native';
// NOTE: intentionally exhaustive — an observed SDK session without a client.
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive — only who is signed in is read here.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'me' }) }));
// NOTE: intentionally exhaustive — the storage migration is not under test.
jest.mock('../../lib/e0Migration.ts', () => ({ runE0Migration: jest.fn(async () => {}) }));
// NOTE: intentionally exhaustive — the native keys are not under test; the registration goes through the hook's own requests.
jest.mock('../../lib/cryptoIdentity.ts', () => ({ initCryptoIdentity: jest.fn(), onKeyPackageConsumed: () => () => {} }));
jest.mock('../../services/ownedApiRequest.ts', () => ({ ...jest.requireActual('../../services/ownedApiRequest.ts'), fetchOwnedApi: jest.fn() }));

import { useCryptoInit } from '../useCryptoInit.ts';
import { initCryptoIdentity } from '../../lib/cryptoIdentity.ts';
import { fetchOwnedApi } from '../../services/ownedApiRequest.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

const register = jest.mocked(initCryptoIdentity);
const request = jest.mocked(fetchOwnedApi);
const reads = () => request.mock.calls.filter(([, options]) => options?.method === 'GET').length;
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const reply = (status: number) => ({ ok: status < 400, status, json: async () => ({}) });
let listeners = new Set<(state: AppStateStatus) => void>();
const to = (state: AppStateStatus) => act(async () => { for (const listener of [...listeners]) listener(state); });

beforeEach(() => {
  jest.useFakeTimers();
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 'one');
  listeners = new Set();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    listeners.add(listener as (state: AppStateStatus) => void);
    return { remove: () => { listeners.delete(listener as (state: AppStateStatus) => void); } };
  });
  request.mockReset().mockRejectedValue(new TypeError('Network request failed'));
  register.mockReset().mockImplementation(async ({ apiPost }) => {
    if ((await apiPost('/me/crypto-devices', {})).error) throw new Error('Crypto device registration failed.');
  });
});
afterEach(async () => {
  await cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it.each([['cannot be reached', undefined], ['is not ready', 503]])('registers this phone by itself once the server is back, when it %s at first', async (_what, status) => {
  if (status) request.mockResolvedValue(reply(status));
  await renderHook(() => useCryptoInit());
  await wait(60_000);
  expect(register).toHaveBeenCalledTimes(1);
  expect(reads()).toBeLessThanOrEqual(7);
  request.mockResolvedValue(reply(200));
  await wait(31_000);
  expect(register).toHaveBeenCalledTimes(2);
  const asked = request.mock.calls.length;
  await wait(300_000);
  expect(register).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenCalledTimes(asked);
});

it('registers once more at most when only its answers get lost, and again after the next return to the app', async () => {
  request.mockImplementation(async (_path, options) => { if (options?.method === 'POST') throw new Error('Request timed out. Try again.'); return reply(200); });
  await renderHook(() => useCryptoInit());
  await wait(300_000);
  expect(register).toHaveBeenCalledTimes(2);
  request.mockResolvedValue(reply(200));
  await to('active');
  await wait(300_000);
  expect(register).toHaveBeenCalledTimes(3);
});

it('does not queue one more registration when the read of an ended wait is answered after the return to the app', async () => {
  await renderHook(() => useCryptoInit());
  const held: Record<string, Array<(answer: ReturnType<typeof reply> | Error) => void>> = { GET: [], POST: [] };
  request.mockImplementation((_path, options) => new Promise((resolve, reject) => {
    held[options!.method!].push(answer => (answer instanceof Error ? reject(answer) : resolve(answer as never)));
  }));
  await wait(2_000);
  expect(held.GET).toHaveLength(1); // the wait for the server asks, and its answer is on its way
  await to('active');
  expect(register).toHaveBeenCalledTimes(2);
  await act(async () => { held.GET[0](reply(200)); });
  await wait(100);
  await act(async () => { held.POST[0](new Error('Request timed out. Try again.')); });
  await wait(100);
  expect(register).toHaveBeenCalledTimes(2); // this answer was lost too, so the server is read first again
  expect(held.GET).toHaveLength(2);
  await act(async () => { held.GET[1](reply(200)); });
  await wait(100);
  expect(register).toHaveBeenCalledTimes(3);
});

it('does not repeat a refusal, or keys that are damaged', async () => {
  request.mockResolvedValue(reply(403));
  await renderHook(() => useCryptoInit());
  await wait(300_000);
  expect(request).toHaveBeenCalledTimes(1);
  await cleanup();
  register.mockReset().mockRejectedValue(new Error('The existing encrypted-message identity is incomplete.'));
  await renderHook(() => useCryptoInit());
  await wait(300_000);
  expect(register).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(1);
});

it('is quiet in the background and after it is gone', async () => {
  await renderHook(() => useCryptoInit());
  await wait(0);
  await to('background');
  const asked = request.mock.calls.length;
  await wait(300_000); expect(request).toHaveBeenCalledTimes(asked);
  await cleanup();
  await wait(300_000); expect(request).toHaveBeenCalledTimes(asked);
});
