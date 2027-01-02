/**
 * Story interruption and restart recovery.
 *
 * The composer, surface key, session observer, upload, publication, stamp and
 * recovery store code all run for real. Only the device and the network are
 * simulated: keychain, encrypted database, local files, auth SDK and HTTP.
 *
 * kill() freezes everything the old process had in flight, then boot() loads
 * the whole module graph again. Only the keychain, database, local files, stored
 * session and server survive. This is not a physical process kill or a real keychain.
 *
 * STORY_RECOVERY_SERVER runs the same scenarios with the real Story API and PostgreSQL
 * (artifacts/api-server/src/test/helpers/storyPublicationServer.ts). Uploads and stamps stay simulated.
 */
import type * as RNTL from '@testing-library/react-native';
import { newKeyPair as mockNewKeyPair, savedChecks, sqliteOn as mockSqliteOn, storyDisk } from '../../services/media/__tests__/storyDatabaseFixture.ts';

const LIVE = process.env.STORY_RECOVERY_SERVER;
// The first test also compiles the app, next to a real database and server.
if (LIVE) jest.setTimeout(90_000);
// The two synthetic accounts of the server fixture.
const ANA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BEN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
type Row = Record<string, any>;
type Fault = 'drop-before' | 'drop-after' | 'hang-before' | 'hang-after' | Promise<void>;

const mockDevice = {
  process: 0,
  files: new Set<string>(),
  keychain: new Map<string, string>(),
  disk: storyDisk(),
  keychainFault: {} as Partial<Record<'get' | 'set' | 'delete', 'fail' | 'hang'>>,
  session: null as null | { user: { id: string }; access_token: string; expires_at: number },
  online: true,
  camera: false,
  asset: null as any,
};
/** Checks waiting on this device, in the database or where older versions kept them. */
const saved = () => savedChecks(mockDevice.disk).length + [...mockDevice.keychain.keys()].filter(k => k.startsWith('story.v1.')).length;
const never = () => new Promise<never>(() => {});
/** Work started by a killed process never completes and has no further effect. */
const mockIn = (process: number) => async <T,>(work: () => T | Promise<T>): Promise<T> =>
  process === mockDevice.process ? work() : never();

const server = {
  uploads: [] as string[], stories: [] as Row[], cancelled: new Set<string>(), stamps: new Map<string, string>(),
  calls: [] as string[], faults: {} as Record<string, Fault>, answers: {} as Record<string, [number, any]>,
};
const count = (call: string) => server.calls.filter(c => c === call).length;
const CAPTURE = 'c52da031-10c9-445d-866c-e5daa4d38ae0';
const SEAL = CAPTURE + '.' + 'x'.repeat(43);

/** Requests to the real server that have not been answered yet. */
let waiting = 0;
function live(method: string, path: string, headers: Row = {}, body?: any): Promise<[number, any]> {
  waiting += 1;
  return new Promise<[number, any]>((done, failed) => {
    const request = jest.requireActual('node:http').request(LIVE + path, { method, headers }, (res: any) => {
      let text = '';
      res.on('data', (part: any) => { text += part; }).on('end', () => done([res.statusCode, text ? JSON.parse(text) : null]));
    });
    request.on('error', failed);
    request.end(body ? JSON.stringify(body) : undefined);
  }).finally(() => { waiting -= 1; });
}
async function sync() {
  const [, state] = await live('GET', '/fixture/state');
  server.stories = state.stories;
  server.cancelled = new Set(state.receipts.filter((r: Row) => r.state === 'cancelled').flatMap((r: Row) => [r.operation_id, r.upload_key]));
}
/** The owner deletes the story from another device. */
async function deleteStory(story: Row) {
  if (!LIVE) { story.state = 'deleted'; return; }
  const [status] = await live('DELETE', '/api/stories/' + story.id, { Authorization: 'Bearer ' + mockDevice.session!.access_token });
  expect(status).toBe(204);
  await sync();
}
async function answer(route: string, headers: Row, body: any): Promise<[number, any]> {
  if (!LIVE || !route.includes('stories')) return handle(route, headers, body);
  const [method, path] = route.split(' ') as [string, string];
  const reply = await live(method, path, { ...headers, 'Content-Type': 'application/json' }, body);
  await sync();
  return reply;
}

