/**
 * Push device unregistration on sign-out — TM-social, PLAT-F20.
 *
 * POST /me/devices answers `{ ok, deviceId }`. Registration used to discard
 * that id, and nothing ever called DELETE /me/devices/:id, so a device kept
 * receiving the previous account's pushes after sign-out. These tests pin:
 *   - the id a successful registration returns is remembered;
 *   - a failed / refused registration remembers nothing;
 *   - sign-out deletes exactly that id, and reports the outcome truthfully
 *     ('removed' / 'failed' / 'timeout' / 'none'), never throwing;
 *   - a delete that did not succeed keeps the id (a later sign-out can retry).
 *
 * Run: node --import tsx/esm --test src/services/__tests__/pushTokenService.signOutUnregister.test.ts
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  savePushToken,
  unregisterPushDeviceOnSignOut,
  getRegisteredDeviceId,
  _resetRegisteredDevice,
  _setTestTokenProvider,
  _setTestRegistrationStore,
  finishPendingPushRemoval,
} from '../pushTokenService.ts';

function fakeFetch(status: number, body: unknown): typeof fetch {
  return (async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  })) as unknown as typeof fetch;
}

describe('push device registration remembers the device row id', () => {
  beforeEach(() => { _resetRegisteredDevice(); _setTestTokenProvider(async () => 'tok'); });

  it('a successful POST /me/devices remembers deviceId', async () => {
    await savePushToken('ExponentPushToken[x]', { baseUrl: 'http://api', fetchImpl: fakeFetch(200, { ok: true, deviceId: 'dev-1' }) });
    assert.equal(getRegisteredDeviceId(), 'dev-1');
  });

  it('a refused registration remembers nothing', async () => {
    await savePushToken('ExponentPushToken[x]', { baseUrl: 'http://api', fetchImpl: fakeFetch(500, { error: 'db_error' }) });
    assert.equal(getRegisteredDeviceId(), null);
  });

  it('a network failure remembers nothing and does not throw', async () => {
    const boom = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    await savePushToken('ExponentPushToken[x]', { baseUrl: 'http://api', fetchImpl: boom });
    assert.equal(getRegisteredDeviceId(), null);
  });
});

describe('sign-out unregisters exactly the remembered device', () => {
  beforeEach(async () => {
    _resetRegisteredDevice();
    _setTestTokenProvider(async () => 'tok');
    await savePushToken('ExponentPushToken[x]', { baseUrl: 'http://api', fetchImpl: fakeFetch(200, { ok: true, deviceId: 'dev-9' }) });
  });

  it("deletes the remembered id and reports 'removed'", async () => {
    const calls: string[] = [];
    const out = await unregisterPushDeviceOnSignOut({ unregister: async (id) => { calls.push(id); return true; } });
    assert.equal(out, 'removed');
    assert.deepEqual(calls, ['dev-9']);
    assert.equal(getRegisteredDeviceId(), null);
  });

  it('retries a transient outage once on the same installation before logout', async () => {
    const calls: string[] = [];
    const result = await unregisterPushDeviceOnSignOut({ unregister: async id => {
      calls.push(id);
      if (calls.length === 1) throw new Error('offline');
      return true;
    } });
    assert.equal(result, 'removed');
    assert.deepEqual(calls, ['dev-9', 'dev-9']);
    assert.equal(getRegisteredDeviceId(), null);
  });

  it('neither retries nor forgets a replacement registration', async () => {
    for (const success of [false, true]) {
      let calls = 0;
      const old = getRegisteredDeviceId();
      const next = 'new-' + String(success);
      await unregisterPushDeviceOnSignOut({ unregister: async id => {
        calls++;
        assert.equal(id, old);
        await savePushToken('ExponentPushToken[y]', { baseUrl: 'http://api', fetchImpl: fakeFetch(201, { deviceId: next }) });
        return success;
      } });
      assert.equal(calls, 1);
      assert.equal(getRegisteredDeviceId(), next);
    }
  });

  it('never retries a delete that fails after the logout deadline', async () => {
    let calls = 0;
    const out = await unregisterPushDeviceOnSignOut({ timeoutMs: 10, unregister: async () => {
      calls++;
      await new Promise(resolve => setTimeout(resolve, 25));
      return false;
    } });
    assert.equal(out, 'timeout');
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal(calls, 1);
  });

  it("a refused delete is 'failed' and keeps the id", async () => {
    const out = await unregisterPushDeviceOnSignOut({ unregister: async () => false });
    assert.equal(out, 'failed');
    assert.equal(getRegisteredDeviceId(), 'dev-9');
  });

  it("a thrown delete is 'failed', never a throw", async () => {
    const out = await unregisterPushDeviceOnSignOut({ unregister: async () => { throw new Error('offline'); } });
    assert.equal(out, 'failed');
  });

  it("a hung delete is bounded: 'timeout', and sign-out is not held", async () => {
    const t0 = Date.now();
    const out = await unregisterPushDeviceOnSignOut({ unregister: () => new Promise<boolean>(() => {}), timeoutMs: 30 });
    assert.equal(out, 'timeout');
    assert.ok(Date.now() - t0 < 1000);
  });

  it("with no registration this session there is nothing to delete: 'none'", async () => {
    _resetRegisteredDevice();
    let called = false;
    const out = await unregisterPushDeviceOnSignOut({ unregister: async () => { called = true; return true; } });
    assert.equal(out, 'none');
    assert.equal(called, false);
  });
});

describe('§30A.7 T401 — the registration names the crypto device that registered it', () => {
  beforeEach(() => { _resetRegisteredDevice(); _setTestTokenProvider(async () => 'tok'); });

  function capture(): { fetchImpl: typeof fetch; headers: () => Record<string, string> } {
    let seen: Record<string, string> = {};
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      seen = Object.fromEntries(new Headers(init?.headers as HeadersInit).entries());
      return { ok: true, status: 201, json: async () => ({ ok: true, deviceId: 'nd-1' }) };
    }) as unknown as typeof fetch;
    return { fetchImpl, headers: () => seen };
  }

  it('sends x-portava-device-id when a crypto device is registered', async () => {
    const c = capture();
    await savePushToken('ExponentPushToken[x]', { baseUrl: 'http://api', fetchImpl: c.fetchImpl, deviceId: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa' });
    assert.equal(c.headers()['x-portava-device-id'], 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa');
  });

  it('sends no device header when there is no crypto device (never an invented id)', async () => {
    const c = capture();
    await savePushToken('ExponentPushToken[x]', { baseUrl: 'http://api', fetchImpl: c.fetchImpl, deviceId: null });
    assert.equal(c.headers()['x-portava-device-id'], undefined);
  });
});

// ── D38-1 (47-item check; owner decision of 2026-12-22) ──────────────────────
// The registration is kept on the phone, so a restart does not lose the id, and a removal that failed at sign-out is
// finished later with the removal key and no session. "Reload the module" is _resetRegisteredDevice(): it empties
// what the module holds in memory, which is all a restart loses.
describe('D38-1: a removal that fails at sign-out is finished later, and a restart does not lose the registration', () => {
  let kept: string | null;
  const store = { get: async () => kept, set: async (v: string) => { kept = v; }, clear: async () => { kept = null; } };
  const register = (deviceId: string, removalKey?: string) =>
    savePushToken('ExponentPushToken[x]', { baseUrl: 'http://api', fetchImpl: fakeFetch(201, { ok: true, deviceId, ...(removalKey ? { removalKey } : {}) }) });
  function removals(status: number | 'offline') {
    const calls: Array<{ url: string; auth: string | null; body: unknown }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, auth: new Headers(init?.headers as HeadersInit).get('authorization'), body: JSON.parse(String(init?.body)) });
      if (status === 'offline') throw new Error('offline');
      return { ok: status >= 200 && status < 300, status, json: async () => ({}) };
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  }

  beforeEach(() => { kept = null; _setTestRegistrationStore(store); _resetRegisteredDevice(); _setTestTokenProvider(async () => 'tok'); });

  it('the reproduction, case 1: the removal fails at sign-out, the app restarts, and one removal is made with the key and no session', async () => {
    await register('dev-1', 'key-1');
    assert.equal(await unregisterPushDeviceOnSignOut({ unregister: async () => false }), 'failed');
    _resetRegisteredDevice(); // the restart
    const r = removals(200);
    assert.equal(await finishPendingPushRemoval({ baseUrl: 'http://api', fetchImpl: r.fetchImpl }), 'removed');
    assert.deepEqual(r.calls, [{ url: 'http://api/api/devices/dev-1/unregister', auth: null, body: { removalKey: 'key-1' } }]);
    // It is finished: nothing is asked a second time.
    assert.equal(await finishPendingPushRemoval({ baseUrl: 'http://api', fetchImpl: r.fetchImpl }), 'none');
    assert.equal(r.calls.length, 1);
  });

  it('the reproduction, case 2: after a restart whose registration failed, sign-out still removes the kept registration', async () => {
    await register('dev-2', 'key-2');
    _resetRegisteredDevice(); // the restart
    await savePushToken('ExponentPushToken[x]', { baseUrl: 'http://api', fetchImpl: fakeFetch(500, { error: 'db_error' }) });
    assert.equal(getRegisteredDeviceId(), null, 'nothing in memory, as in the fault');
    const asked: string[] = [];
    assert.equal(await unregisterPushDeviceOnSignOut({ unregister: async (id) => { asked.push(id); return true; } }), 'removed');
    assert.deepEqual([asked, kept], [['dev-2'], null]);
  });

  it('a removal that timed out at sign-out is pending as well', async () => {
    await register('dev-3', 'key-3');
    assert.equal(await unregisterPushDeviceOnSignOut({ timeoutMs: 10, unregister: () => new Promise<boolean>(() => {}) }), 'timeout');
    const r = removals(200);
    assert.equal(await finishPendingPushRemoval({ baseUrl: 'http://api', fetchImpl: r.fetchImpl }), 'removed');
    assert.equal(r.calls.length, 1);
  });

  it('no answer or a server fault keeps it pending for the next try', async () => {
    await register('dev-4', 'key-4');
    await unregisterPushDeviceOnSignOut({ unregister: async () => false });
    _resetRegisteredDevice();
    for (const status of ['offline', 503] as const) {
      assert.equal(await finishPendingPushRemoval({ baseUrl: 'http://api', fetchImpl: removals(status).fetchImpl }), 'failed');
    }
    assert.equal(await finishPendingPushRemoval({ baseUrl: 'http://api', fetchImpl: removals(200).fetchImpl }), 'removed');
  });

  it('a key the server refuses is given up, not asked for ever', async () => {
    await register('dev-5', 'key-5');
    await unregisterPushDeviceOnSignOut({ unregister: async () => false });
    _resetRegisteredDevice();
    assert.equal(await finishPendingPushRemoval({ baseUrl: 'http://api', fetchImpl: removals(403).fetchImpl }), 'gave_up');
    assert.equal(await finishPendingPushRemoval({ baseUrl: 'http://api', fetchImpl: removals(200).fetchImpl }), 'none');
  });

  it('a registration from a server that gave no key cannot be finished later, and nothing is sent', async () => {
    await register('dev-6');
    await unregisterPushDeviceOnSignOut({ unregister: async () => false });
    _resetRegisteredDevice();
    const r = removals(200);
    assert.equal(await finishPendingPushRemoval({ baseUrl: 'http://api', fetchImpl: r.fetchImpl }), 'gave_up');
    assert.equal(r.calls.length, 0);
  });

  it('a sign-in that registers the phone again drops the pending removal: the new registration is never removed', async () => {
    await register('dev-7', 'key-7');
    await unregisterPushDeviceOnSignOut({ unregister: async () => false });
    await register('dev-7', 'key-7b'); // the same row, renewed by the next sign-in
    const r = removals(200);
    assert.equal(await finishPendingPushRemoval({ baseUrl: 'http://api', fetchImpl: r.fetchImpl }), 'none');
    assert.equal(r.calls.length, 0);
  });

  it('a successful removal at sign-out leaves nothing kept and nothing pending', async () => {
    await register('dev-8', 'key-8');
    assert.equal(await unregisterPushDeviceOnSignOut({ unregister: async () => true }), 'removed');
    assert.equal(kept, null);
    assert.equal(await finishPendingPushRemoval({ baseUrl: 'http://api', fetchImpl: removals(200).fetchImpl }), 'none');
  });

  it('a registration says whether the server confirmed it, so the caller can try again', async () => {
    assert.equal(await savePushToken('ExponentPushToken[x]', { baseUrl: 'http://api', fetchImpl: fakeFetch(201, { ok: true, deviceId: 'dev-a' }) }), true);
    assert.equal(await savePushToken('ExponentPushToken[x]', { baseUrl: 'http://api', fetchImpl: fakeFetch(500, { error: 'db_error' }) }), false);
    const offline = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    assert.equal(await savePushToken('ExponentPushToken[x]', { baseUrl: 'http://api', fetchImpl: offline }), false);
    _setTestTokenProvider(async () => null);
    assert.equal(await savePushToken('ExponentPushToken[x]', { baseUrl: 'http://api', fetchImpl: fakeFetch(201, { ok: true, deviceId: 'dev-b' }) }), false);
  });

  it('storage that fails changes no outcome', async () => {
    _setTestRegistrationStore({ get: async () => { throw new Error('keychain locked'); }, set: async () => { throw new Error('keychain locked'); }, clear: async () => { throw new Error('keychain locked'); } });
    await register('dev-9', 'key-9');
    assert.equal(getRegisteredDeviceId(), 'dev-9');
    assert.equal(await unregisterPushDeviceOnSignOut({ unregister: async () => true }), 'removed');
    assert.equal(await finishPendingPushRemoval({ baseUrl: 'http://api', fetchImpl: removals(200).fetchImpl }), 'none');
  });
});
