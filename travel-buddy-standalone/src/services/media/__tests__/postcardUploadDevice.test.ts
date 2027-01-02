/** uploadTransportFlag ships OFF: one foreground upload on both platforms. Only when it is switched on does the OS carry the file. */
import { createRequire, registerHooks } from 'node:module';
import { afterEach, before, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { _setTestResumableUploadFlag } from '../uploadTransportFlag.ts';

const phone = { os: 'ios', native: null as Record<string, unknown> | null, tasks: [] as Array<{ url: string; uri: string; sessionType: number }>, services: [] as string[] };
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
  phone.native = null; sent = []; phone.tasks = []; phone.services = []; phone.os = 'ios';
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

for (const os of ['ios', 'android']) for (const flag of [null, false]) {
  it(`${os}: ${flag === null ? 'ships OFF: the default sends the file in the foreground, never through the OS' : 'disabling background uploads uses one foreground PUT'}`, async () => {
    phone.os = os;
    _setTestResumableUploadFlag(flag);
    assert.deepEqual(await putOnce(), { enabled: false, ok: true, status: 200 });
    assert.deepEqual(phone.tasks, [], 'no OS transfer');
    assert.deepEqual(phone.services, [], 'the Android upload service is not looked up');
    assert.deepEqual(sent, [{ method: 'PUT', url: signedUrl, body: 'whole file', type: 'image/jpeg' }]);
  });
}

it('iOS uses the OS background session when it is switched on', async () => {
  _setTestResumableUploadFlag(true); assert.deepEqual(await putOnce(), { enabled: true, ok: true, status: 200 });
  assert.deepEqual(phone.tasks, [{ url: signedUrl, uri: 'file:///photo.jpg', sessionType: 0 }]);
  assert.deepEqual(sent, []);
});

it('Android uses the native background service when it is switched on', async () => {
  phone.os = 'android'; _setTestResumableUploadFlag(true);
  const calls: string[][] = [];
  const origin = 'https://storage.test';
  const previous = process.env.EXPO_PUBLIC_SUPABASE_URL;
  process.env.EXPO_PUBLIC_SUPABASE_URL = origin;
  phone.native = {
    addListener: () => ({ remove() {} }),
    wasCancelledAsync: async () => false,
    bindAsync: async (key: string, url: string) => { calls.push([key, url]); },
    uploadAsync: async (_id: string, key: string, url: string, uri: string, mime: string) => {
      calls.push([key, url, uri, mime]);
      return { status: 200 };
    },
    clearAsync: async () => {},
  };
  try {
    assert.deepEqual(await putOnce(), { enabled: true, ok: true, status: 200 });
    assert.deepEqual(phone.services, ['PortavaBackgroundUpload']);
    const key = calls[0]![0]!;
    assert.ok(key);
    assert.deepEqual(calls, [[key, origin], [key, signedUrl, 'file:///photo.jpg', 'image/jpeg']]);
    assert.deepEqual(sent, []);
    assert.deepEqual(phone.tasks, []);
  } finally {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_URL;
    else process.env.EXPO_PUBLIC_SUPABASE_URL = previous;
  }
});

it('Android without the native service falls back to the foreground, also when it is switched on', async () => {
  phone.os = 'android'; _setTestResumableUploadFlag(true);
  assert.deepEqual(await putOnce(), { enabled: true, ok: true, status: 200 });
  assert.deepEqual(phone.services, ['PortavaBackgroundUpload']);
  assert.deepEqual(sent, [{ method: 'PUT', url: signedUrl, body: 'whole file', type: 'image/jpeg' }]);
});

/** Background uploads are off by now. What the upload service kept about a job from before is asked once; it gets nothing to do. */
async function storedCancel(begunInBackground: boolean | undefined, native: Record<string, unknown> | null) {
  const asked: string[] = [];
  const never = (name: string) => async () => { throw new Error(`${name} is not for an upload in the foreground`); };
  phone.native = native && { bindAsync: never('bind'), uploadAsync: never('upload'), addListener: () => { throw new Error('no listener'); },
    wasCancelledAsync: async (key: string) => { asked.push(key); return true; }, ...native };
  const deps = await device.deviceQueueRuntime().deps(ownerId, 'job', begunInBackground);
  try { return { cancelled: deps.isCancelled?.(), asked }; } finally { deps.dispose?.(); }
}

it('a Cancel in the Android notification counts, also when background uploads are off by now', async () => {
  phone.os = 'android';
  assert.deepEqual(await storedCancel(true, {}), { cancelled: true, asked: ['upload_job'] });
  assert.deepEqual(await storedCancel(true, { wasCancelledAsync: async () => false }), { cancelled: false, asked: [] });
});

it('the service is not asked about an upload that began in the foreground, nor on iOS', async () => {
  phone.os = 'android';
  assert.deepEqual(await storedCancel(undefined, {}), { cancelled: false, asked: [] });
  phone.os = 'ios';
  assert.deepEqual(await storedCancel(true, {}), { cancelled: false, asked: [] });
  assert.deepEqual(phone.services, []);
});

it('without an answer from the service the upload goes on', async () => {
  phone.os = 'android';
  assert.equal((await storedCancel(true, null)).cancelled, false);
  assert.equal((await storedCancel(true, { wasCancelledAsync: async () => { throw new Error('no context'); } })).cancelled, false);
});

it('iOS selects the default session only for renewed parts while in the background', async () => {
  const { loadExpoFs } = await import('../backgroundTransfer.ts');
  const { AppState } = await import('react-native');
  const state = AppState as { currentState: string };
  const previous = state.currentState;
  try {
    const fs = await loadExpoFs();
    assert.ok(fs);
    for (const [activity, renewed] of [['active', true], ['background', false], ['background', true]] as const) {
      state.currentState = activity;
      await fs.createUploadTask(signedUrl, 'file:///part', {
        sessionType: fs.sessionBackground, httpMethod: 'PUT', headers: {}, uploadType: fs.uploadBinary, renewed,
      }).uploadAsync();
    }
    assert.deepEqual(phone.tasks.map(t => t.sessionType), [0, 0, 1]);
  } finally {
    state.currentState = previous;
  }
});
