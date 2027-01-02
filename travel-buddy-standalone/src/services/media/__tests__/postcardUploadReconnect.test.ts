/**
 * An upload that paused without a connection went on only at the next launch, account change or return to the app.
 * It is tried again once when the live connection opens again. There is no timer: every run counts towards the number
 * after which an upload is given up.
 *
 * Run: node --import tsx/esm --test src/services/media/__tests__/postcardUploadReconnect.test.ts
 */
import { createRequire, registerHooks } from 'node:module';
import { afterEach, before, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { PostcardUploadJob } from '../postcardUploadPipeline.ts';

const world = globalThis as Record<string, unknown>;
world.__uploadPhone = { os: 'ios', tasks: [], services: [] };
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
world.require = createRequire(import.meta.url); // Metro's: the live connection reads react-native through it

let device: typeof import('../postcardUploadDevice.ts');
let queues: typeof import('../postcardUploadQueue.ts');
let pipeline: typeof import('../postcardUploadPipeline.ts');
let live: typeof import('../../telegraphRealtimeService.ts');
let tokens: typeof import('../../apiToken.ts');
before(async () => {
  device = await import('../postcardUploadDevice.ts');
  queues = await import('../postcardUploadQueue.ts');
  pipeline = await import('../postcardUploadPipeline.ts');
  live = await import('../../telegraphRealtimeService.ts');
  tokens = await import('../../apiToken.ts');
});

class Stream {
  static opened: Stream[] = [];
  readyState = 0;
  status = 0;
  responseText = '';
  onreadystatechange: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { Stream.opened.push(this); }
  open() {}
  setRequestHeader() {}
  send() {}
  abort() {}
}
const settle = async () => { for (let turn = 0; turn < 50; turn += 1) await new Promise(resolve => setImmediate(resolve)); };
const wait = async (ms: number) => { mock.timers.tick(ms); await settle(); };
const latest = () => Stream.opened[Stream.opened.length - 1]!;
const drop = async () => { latest().onerror?.(); await settle(); };
const answer = async () => { Object.assign(latest(), { readyState: 2, status: 200 }); latest().onreadystatechange?.(); await settle(); };

const ME = '10000000-0000-4000-a000-000000000001';
const paused = { ok: false as const, retryable: true, message: 'Network request failed' };
const stored = new Map<string, string>();
const runs = () => (JSON.parse(stored.get(queues.queueKey(ME))!) as PostcardUploadJob[])[0]!.runs;
let createShell: () => Promise<typeof paused>;
let asked = 0;
let removeListener = () => {};
let removeResume = () => {};

beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  world.XMLHttpRequest = Stream;
  Stream.opened = [];
  asked = 0;
  createShell = async () => paused;
  const session = { access_token: 'token', expires_at: 4_102_444_800, user: { id: ME } };
  tokens._setTestSupabase({ auth: { getSession: async () => ({ data: { session } }), refreshSession: async () => ({ data: { session } }) } });
  const input = { asset: { uri: 'file:///photo.jpg', mimeType: 'image/jpeg', isVideo: false }, caption: '', visibility: 'public', addToPassport: false, location: {} };
  stored.clear();
  stored.set(queues.queueKey(ME), JSON.stringify([pipeline.newPostcardUploadJob('job', ME, input as never, 1000)]));
  queues._setPostcardUploadQueue(new queues.PostcardUploadQueue({
    storage: { getItem: async key => stored.get(key) ?? null, setItem: async (key, value) => { stored.set(key, value); } },
    accountId: async () => ME,
    newId: () => 'id',
    now: () => 1000,
    deps: async () => ({ createShell: () => { asked += 1; return createShell(); }, now: () => 1000, env: { sleep: async () => {}, random: () => 0 } }) as never,
  }));
  live.telegraphRealtime.setViewer(ME);
  removeListener = live.telegraphRealtime.subscribe(() => {});
  removeResume = device.installPostcardUploadResume({ addEventListener: () => ({ remove() {} }) });
  await settle();
  assert.equal(runs(), 1, 'one run at the launch');
});
afterEach(async () => {
  removeResume();
  removeListener();
  live.telegraphRealtime.setViewer(null);
  await settle();
  queues._setPostcardUploadQueue(null);
  tokens._resetTestSupabase();
  mock.timers.reset();
  delete world.XMLHttpRequest;
});

it('tries a paused upload again once for each time the connection opens again, and never by the clock', async () => {
  await answer();
  assert.equal(runs(), 1, 'the first connection after the launch is no reconnect');
  await drop();
  await wait(2_000);
  assert.equal(runs(), 1, 'not before the server answers');
  await answer();
  assert.equal(runs(), 2);
  for (let beat = 1; beat <= 20; beat += 1) {
    await wait(25_000);
    Object.assign(latest(), { readyState: 3, responseText: ': ping\n\n'.repeat(beat) });
    latest().onreadystatechange?.();
  }
  await settle();
  assert.equal(Stream.opened.length, 2);
  assert.equal(runs(), 2);
});

it('tries it again when the server is first reached some time after the launch', async () => {
  await drop();
  await wait(2_000);
  await drop();
  await wait(4_000);
  assert.equal(runs(), 1);
  await answer();
  assert.equal(runs(), 2);
});

it('joins a run that is already under way', async () => {
  await answer();
  let finish = () => {};
  createShell = () => new Promise(resolve => { finish = () => resolve(paused); });
  for (let reconnect = 0; reconnect < 3; reconnect += 1) {
    await drop();
    await wait(2_000);
    await answer();
  }
  assert.equal(asked, 2, 'at the launch, and at the first reconnect');
  finish();
  await settle();
  assert.equal(runs(), 2);
});

it('leaves a new login to its own start, and does nothing once it is removed', async () => {
  await answer();
  live.telegraphRealtime.setViewer(null);
  live.telegraphRealtime.setViewer(ME);
  await settle();
  await answer();
  assert.equal(runs(), 1);
  removeResume();
  await drop();
  await wait(2_000);
  await answer();
  assert.equal(runs(), 1);
});

it('does not give an upload up because the connection drops and opens again and again', async () => {
  const clock = Date.now;
  try {
    await answer();
    for (let time = 0; time < 30; time += 1) { await drop(); await wait(2_000); await answer(); }
    assert.equal(runs(), 2, 'one more run, not thirty');
    Date.now = () => clock() + 5 * 60_000;
    await drop();
    await wait(2_000);
    await answer();
    assert.equal(runs(), 3, 'some minutes later it is tried again');
  } finally { Date.now = clock; }
});