function handle(route: string, headers: Row, body: any): [number, any] {
  const claims = JSON.parse(atob(String(headers.Authorization).split('.')[1]!));
  const user: string = claims.sub;
  if (route === 'POST /api/capture-stamps/sessions') {
    return [201, { captureToken: SEAL, expiresAt: new Date(Date.now() + 600_000).toISOString() }];
  }
  if (route === 'POST /api/media/upload') {
    const sealed = headers['X-Portava-Capture-Token'];
    const path = user + '/' + (sealed ? 'capture-stamps/' + CAPTURE + '.mov' : 'upload' + (server.uploads.length + 1) + '.jpg');
    server.uploads.push('post-media/' + path);
    return [201, { path, url: 'post-media/' + path, captureAccepted: !!sealed }];
  }
  if (route === 'POST /api/stories') {
    // As migration 4410 answers. storyRecovery.integration runs the real one.
    const shared = server.stories.find(s => s.operation === body.operationId || s.media_url === body.mediaUrl);
    if (shared) return [201, shared];
    if (server.cancelled.has(body.operationId) || server.cancelled.has(body.mediaUrl)) return [409, { error: 'story_share_cancelled', message: 'This share was cancelled.' }];
    const row = { operation: body.operationId, id: 'story-' + (server.stories.length + 1), owner_id: user, media_url: body.mediaUrl,
      media_type: body.mediaType, caption: body.caption, visibility: body.visibility,
      close_friends_only: body.closeFriendsOnly, trip_id: body.tripId, hide_viewer_list: body.hideViewerList,
      event_id: null, place_id: null, state: 'active', hidden_user_ids: [], allowed_user_ids: [],
      expires_at: new Date(Date.now() + 86_400_000).toISOString() };
    server.stories.push(row);
    return [201, row];
  }
  if (route === 'POST /api/stories/publication/cancel') {
    const story = server.stories.find(s => s.operation === body.operationId || s.media_url === body.mediaUrl);
    if (story) return [200, { outcome: 'shared', story: story.state === 'active' ? story : null }];
    server.cancelled.add(body.operationId).add(body.mediaUrl);
    return [200, { outcome: 'cancelled' }];
  }
  if (route === 'GET /api/me/stories') {
    const media = 'post-media/' + user + '/' + headers['X-Story-Upload'];
    return [200, { author: { userId: user }, stories: server.stories.filter(s =>
      s.owner_id === user && s.state === 'active' && s.media_url === media) }];
  }
  const receipt = (id: string) => ({ kind: 'portava_recording', id: server.stamps.get(id), code: 'PV-1',
    targetType: 'story', targetId: id, issuedAt: new Date().toISOString() });
  if (route === 'POST /api/capture-stamps/issue') {
    // issue_recording_capture returns the first stamp again for the same target.
    if (!server.stamps.has(body.targetId)) server.stamps.set(body.targetId, 'stamp-' + (server.stamps.size + 1));
    return [200, { stamp: receipt(body.targetId) }];
  }
  if (route.startsWith('GET /api/capture-stamps/story/')) {
    const id = route.split('/').pop()!;
    return [200, { stamp: server.stamps.has(id) ? receipt(id) : null }];
  }
  throw new Error('Unexpected request ' + route);
}

async function mockSend(process: number, method: string, url: string, headers: Row, body: any): Promise<[number, any]> {
  const run = mockIn(process);
  const route = method + ' ' + new URL(url).pathname;
  const key = route.startsWith('GET /api/capture-stamps/') ? 'GET stamp' : route;
  return run(async () => {
    const fault = server.faults[key];
    delete server.faults[key];
    if (!mockDevice.online || fault === 'drop-before') throw new Error('Network request failed');
    if (fault === 'hang-before') return never();
    server.calls.push(key);
    const reply = server.answers[key] ?? await answer(route, headers, body);
    if (fault === 'drop-after') throw new Error('Network request failed');
    if (fault === 'hang-after') return never();
    if (fault) await fault;
    return run(() => reply);
  });
}

