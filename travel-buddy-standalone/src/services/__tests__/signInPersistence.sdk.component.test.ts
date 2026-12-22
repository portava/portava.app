// The installed client and the app's login service run on either side of a
// simulated JS restart. Only fake durable storage survives the module reset.
const mockDisk = new Map<string, string>();
const mockWrites: string[] = [];
let mockKeepOld = false;
// NOTE: intentionally exhaustive — replace only the platform persistence boundary.
jest.mock('../../lib/secureStore.ts', () => ({
  SecureStoreAdapter: {
    getItem: async (key: string) => mockDisk.get(key) ?? null,
    setItem: async (key: string, value: string) => { mockWrites.push(key); mockDisk.set(key, value); },
    removeItem: async (key: string) => { if (!mockKeepOld) mockDisk.delete(key); },
  },
}));
// NOTE: intentionally exhaustive — no native provider, browser or redirect in the fixture.
jest.mock('expo-apple-authentication', () => ({
  AppleAuthenticationScope: { FULL_NAME: 1, EMAIL: 2 },
  signInAsync: async () => ({ identityToken: 'fixture-only' }),
}));
// NOTE: intentionally exhaustive — no browser is opened in these tests.
jest.mock('expo-web-browser', () => ({
  maybeCompleteAuthSession: () => undefined,
  openAuthSessionAsync: async () => ({ type: 'success', url: 'travelbuddy://auth/callback?code=fixture-only' }),
}));
// NOTE: intentionally exhaustive — the synthetic redirect is confined to this test.
jest.mock('expo-linking', () => ({ createURL: () => 'travelbuddy://auth/callback' }));

const api = 'https://remember.invalid';
const sessionKey = 'sb-remember-auth-token';
const previousFetch = global.fetch;
const settings = ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY', 'EXPO_PUBLIC_API_BASE_URL'];
const previous = settings.map(key => process.env[key]);
let rejectLogin = false; let logout: () => Promise<Response>;
let userId = 'first';
let current: typeof import('../../lib/supabase.ts').supabase | undefined;

async function boot() {
  await current?.auth.stopAutoRefresh();
  jest.resetModules();
  current = (require('../../lib/supabase.ts') as typeof import('../../lib/supabase.ts')).supabase;
  const account = require('../auth.ts') as typeof import('../auth.ts');
  await current.auth.getSession();
  return { ...account, auth: current.auth };
}

beforeEach(() => {
  mockDisk.clear();
  mockWrites.length = 0;
  mockKeepOld = rejectLogin = false; logout = async () => new Response('{}', { status: 200 });
  userId = 'first';
  process.env.EXPO_PUBLIC_SUPABASE_URL = api;
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'fixture-only';
  process.env.EXPO_PUBLIC_API_BASE_URL = api;
  global.fetch = async url => {
    const path = String(url).split('?')[0];
    if (path === api + '/auth/v1/logout') return logout(); if (path === api + '/api/profile/ensure') return new Response('{}', { status: 200 });
    if (path !== api + '/auth/v1/token') throw new Error('Unexpected fixture endpoint');
    const response = rejectLogin ? { message: 'Sign-in declined' } : {
      user: { id: userId }, access_token: 'fixture-access', refresh_token: 'fixture-refresh',
      expires_in: 3600, token_type: 'bearer',
    };
    return new Response(JSON.stringify(response), {
      status: rejectLogin ? 400 : 200, headers: { 'Content-Type': 'application/json' },
    });
  };
});
afterEach(async () => {
  await current?.auth.stopAutoRefresh();
  current = undefined;
  global.fetch = previousFetch;
  settings.forEach((key, i) => {
    if (previous[i] === undefined) delete process.env[key];
    else process.env[key] = previous[i];
  });
});

it.each([false, true])('remember %s controls restart and survives a refresh in the running app', async remember => {
  const app = await boot();
  expect((await app.signIn('fixture@example.invalid', 'fixture', remember)).userId).toBe('first');
  expect((await app.auth.refreshSession()).error).toBeNull();
  expect(await app.getSessionUserId()).toBe('first');
  expect(mockWrites.includes(sessionKey)).toBe(remember);
  expect(await (await boot()).getSessionUserId()).toBe(remember ? 'first' : null);
});

it.each([false, true])('Apple and Google exchanges respect remember %s without opening a provider', async remember => {
  for (const provider of ['signInWithApple', 'signInWithGoogle'] as const) {
    mockDisk.clear();
    mockWrites.length = 0;
    const app = await boot();
    const sso = require('../ssoAuth.ts') as typeof import('../ssoAuth.ts');
    const result = await sso[provider](remember);
    expect(result).toMatchObject({ userId: 'first', error: null });
    expect(await app.getSessionUserId()).toBe('first');
    expect(mockWrites.includes(sessionKey)).toBe(remember);
    expect(await (await boot()).getSessionUserId()).toBe(remember ? 'first' : null);
  }
});

