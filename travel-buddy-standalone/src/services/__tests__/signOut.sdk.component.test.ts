// The installed sign-in library and the app's login service, in front of a small sign-in server. Signing out ends this
// login and no other, and nothing that was asked for it may hold up, replace or end the next login on the phone.
import { api, logouts, resetServer, server } from './signInServerFixture.ts';
import { createClient } from '@supabase/supabase-js';

const mockDisk = new Map<string, string>();
// NOTE: intentionally exhaustive — replace only the platform persistence boundary.
jest.mock('../../lib/secureStore.ts', () => ({
  SecureStoreAdapter: {
    getItem: async (key: string) => mockDisk.get(key) ?? null,
    setItem: async (key: string, value: string) => { mockDisk.set(key, value); },
    removeItem: async (key: string) => { mockDisk.delete(key); },
  },
}));

const tick = (ms = 0) => jest.advanceTimersByTimeAsync(ms);
const anHourLater = () => { jest.setSystemTime(Date.now() + 3_600_000); };
/** What the promise gave, or 'waits' when nothing had come by then. */
async function within<T>(ms: number, promise: Promise<T>): Promise<T | 'waits'> {
  let given: T | 'waits' = 'waits';
  void promise.then(value => { given = value; });
  await tick(ms);
  return given;
}

let current: typeof import('../../lib/supabase.ts').supabase.auth | undefined;
/** The app after a start; only the disk survives it. */
async function boot() {
  await current?.stopAutoRefresh();
  jest.resetModules();
  const { auth } = (require('../../lib/supabase.ts') as typeof import('../../lib/supabase.ts')).supabase;
  const account = require('../auth.ts') as typeof import('../auth.ts');
  current = auth;
  const heard: string[] = [];
  auth.onAuthStateChange((event, session) => { heard.push(`${event} ${session?.user.id ?? 'nobody'}`); });
  await tick();
  return {
    ...account, auth, heard,
    enter: (who: string) => account.signIn(`${who}@example.invalid`, 'fixture'),
    who: () => within(100, account.getSessionUserId()),
  };
}
type App = Awaited<ReturnType<typeof boot>>;

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  mockDisk.clear();
  resetServer();
});
afterEach(async () => {
  await current?.stopAutoRefresh();
  current = undefined;
  jest.useRealTimers();
});

it('ends this login, and the other device of the same person goes on', async () => {
  const app = await boot();
  await within(100, app.enter('first'));
  const { auth: other } = createClient(api, 'fixture-only', { auth: { persistSession: false, autoRefreshToken: false } });
  await within(100, other.signInWithPassword({ email: 'first@example.invalid', password: 'fixture' }));
  expect(await within(100, app.signOut())).toBeUndefined();
  expect(logouts()).toEqual(['POST /auth/v1/logout?scope=local']);
  expect(server.logins.map(login => login.alive)).toEqual([false, true]);
  expect(await app.who()).toBeNull();
  expect(await within(100, other.refreshSession())).toMatchObject({ error: null });
  expect(await within(100, other.getUser())).toMatchObject({ data: { user: { id: 'first' } } });
});

it('ends the logins on the other devices too when that is asked for', async () => {
  const app = await boot();
  await within(100, app.enter('first'));
  const { auth: other } = createClient(api, 'fixture-only', { auth: { persistSession: false, autoRefreshToken: false } });
  await within(100, other.signInWithPassword({ email: 'first@example.invalid', password: 'fixture' }));
  await within(100, app.signOut('everywhere'));
  expect(server.logins.map(login => login.alive)).toEqual([false, false]);
  expect(await app.who()).toBeNull();
});