jest.mock('expo-secure-store', () => {
  const run = mockIn(mockDevice.process);
  const step = async (kind: 'get' | 'set' | 'delete') => {
    if (mockDevice.keychainFault[kind] === 'fail') throw new Error('Keychain locked');
    if (mockDevice.keychainFault[kind] === 'hang') await new Promise(() => {});
  };
  // NOTE: intentionally exhaustive. The keychain is outside the JS process.
  return {
    getItemAsync: (key: string) => run(async () => { await step('get'); return mockDevice.keychain.get(key) ?? null; }),
    setItemAsync: (key: string, value: string) => run(async () => { await step('set'); mockDevice.keychain.set(key, value); }),
    deleteItemAsync: (key: string) => run(async () => { await step('delete'); mockDevice.keychain.delete(key); }),
  };
});
// NOTE: intentionally exhaustive. The database file is outside the JS process.
jest.mock('@op-engineering/op-sqlite', () => mockSqliteOn(mockDevice.disk));
jest.mock('expo-openmls', () => ({ generateIdentityKeyPair: mockNewKeyPair }));
jest.mock('expo-file-system/legacy', () => {
  const process = mockDevice.process;
  // NOTE: intentionally exhaustive. The local file system is outside the JS process.
  return {
    FileSystemUploadType: { BINARY_CONTENT: 0 }, FileSystemSessionType: { FOREGROUND: 1 }, cacheDirectory: 'file:///cache/',
    getInfoAsync: async (uri: string) => ({ exists: mockDevice.files.has(uri), isDirectory: false, size: 400 }),
    createUploadTask: (url: string, _file: string, options: any) => ({
      cancelAsync: async () => {},
      uploadAsync: async () => {
        const [status, body] = await mockSend(process, 'POST', url, options.headers, null);
        return { status, body: JSON.stringify(body) };
      },
    }),
  };
});
// NOTE: intentionally exhaustive. Poster frames are native and best effort.
jest.mock('expo-video-thumbnails', () => ({ getThumbnailAsync: async () => { throw new Error('No frame'); } }));
jest.mock('../../lib/supabase.ts', () => {
  const run = mockIn(mockDevice.process);
  const listeners = new Set();
  // NOTE: intentionally exhaustive. SDK boundary only; the real session observer listens to it.
  return { isSupabaseConfigured: true, supabase: { auth: {
    listeners,
    onAuthStateChange: (listener: any) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
    getSession: () => run(() => ({ data: { session: mockDevice.session }, error: null })),
    refreshSession: () => run(() => {
      if (!mockDevice.online || !mockDevice.session) return { data: { session: null }, error: new Error('Offline') };
      mockDevice.session = { ...mockDevice.session, expires_at: Date.now() / 1000 + 3600 };
      return { data: { session: mockDevice.session }, error: null };
    }),
  } } };
});
// NOTE: the device picker. A camera result is bound to a real capture session, as the picker does.
jest.mock('../ui/MediaPickerButton.tsx', () => ({
  MediaPickerButton: ({ composer }: any) => require('react').createElement(require('react-native').Pressable, {
    testID: 'picker', onPress: async () => {
      const asset = { ...mockDevice.asset };
      if (mockDevice.camera) {
        const stamps = require('../../features/capture-stamps/recordingStamp.ts');
        stamps.bindCameraRecording(await stamps.beginCaptureSession(), asset, asset);
      }
      composer.onPickResult(asset);
    } }),
}));
jest.mock('../ui/SharedVideoPlayer.tsx', () => ({ ...jest.requireActual('../ui/SharedVideoPlayer.tsx'), SharedVideoPlayer: () => null }));
// The policy module loads its token helper with import(), which this Jest runtime cannot execute.
jest.mock('../../services/storyRetentionPolicy.ts', () => ({ ...jest.requireActual('../../services/storyRetentionPolicy.ts'),
  fetchStoryRetentionPolicy: async () => ({ status: 'ok', policy: {
    audienceWindowHours: 24, archiveRetentionDays: 365, deletedRecoveryDays: 30, engagementRetentionDays: 30 } }) }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

let ui: typeof RNTL;
let emit: (event: string) => void;
let alertSpy: jest.SpyInstance;
const startTimer = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
const timers: ReturnType<typeof setTimeout>[] = [];
const events = { posted: jest.fn(), closed: jest.fn(), checkLater: jest.fn() };

function stored(owner: string, sessionId: string) {
  return { user: { id: owner }, expires_at: Date.now() / 1000 + 3600,
    access_token: 'e30.' + btoa(JSON.stringify({ sub: owner, session_id: sessionId })) + '.synthetic' };
}

/** Cold start: a new module graph, the stored session, and an open composer. */
async function boot() {
  jest.resetModules();
  // Timers die with their process, including any set while the modules load.
  for (const kind of ['setTimeout', 'setInterval'] as const) {
    const start: any = startTimer[kind];
    jest.spyOn(globalThis, kind).mockImplementation(((...args: any[]) => {
      const timer = start(...args);
      timers.push(timer);
      return timer;
    }) as any);
  }
  ui = require('@testing-library/react-native/pure');
  alertSpy = jest.spyOn(require('react-native').Alert, 'alert').mockImplementation(() => {});
  const scope = require('../../services/discoveryViewerScope.ts');
  require('../../services/messagingOwnerRequest.ts');
  const { listeners } = require('../../lib/supabase.ts').supabase.auth;
  emit = event => {
    scope.setDiscoveryViewerFromSession(mockDevice.session?.user.id ?? null);
    for (const listener of [...listeners]) listener(event, mockDevice.session);
  };
  require('../StoryComposer.tsx');
  // Expo installs its own fetch while the modules load. Replace it afterwards.
  const process = mockDevice.process;
  Object.defineProperty(globalThis, 'fetch', { configurable: true, writable: true, value: async (url: string, init: any = {}) => {
    const [status, body] = await mockSend(process, init.method ?? 'GET', url, init.headers, init.body ? JSON.parse(init.body) : null);
    return { ok: status < 300, status, url, redirected: false, headers: { get: () => null }, json: async () => body };
  } });
  emit('INITIAL_SESSION');
  await open();
}
async function open() {
  const { StoryComposer } = require('../StoryComposer.tsx');
  await ui.render(require('react').createElement(StoryComposer, {
    visible: true, onPosted: events.posted, onClose: events.closed, onCheckLater: events.checkLater }));
  await settle();
}
async function settle() {
  await ui.act(async () => {
    do { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); } while (waiting);
  });
}
async function kill() {
  mockDevice.process += 1;
  await ui.cleanup();
  for (const timer of timers.splice(0)) clearTimeout(timer);
}
async function restart() { await kill(); mockDevice.keychainFault = {}; mockDevice.disk.failSql = ''; await boot(); }
async function auth(session: typeof mockDevice.session) {
  mockDevice.session = session;
  await ui.act(async () => { emit(session ? 'SIGNED_IN' : 'SIGNED_OUT'); });
  await settle();
}
/** Do not wait for the handler. A request that hangs until the kill would hold the press open. */
async function tap(element: any) {
  await ui.act(async () => { void ui.fireEvent.press(element); });
  await settle();
}
const press = (text: string) => tap(ui.screen.getByText(text));
const sees = (text: string | RegExp) => ui.screen.queryByText(text) !== null;
async function choose({ stamp = false } = {}) {
  mockDevice.camera = stamp;
  mockDevice.asset = stamp ? { uri: 'file:///clip.mov', type: 'video', mimeType: 'video/quicktime', duration: 4000, fileSize: 400 }
    : { uri: 'file:///photo.jpg', type: 'image', mimeType: 'image/jpeg', fileSize: 400 };
  mockDevice.files.add(mockDevice.asset.uri);
  await tap(ui.screen.getByTestId('picker'));
  if (stamp) await tap(ui.screen.getByRole('checkbox'));
}
async function share(options = {}) { await choose(options); await press('Share'); }
async function confirmAlert(label: string) {
  const button = alertSpy.mock.calls.at(-1)![2].find((b: any) => b.text === label);
  button.onPress();
  await settle();
}
const MAYBE = /may already be shared/;

beforeEach(async () => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.example.test';
  jest.clearAllMocks();
  mockDevice.process += 1;
  Object.assign(mockDevice, { keychainFault: {}, online: true, session: stored(ANA, 'ana-login') });
  mockDevice.keychain.clear(); mockDevice.files.clear();
  Object.assign(mockDevice, { disk: storyDisk() });
  if (LIVE) await live('POST', '/fixture/reset');
  Object.assign(server, { uploads: [], stories: [], cancelled: new Set(), stamps: new Map(), calls: [], faults: {}, answers: {} });
  await boot();
});
afterEach(async () => { await kill(); jest.restoreAllMocks(); });