it('does not change a restored account on a failed login, then forgets it on successful replacement', async () => {
  const first = await boot();
  await first.signIn('first@example.invalid', 'fixture', true);
  const app = await boot();
  expect(await app.getSessionUserId()).toBe('first');
  userId = 'second';
  rejectLogin = true;
  expect((await app.signIn('second@example.invalid', 'fixture', false)).error).toBeTruthy();
  expect(await app.getSessionUserId()).toBe('first');
  expect(mockDisk.has(sessionKey)).toBe(true);
  rejectLogin = false;
  mockWrites.length = 0;
  await app.signIn('second@example.invalid', 'fixture', false);
  expect(await app.getSessionUserId()).toBe('second');
  expect(mockWrites).not.toContain(sessionKey);
  expect(await (await boot()).getSessionUserId()).toBeNull();
});

it('clears the temporary session on sign-out and can remember a subsequent login', async () => {
  const app = await boot();
  await app.signIn('first@example.invalid', 'fixture', false);
  expect(await app.getSessionUserId()).toBe('first');
  await app.signOut();
  expect(await app.getSessionUserId()).toBeNull();
  userId = 'second';
  await app.signIn('second@example.invalid', 'fixture', true);
  const restored = await boot();
  expect(await restored.getSessionUserId()).toBe('second');
  await restored.signOut();
  expect(await (await boot()).getSessionUserId()).toBeNull();
});

it('withholds success when a previous durable login could not be removed', async () => {
  const app = await boot();
  await app.signIn('first@example.invalid', 'fixture', true);
  mockKeepOld = true;
  userId = 'second';
  const result = await app.signIn('second@example.invalid', 'fixture', false);
  expect(result.userId).toBeNull();
  expect(result.error).toBeTruthy();
  expect(await (await boot()).getSessionUserId()).toBe('first');
});

describe('signing out when the sign-in server does not confirm it (D38-2)', () => {
  const refused = () => new Response(JSON.stringify({ message: 'unavailable' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
  it.each([
    ['is unreachable', async () => { throw new TypeError('Network request failed'); }],
    ['answers with an error', async () => refused()],
  ])('forgets the saved account when the server %s', async (_label, answer) => {
    const app = await boot();
    await app.signIn('first@example.invalid', 'fixture', true);
    const events: string[] = [];
    app.auth.onAuthStateChange((event) => { events.push(event); });
    logout = answer as typeof logout;
    await app.signOut();
    expect(mockDisk.has(sessionKey)).toBe(false);
    expect(await app.getSessionUserId()).toBeNull();
    expect(events).toContain('SIGNED_OUT');
    expect(await (await boot()).getSessionUserId()).toBeNull();
  });

  it('forgets a temporary account too', async () => {
    const app = await boot();
    await app.signIn('first@example.invalid', 'fixture', false);
    logout = async () => { throw new TypeError('Network request failed'); };
    await app.signOut();
    expect(await app.getSessionUserId()).toBeNull();
  });

  it('does not wait forever for a server that never answers', async () => {
    const app = await boot();
    await app.signIn('first@example.invalid', 'fixture', true);
    logout = () => new Promise(() => {});
    jest.useFakeTimers();
    try {
      const done = app.signOut();
      await jest.advanceTimersByTimeAsync(8_001);
      await done;
    } finally { jest.useRealTimers(); }
    expect(mockDisk.has(sessionKey)).toBe(false);
    expect(await (await boot()).getSessionUserId()).toBeNull();
  });

  it('leaves a newer login alone when the older sign-out fails late', async () => {
    const app = await boot();
    await app.signIn('first@example.invalid', 'fixture', true);
    const newer = JSON.stringify({ ...JSON.parse(mockDisk.get(sessionKey)!), user: { id: 'second' } });
    logout = async () => { mockDisk.set(sessionKey, newer); throw new TypeError('Network request failed'); };
    await app.signOut();
    expect(mockDisk.get(sessionKey)).toBe(newer);
  });

  it('can sign in again after an offline sign-out', async () => {
    const app = await boot();
    await app.signIn('first@example.invalid', 'fixture', true);
    logout = async () => { throw new TypeError('Network request failed'); };
    await app.signOut();
    userId = 'second';
    await app.signIn('second@example.invalid', 'fixture', true);
    expect(await (await boot()).getSessionUserId()).toBe('second');
  });
});