describe.each<[string, string, (app: App) => void]>([
  ['the sign-out request', '/logout', () => {}],
  ['a token refresh', 'grant_type=refresh_token', app => { anHourLater(); void app.getSessionUserId(); }],
  ['a password change', '/auth/v1/user', app => { void app.changePassword('another fixture'); }],
])('while %s gets no answer', (_what, path, ask) => {
  it.each([['someone else', 'second'], ['the same person', 'first']])('signs out at the limit, and %s can sign in and stays', async (_who, next) => {
    const app = await boot();
    await within(100, app.enter('first'));
    mockDisk.set('sb-leaving-auth-token-code-verifier', 'fixture');
    server.held = { path };
    ask(app);
    await tick();
    const signedOut = await within(8_100, app.signOut());
    const kept = [...mockDisk.keys()];
    const told = app.heard.pop();
    app.heard.length = 0;
    const entered = await within(100, app.enter(next));
    const meanwhile = await app.who();
    server.held.release?.();
    await tick(60_000);
    expect({ signedOut, kept, told, entered, meanwhile, afterwards: await app.who(), heard: app.heard, onServer: server.logins[1] }).toEqual({
      signedOut: undefined, kept: [], told: 'SIGNED_OUT nobody',
      entered: { userId: next, error: null }, meanwhile: next, afterwards: next, heard: [`SIGNED_IN ${next}`],
      onServer: expect.objectContaining({ user: next, alive: true }),
    });
    expect(await (await boot()).who()).toBe(next);
  });
});

it('leaves a login alone that came in while the server was being asked', async () => {
  const app = await boot();
  await within(100, app.enter('first'));
  server.held = { path: '/logout' };
  const leaving = app.signOut();
  await tick();
  await within(100, app.auth.signInWithPassword({ email: 'second@example.invalid', password: 'fixture' }));
  server.held.release?.();
  expect(await within(100, leaving)).toBeUndefined();
  expect(await app.who()).toBe('second');
  expect(server.logins.map(login => [login.user, login.alive])).toEqual([['first', false], ['second', true]]);
});

it('keeps the next login when a question about the old account is answered only then', async () => {
  const app = await boot();
  await within(100, app.enter('first'));
  const request = server.held = { path: '/logout' } as NonNullable<typeof server.held>;
  const leaving = app.signOut();
  await tick();
  const question = server.held = { path: '/auth/v1/user' } as NonNullable<typeof server.held>;
  void app.auth.getUser();
  await tick();
  request.release?.();
  expect(await within(100, leaving)).toBeUndefined();
  await within(100, app.enter('second'));
  question.release?.();
  await tick(1_000);
  expect(await app.who()).toBe('second');
});

it('renews a login that has run out, so that it ends on the server too', async () => {
  const app = await boot();
  await within(100, app.enter('first'));
  anHourLater();
  expect(await within(100, app.signOut())).toBeUndefined();
  expect(server.logins[0].alive).toBe(false);
  expect(mockDisk.size).toBe(0);
  expect(app.heard.pop()).toBe('SIGNED_OUT nobody');
});

it('asks nothing more for a login that had run out and was signed out offline', async () => {
  const app = await boot();
  await within(100, app.enter('first'));
  anHourLater();
  server.offline = true;
  expect(await within(8_100, app.signOut())).toBeUndefined();
  expect(mockDisk.size).toBe(0);
  server.offline = false;
  server.asked.length = 0;
  // The library waits up to 12.8 seconds before it repeats the refresh of the old login.
  expect(await within(13_000, app.enter('second'))).toEqual({ userId: 'second', error: null });
  expect(await app.who()).toBe('second');
  expect(server.asked.filter(request => request.includes('refresh_token'))).toEqual([]);
});

// It had no limit once: the start of the app and every request waited for it as long as the phone kept the connection.
it('asks again when the token refresh of a login that stays gets no answer, and the login goes on', async () => {
  const app = await boot();
  await within(100, app.enter('first'));
  anHourLater();
  app.heard.length = 0;
  const unanswered = server.held = { path: 'grant_type=refresh_token' } as NonNullable<typeof server.held>;
  const reading = app.getSessionUserId();
  expect(await within(14_900, reading)).toBe('waits');
  expect(await within(1_000, reading)).toBe('first');
  unanswered.release?.();
  await tick(120_000);
  expect(await app.who()).toBe('first');
  expect(app.heard).toEqual(['TOKEN_REFRESHED first']);
  expect(server.asked.filter(request => request.includes('refresh_token'))).toHaveLength(2);
  expect(await (await boot()).who()).toBe('first');
});