describe('uninterrupted control', () => {
  it('uploads and publishes a photo once, then leaves nothing to recover', async () => {
    await share();
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect([server.uploads.length, server.stories.length, saved()]).toEqual([1, 1, 0]);
    await restart();
    expect(sees('Share')).toBe(true);
  });
  it('publishes and stamps a camera recording once', async () => {
    await share({ stamp: true });
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect([server.uploads.length, server.stories.length, server.stamps.size, saved()]).toEqual([1, 1, 1, 0]);
  });
});

describe('interrupted before publication', () => {
  it.each(['hang-before', 'hang-after'] as const)('has nothing to confirm after an upload %s, and a new share publishes once', async fault => {
    server.faults['POST /api/media/upload'] = fault;
    await share();
    expect(saved()).toBe(0);
    await restart();
    expect(sees(MAYBE)).toBe(false);
    expect(count('POST /api/stories')).toBe(0);
    await share();
    expect(server.stories).toHaveLength(1);
    expect(events.posted).toHaveBeenCalledTimes(1);
  });

  it('stays unconfirmed, without posting, when the request never reached the server', async () => {
    server.faults['POST /api/stories'] = 'hang-before';
    await share();
    await restart();
    expect(sees(MAYBE)).toBe(true);
    expect(sees('Share')).toBe(false);
    await press('Check status');
    expect(sees('No matching active story was confirmed. Check again later.')).toBe(true);
    expect([server.stories.length, count('POST /api/stories'), saved()]).toEqual([0, 0, 1]);
    // Forgetting is the only way out, and only after an explicit choice.
    await press('Forget saved check');
    expect(saved()).toBe(1);
    await confirmAlert('Forget');
    expect(saved()).toBe(0);
    expect(server.cancelled.size).toBe(2);
    expect(alertSpy).toHaveBeenLastCalledWith('Share cancelled', expect.any(String));
    expect(events.closed).toHaveBeenCalledTimes(1);
    expect(events.posted).not.toHaveBeenCalled();
  });
});

