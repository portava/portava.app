/**
 * uploadTransportFlag ships off, and OS background transfer is part of what it
 * holds back: the single upload of the shipped default runs in the foreground
 * on both platforms. Only with the flag on may a file be handed to the OS.
 *
 * Run: node --import tsx/esm --test src/services/media/__tests__/postcardUploadDevice.test.ts
 */
import { createRequire, registerHooks } from 'node:module';
import { afterEach, before, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { _setTestResumableUploadFlag } from '../uploadTransportFlag.ts';

const phone = { os: 'ios', tasks: [] as Array<{ url: string; uri: string; sessionType: number }>, services: [] as string[] };
const world = globalThis as Record<string, unknown>;
world.__uploadPhone = phone;
/** By name, or as the file the TypeScript loader has already resolved it to. */
const NATIVE = /^(.*\/node_modules\/)?(react-native|expo-file-system|expo-modules-core|@react-native-async-storage\/async-storage)(\/.*)?$/;
registerHooks({
  resolve(specifier, context, next) {
    if (NATIVE.test(specifier) || specifier.endsWith('/lib/supabase.ts')) {
      return { url: new URL('./fixtures/uploadPhone.mjs', import.meta.url).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
world.require = createRequire(import.meta.url); // Metro's: loadExpoFs reads react-native through it

let device: typeof import('../postcardUploadDevice.ts');
let session: typeof import('../../__tests__/observedOwnerSessionFixture.ts');
let viewer: typeof import('../../discoveryViewerScope.ts');
before(async () => {
  device = await import('../postcardUploadDevice.ts');
  session = await import('../../__tests__/observedOwnerSessionFixture.ts');
  viewer = await import('../../discoveryViewerScope.ts');
});

const ownerId = '10000000-0000-4000-a000-000000000001';
const signedUrl = 'https://storage.test/upload/sign/photo?token=t';
const realFetch = globalThis.fetch;
let sent: Array<{ method: string; url: string; body: unknown; type?: string }> = [];

class FakeXhr {
  status = 200;
  upload = { addEventListener() {} };
  onload: (() => void) | null = null;
  request: (typeof sent)[number] = { method: '', url: '', body: null };
  addEventListener() {}
  abort() {}
  getResponseHeader() { return null; }
  open(method: string, url: string) { this.request.method = method; this.request.url = url; }
  setRequestHeader(name: string, value: string) { if (name === 'Content-Type') this.request.type = value; }
  send(body: unknown) { this.request.body = body; sent.push(this.request); this.onload?.(); }
}

beforeEach(() => {
  sent = []; phone.tasks = []; phone.services = []; phone.os = 'ios';
  viewer.setDiscoveryViewerFromSession(ownerId); session.seedObservedOwnerSession(ownerId, 'upload-session');
  world.XMLHttpRequest = FakeXhr;
  globalThis.fetch = (async () => ({ blob: async () => ({ size: 5, slice: () => 'whole file' }) })) as never;
});
afterEach(() => {
  _setTestResumableUploadFlag(null);
  delete world.XMLHttpRequest;
  globalThis.fetch = realFetch;
  session.disposeObservedOwnerSession(); viewer.setDiscoveryViewerFromSession(null);
});

async function putOnce() {
  const deps = await device.deviceQueueRuntime().deps(ownerId, 'job');
  try {
    const file = await deps.readFile('file:///photo.jpg');
    const put = await deps.putWhole(signedUrl, file, 'image/jpeg', () => {});
    return { enabled: deps.resumable.enabled, ok: put.ok, status: put.status };
  } finally { deps.dispose?.(); }
}

for (const os of ['ios', 'android']) {
  it(`${os}: the shipped default sends the file in the foreground, never through the OS`, async () => {
    phone.os = os;
    assert.deepEqual(await putOnce(), { enabled: false, ok: true, status: 200 });
    assert.deepEqual(phone.tasks, [], 'no OS transfer');
    assert.deepEqual(phone.services, [], 'the Android upload service is not looked up');
    assert.deepEqual(sent, [{ method: 'PUT', url: signedUrl, body: 'whole file', type: 'image/jpeg' }]);
  });
}

it('with the flag on, the single upload is an OS background transfer', async () => {
  _setTestResumableUploadFlag(true);
  assert.deepEqual(await putOnce(), { enabled: true, ok: true, status: 200 });
  assert.deepEqual(phone.tasks, [{ url: signedUrl, uri: 'file:///photo.jpg', sessionType: 0 }]);
  assert.deepEqual(sent, []);
});