describe('Forget needs a final answer', () => {
  const lostShare = async (fault: Fault) => {
    server.faults['POST /api/stories'] = fault;
    await share();
    await restart();
  };
  const forget = async () => { await press('Forget saved check'); await confirmAlert('Forget'); };
  const kept = /this check is still saved/;

  it('keeps the warning while offline, and settles it once connected', async () => {
    await lostShare('hang-before');
    mockDevice.online = false;
    await forget();
    expect(sees(kept)).toBe(true);
    expect([saved(), server.cancelled.size]).toEqual([1, 0]);
    await restart();
    expect(sees(MAYBE)).toBe(true);
    mockDevice.online = true;
    await forget();
    expect(saved()).toBe(0);
  });
  it('keeps the warning when the answer is lost, and repeats the same question', async () => {
    await lostShare('hang-before');
    server.faults['POST /api/stories/publication/cancel'] = 'drop-after';
    await forget();
    expect(sees(kept)).toBe(true);
    expect([saved(), server.cancelled.size]).toEqual([1, 2]);
    await forget();
    expect([saved(), server.cancelled.size]).toEqual([0, 2]);
  });
  it.each([[429, 'rate_limited'], [503, 'degraded_unavailable'], [404, 'not_found'], [200, undefined]])(
    'keeps the warning after a %s answer that is not final', async (status, error) => {
      await lostShare('hang-before');
      server.answers['POST /api/stories/publication/cancel'] = [status, { error }];
      await forget();
      expect(sees(kept)).toBe(true);
      expect(saved()).toBe(1);
    });
  it('says that the story was shared instead of cancelling it', async () => {
    await lostShare('hang-after');
    await forget();
    expect(alertSpy).toHaveBeenLastCalledWith('This story was shared', expect.any(String));
    expect(events.checkLater).toHaveBeenCalledTimes(1);
    expect([server.stories.length, server.cancelled.size, saved()]).toEqual([1, 0, 0]);
  });
  it('keeps the check if it cannot be removed after the answer, and can finish later', async () => {
    await lostShare('hang-before');
    mockDevice.disk.failSql = 'DELETE';
    await forget();
    expect(saved()).toBe(1);
    expect(events.closed).not.toHaveBeenCalled();
    mockDevice.disk.failSql = '';
    await forget();
    expect(saved()).toBe(0);
  });
  it('does nothing for the next account when the answer arrives late', async () => {
    await lostShare('hang-before');
    let release!: () => void;
    const late = new Promise<void>(resolve => { release = resolve; });
    server.faults['POST /api/stories/publication/cancel'] = late;
    await forget();
    await auth(stored(BEN, 'ben-login'));
    alertSpy.mockClear();
    await ui.act(async () => { release(); await late; });
    await settle();
    expect(alertSpy).not.toHaveBeenCalled();
    expect(events.closed).not.toHaveBeenCalled();
    expect(sees('Share')).toBe(true);
    expect(savedChecks(mockDevice.disk).map(c => c.owner)).toEqual([ANA]);
  });
});

describe('the same account in a new login', () => {
  it.each([false, true])('restores the warning and confirms the original (stamp %s)', async stamp => {
    server.faults['POST /api/stories'] = 'hang-after';
    await share({ stamp });
    await kill();
    mockDevice.session = stored(ANA, 'ana-next-login');
    await boot();
    expect(sees(MAYBE)).toBe(true);
    expect(sees('Share')).toBe(false);
    await press('Check status');
    if (stamp) await press('Retry stamp');
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect([server.stories.length, server.stamps.size, saved()]).toEqual([1, stamp ? 1 : 0, 0]);
  });
});

describe('captions', () => {
  it('asks before a caption without a photo is thrown away, and does not ask with nothing typed', async () => {
    const field = () => ui.screen.getByPlaceholderText(/Add a caption/);
    await ui.fireEvent.changeText(field(), 'Half a thought');
    await tap(ui.screen.getByLabelText('Close story'));
    expect(alertSpy).toHaveBeenCalledWith('Discard story?', expect.any(String), expect.any(Array));
    expect(events.closed).not.toHaveBeenCalled();
    await ui.fireEvent.changeText(field(), '  ');
    await tap(ui.screen.getByLabelText('Close story'));
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(events.closed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['CJK', '旅'.repeat(1000)], ['emoji', '🧳'.repeat(500)], ['joined emoji', '👩‍👩‍👧‍👦'.repeat(90)],
    ['combining marks', 'e\u0301'.repeat(500)], ['Arabic', 'سفر '.repeat(249) + 'سفر'],
  ])('keeps a full %s caption through a kill and confirms it unchanged', async (_name, caption) => {
    server.faults['POST /api/stories'] = 'hang-after';
    await choose();
    await ui.fireEvent.changeText(ui.screen.getByPlaceholderText(/Add a caption/), caption);
    await press('Share');
    await restart();
    expect(savedChecks(mockDevice.disk)[0].item.input.caption).toBe(caption);
    await press('Check status');
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect(server.stories.map(s => s.caption)).toEqual([caption]);
    for (const value of mockDevice.keychain.values()) expect(value.length).toBeLessThan(100);
  });
});

describe('interrupted after publication', () => {
  it.each([false, true])('confirms the original after a lost reply without a second post (stamp %s)', async stamp => {
    server.faults['POST /api/stories'] = 'hang-after';
    await share({ stamp });
    await restart();
    expect(sees(MAYBE)).toBe(true);
    await press('Check status');
    if (stamp) {
      expect(server.stamps.size).toBe(0);
      await press('Retry stamp');
    }
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect([count('POST /api/media/upload'), count('POST /api/stories'), server.stamps.size, saved()])
      .toEqual([1, 1, stamp ? 1 : 0, 0]);
  });

  it('confirms again after a kill between the reply and local cleanup', async () => {
    let release!: () => void;
    server.faults['POST /api/stories'] = new Promise<void>(resolve => { release = resolve; });
    await share();
    mockDevice.keychainFault.get = 'hang';
    await ui.act(async () => { release(); });
    await settle();
    expect(events.posted).not.toHaveBeenCalled();
    await restart();
    await press('Check status');
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect([server.stories.length, saved()]).toEqual([1, 0]);
  });

  it('reads an issued stamp instead of requesting another when its reply was lost', async () => {
    server.faults['POST /api/capture-stamps/issue'] = 'hang-after';
    await share({ stamp: true });
    await restart();
    await press('Check status');
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect([server.stories.length, count('POST /api/capture-stamps/issue'), saved()]).toEqual([1, 1, 0]);
  });
});

describe('interrupted during recovery', () => {
  it('survives kills during the status read and the stamp retry', async () => {
    server.faults['POST /api/stories'] = 'hang-after';
    await share({ stamp: true });
    await restart();
    server.faults['GET /api/me/stories'] = 'hang-after';
    await press('Check status');
    await restart();
    await press('Check status');
    server.faults['POST /api/capture-stamps/issue'] = 'hang-after';
    await press('Retry stamp');
    expect(events.posted).not.toHaveBeenCalled();
    await restart();
    await press('Check status');
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect([server.uploads.length, server.stories.length, server.stamps.size, count('POST /api/capture-stamps/issue'), saved()])
      .toEqual([1, 1, 1, 1, 0]);
  });
});

describe('unavailable secure storage', () => {
  it.each(['keychain', 'database'])('does not publish when the %s cannot be written', async fault => {
    if (fault === 'keychain') mockDevice.keychainFault.set = 'fail';
    else mockDevice.disk.failSql = 'INSERT';
    await share();
    expect(count('POST /api/stories')).toBe(0);
    expect(sees('Share')).toBe(true);
    mockDevice.keychainFault = {};
    mockDevice.disk.failSql = '';
    await press('Share');
    expect(server.stories).toHaveLength(1);
  });
  it('holds sharing while progress cannot be read, then recovers', async () => {
    server.faults['POST /api/stories'] = 'hang-after';
    await share();
    await kill();
    mockDevice.keychainFault.get = 'fail';
    await boot();
    expect(sees('Share')).toBe(false);
    await press('Retry saved check');
    expect(sees('Retry saved check')).toBe(true);
    mockDevice.keychainFault = {};
    await press('Retry saved check');
    await press('Check status');
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect(server.stories).toHaveLength(1);
  });
  it('keeps a published story recoverable when cleanup fails', async () => {
    mockDevice.disk.failSql = 'DELETE';
    await share();
    expect(events.posted).not.toHaveBeenCalled();
    expect(sees('Share')).toBe(false);
    mockDevice.disk.failSql = '';
    await press('Check status');
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect([server.stories.length, saved()]).toEqual([1, 0]);
  });
});

describe('deleted media', () => {
  it('reports a missing local file and publishes nothing', async () => {
    await choose();
    mockDevice.files.clear();
    await press('Share');
    expect(alertSpy).toHaveBeenCalledWith('Upload failed', expect.any(String));
    expect([server.uploads.length, count('POST /api/stories'), saved()]).toEqual([0, 0, 0]);
  });
  it('recovers after the local file is gone, because recovery never uploads', async () => {
    server.faults['POST /api/stories'] = 'hang-after';
    await share();
    mockDevice.files.clear();
    await restart();
    await press('Check status');
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect(server.uploads).toHaveLength(1);
  });
  it('does not claim success for a story deleted before it was confirmed', async () => {
    server.faults['POST /api/stories'] = 'hang-after';
    await share({ stamp: true });
    await deleteStory(server.stories[0]!);
    await restart();
    await press('Check status');
    expect(sees('No matching active story was confirmed. Check again later.')).toBe(true);
    expect(events.posted).not.toHaveBeenCalled();
    expect([count('POST /api/stories'), server.stamps.size, saved()]).toEqual([1, 0, 1]);
  });
});

describe('logout and account switch during a delayed reply', () => {
  it.each([
    ['publication', 'POST /api/stories'],
    ['status', 'GET /api/me/stories'],
  ])('ignores a late %s reply under another account and recovers only for the original account', async (_name, route) => {
    let release!: () => void;
    const late = new Promise<void>(resolve => { release = resolve; });
    if (route === 'GET /api/me/stories') {
      server.faults['POST /api/stories'] = 'hang-after';
      await share();
      await restart();
      server.faults[route] = late;
      await press('Check status');
    } else {
      server.faults[route] = late;
      await share();
    }
    const anas = savedChecks(mockDevice.disk);
    expect(anas).toHaveLength(1);
    await auth(null);
    await auth(stored(BEN, 'ben-login'));
    await ui.act(async () => { release(); await late; });
    await settle();
    expect(events.posted).not.toHaveBeenCalled();
    expect(sees('Share')).toBe(true);
    expect(sees('Check status')).toBe(false);
    expect(savedChecks(mockDevice.disk)).toEqual(anas);
    await restart();
    expect(sees('Share')).toBe(true);
    expect(sees(MAYBE)).toBe(false);
    // Ben's own share neither reads nor clears Ana's saved check.
    await share();
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect(savedChecks(mockDevice.disk)).toEqual(anas);
    await auth(stored(ANA, 'ana-next-login'));
    expect(sees(MAYBE)).toBe(true);
    await press('Check status');
    expect(events.posted).toHaveBeenCalledTimes(2);
    expect(server.stories.map(s => s.owner_id)).toEqual([ANA, BEN]);
    expect(saved()).toBe(0);
  });
});

describe('sign-in that cannot be refreshed while offline', () => {
  const disconnect = () => { mockDevice.online = false; mockDevice.session!.expires_at = 0; };

  it('says the check failed and can check again in place once the connection returns', async () => {
    server.faults['POST /api/stories'] = 'hang-after';
    await share();
    await restart();
    disconnect();
    for (let attempt = 0; attempt < 2; attempt++) {
      await press('Check status');
      expect(sees('Couldn’t finish the check. Try again later.')).toBe(true);
    }
    expect(saved()).toBe(1);
    mockDevice.online = true;
    await press('Check status');
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect([server.stories.length, count('POST /api/stories'), saved()]).toEqual([1, 1, 0]);
  });

  it('says the share did not finish and keeps the draft for one later share', async () => {
    await choose();
    await ui.fireEvent.changeText(ui.screen.getByPlaceholderText(/Add a caption/), 'Lisbon');
    disconnect();
    await press('Share');
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy).toHaveBeenCalledWith('Couldn’t finish sharing', expect.any(String));
    expect(saved()).toBe(0);
    mockDevice.online = true;
    await press('Share');
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect(server.stories.map(s => s.caption)).toEqual(['Lisbon']);
  });

  it('checks in place, without sharing again, when sign-in is lost after the upload', async () => {
    let release!: () => void;
    server.faults['POST /api/media/upload'] = new Promise<void>(resolve => { release = resolve; });
    await share();
    disconnect();
    await ui.act(async () => { release(); });
    await settle();
    expect(alertSpy).toHaveBeenCalledWith('Couldn’t finish sharing', expect.any(String));
    expect(sees(MAYBE)).toBe(true);
    expect(sees('Share')).toBe(false);
    mockDevice.online = true;
    await press('Check status');
    expect(alertSpy).toHaveBeenLastCalledWith('No matching active story was confirmed. Check again later.');
    expect([count('POST /api/stories'), saved()]).toEqual([0, 1]);
  });

  it('says that the check in place failed, not that nothing was found, while nothing can be asked', async () => {
    let release!: () => void;
    server.faults['POST /api/media/upload'] = new Promise<void>(resolve => { release = resolve; });
    await share();
    disconnect();
    await ui.act(async () => { release(); });
    await settle();
    alertSpy.mockClear();
    await press('Check status');
    expect(alertSpy.mock.calls).toEqual([['Couldn’t finish the check. Try again later.']]);
    expect(sees(MAYBE)).toBe(true);
    expect([count('GET /api/me/stories'), saved()]).toEqual([0, 1]);
  });

  it.each(['drop-before', 'drop-after'] as const)('says that the check failed when its request got no reply (%s)', async fault => {
    server.faults['POST /api/stories'] = 'hang-after';
    await share();
    await restart();
    server.faults['GET /api/me/stories'] = fault;
    await press('Check status');
    expect(sees('Couldn’t finish the check. Try again later.')).toBe(true);
    await press('Check status');
    expect(events.posted).toHaveBeenCalledTimes(1);
  });

  const NO_LIST: Array<[string, () => [number, any]]> = [
    ['the server failed', () => [503, { error: 'service_unavailable' }]],
    ['the server refused the sign-in', () => [401, { error: 'unauthorized' }]],
    ['the reply holds no list', () => [200, { author: { userId: mockDevice.session!.user.id } }]],
    ['the list is of another account', () => [200, { author: { userId: 'somebody-else' }, stories: [] }]],
  ];
  it.each(NO_LIST)('says that the check failed, not that nothing was found, when %s', async (_why, reply) => {
    server.faults['POST /api/stories'] = 'hang-after';
    await share();
    await restart();
    server.answers['GET /api/me/stories'] = reply();
    await press('Check status');
    expect(sees('Couldn’t finish the check. Try again later.')).toBe(true);
    expect(sees('No matching active story was confirmed. Check again later.')).toBe(false);
    expect([saved(), events.posted.mock.calls.length]).toEqual([1, 0]);
    delete server.answers['GET /api/me/stories'];
    await press('Check status');
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect([count('POST /api/stories'), saved()]).toEqual([1, 0]);
  });

  it.each(NO_LIST)('says the same in place, in the composer that is still open, when %s', async (_why, reply) => {
    server.faults['POST /api/stories'] = 'drop-after';
    await share();
    expect(sees(MAYBE)).toBe(true);
    alertSpy.mockClear();
    server.answers['GET /api/me/stories'] = reply();
    await press('Check status');
    expect(alertSpy.mock.calls).toEqual([['Couldn’t finish the check. Try again later.']]);
    expect(saved()).toBe(1);
    delete server.answers['GET /api/me/stories'];
    await press('Check status');
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect([count('POST /api/stories'), saved()]).toEqual([1, 0]);
  });

  it('says that the check failed when the connection ended in the middle of the reply', async () => {
    server.faults['POST /api/stories'] = 'hang-after';
    await share();
    await restart();
    const lost = Promise.reject(new Error('Network request failed'));
    lost.catch(() => {});
    server.answers['GET /api/me/stories'] = [200, lost];
    await press('Check status');
    expect(sees('Couldn’t finish the check. Try again later.')).toBe(true);
    expect(saved()).toBe(1);
    delete server.answers['GET /api/me/stories'];
    await press('Check status');
    expect(events.posted).toHaveBeenCalledTimes(1);
  });

  it('finishes a camera story in place from its sealed upload, with one post and one stamp', async () => {
    let release!: () => void;
    server.faults['POST /api/stories'] = new Promise<void>(resolve => { release = resolve; });
    await share({ stamp: true });
    disconnect();
    await ui.act(async () => { release(); });
    await settle();
    // The story is published, but the stamp request cannot be authorized.
    expect([server.stories.length, server.stamps.size]).toEqual([1, 0]);
    expect(events.posted).not.toHaveBeenCalled();
    mockDevice.online = true;
    await press('Retry stamp');
    await press('Check status');
    await press('Retry stamp');
    expect(events.posted).toHaveBeenCalledTimes(1);
    expect([count('POST /api/media/upload'), count('POST /api/stories'), server.stamps.size, saved()]).toEqual([1, 1, 1, 0]);
  });

  it('says a camera upload did not finish when its own access is lost', async () => {
    await choose({ stamp: true });
    disconnect();
    await press('Share');
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy).toHaveBeenCalledWith('Couldn’t finish sharing', expect.any(String));
    expect(count('POST /api/stories')).toBe(0);
  });

  it('does not renew access or show a message for a different login', async () => {
    let release!: () => void;
    const late = new Promise<void>(resolve => { release = resolve; });
    server.faults['POST /api/media/upload'] = late;
    await share();
    await auth(stored(ANA, 'ana-next-login'));
    await ui.act(async () => { release(); await late; });
    await settle();
    expect(alertSpy).not.toHaveBeenCalled();
    expect([count('POST /api/stories'), saved()]).toEqual([0, 0]);
    expect(sees('Share')).toBe(true);
  });
});
