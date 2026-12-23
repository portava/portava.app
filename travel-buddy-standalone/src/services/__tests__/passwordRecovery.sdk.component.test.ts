// Exercise the installed auth SDK against synthetic, in-process responses.
// No live credentials, network, native keystore or clock-dependent link.
const originalFetch = global.fetch;
const previousUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
const previousKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
const api = 'https://recovery.invalid';
const calls: string[] = [];
let holdLogout: (() => Promise<void>) | null = null;
const mockStored = new Map<string, string>();
// NOTE: intentionally exhaustive — native secure storage is the only persistence seam.
jest.mock('../../lib/secureStore.ts', () => ({
  SecureStoreAdapter: {
    getItem: async (key: string) => mockStored.get(key) ?? null,
    setItem: async (key: string, value: string) => { mockStored.set(key, value); },
    removeItem: async (key: string) => { mockStored.delete(key); },
  },
}));

function encode(value: unknown) {
  return btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g,'-').replace(/\//g,'_');
}
const token = (id: string) => [
  encode({ alg: 'HS256', typ: 'JWT' }),
  encode({ sub: id, session_id: id + '-session', exp: Math.floor(Date.now() / 1000) + 3600 }),
  encode('fixture'),
].join('.');
const first = token('first');
const second = token('second');
let holdWrite: (() => Promise<void>) | null = null;

beforeEach(() => { calls.length = 0; });
beforeAll(() => {
  process.env.EXPO_PUBLIC_SUPABASE_URL = api;
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'fixture-key';
  global.fetch = async (url, init) => {
    const path = String(url).split('?')[0];
    if (!path.startsWith(api + '/auth/v1/')) throw new Error('Unexpected destination');
    const who = new Headers(init?.headers).get('Authorization');
    const owner = who === 'Bearer ' + first ? 'first' : who === 'Bearer ' + second ? 'second' : 'unknown';
    calls.push([init?.method, path.slice(api.length), owner].join(' '));
    if (path.endsWith('/logout') && holdLogout) await holdLogout();
    if (init?.method === 'PUT' && holdWrite) await holdWrite();
    return new Response(JSON.stringify({ id: owner }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
});
afterAll(() => {
  global.fetch = originalFetch;
  if (previousUrl === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_URL;
  else process.env.EXPO_PUBLIC_SUPABASE_URL = previousUrl;
  if (previousKey === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  else process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = previousKey;
  mockStored.clear();
});

it('keeps a late SDK password result from restoring the previous account or signing out its successor', async () => {
  const { supabase } = require('../../lib/supabase.ts') as typeof import('../../lib/supabase.ts');
  const { observeRecovery, presentRecovery, recoverySnapshot, submitRecovery } = require('../passwordRecovery.ts') as typeof import('../passwordRecovery.ts');
  const open = jest.fn(() => presentRecovery('first'));
  const observer = observeRecovery(open);
  let finish!: () => void;
  try {
    await observer.handleLink('travelbuddy://update-password#type=recovery&access_token=' + first + '&refresh_token=fixture');
    expect(open).toHaveBeenCalledTimes(1);
    const grant = recoverySnapshot().grant!;
    expect(grant?.ownerId).toBe('first');
    let started!: () => void;
    const dispatched = new Promise<void>(resolve => { started = resolve; });
    holdWrite = () => new Promise(resolve => { finish = resolve; started(); });
    const mutation = submitRecovery(grant, 'fixture-value');
    await Promise.race([dispatched, mutation]);
    expect(calls.filter(call => call.startsWith('PUT'))).toEqual(['PUT /auth/v1/user first']);
    const login = await supabase.auth.setSession({ access_token: second, refresh_token: 'other-fixture' });
    expect(!!login.error).toBe(false);
    finish();
    await mutation;
    expect((await supabase.auth.getSession()).data.session?.user.id).toBe('second');
    expect(calls.some(call => call.includes('logout'))).toBe(false);
    expect(recoverySnapshot().phase).toBe('expired');
  } finally {
    finish?.();
    holdWrite = null;
    observer.dispose();
    await supabase.auth.stopAutoRefresh();
  }
});

it('completes an ordinary recovery once and clears the SDK session', async () => {
  const { supabase } = require('../../lib/supabase.ts') as typeof import('../../lib/supabase.ts');
  const { observeRecovery, presentRecovery, recoverySnapshot, submitRecovery } = require('../passwordRecovery.ts') as typeof import('../passwordRecovery.ts');
  const observer = observeRecovery(() => presentRecovery('first'));
  try {
    await observer.handleLink('travelbuddy://update-password#type=recovery&access_token=' + first + '&refresh_token=fixture');
    const grant = recoverySnapshot().grant!;
    expect(grant?.ownerId).toBe('first');
    await submitRecovery(grant, 'fixture-value');
    expect(calls.filter(call => call.startsWith('PUT'))).toEqual(['PUT /auth/v1/user first']);
    expect(calls.filter(call => call.includes('logout'))).toEqual(['POST /auth/v1/logout first']);
    expect((await supabase.auth.getSession()).data.session?.user.id).toBeUndefined();
    expect(recoverySnapshot().phase).toBe('done');
  } finally {
    observer.dispose();
    await supabase.auth.stopAutoRefresh();
  }
});

it('keeps a new session if the prior sign-out response is delayed', async () => {
  const { supabase } = require('../../lib/supabase.ts') as typeof import('../../lib/supabase.ts');
  const { observeRecovery, presentRecovery, recoverySnapshot, submitRecovery } = require('../passwordRecovery.ts') as typeof import('../passwordRecovery.ts');
  const observer = observeRecovery(() => presentRecovery('first'));
  let finish!: () => void;
  try {
    await observer.handleLink('travelbuddy://update-password#type=recovery&access_token=' + first + '&refresh_token=fixture');
    let started!: () => void;
    const dispatched = new Promise<void>(resolve => { started = resolve; });
    holdLogout = () => new Promise(resolve => { finish = resolve; started(); });
    const mutation = submitRecovery(recoverySnapshot().grant!, 'fixture-value');
    await Promise.race([dispatched, mutation]);
    expect(calls.filter(call => call.includes('logout'))).toEqual(['POST /auth/v1/logout first']);
    const login = supabase.auth.setSession({ access_token: second, refresh_token: 'other-fixture' });
    // Let the SDK start the new sign-in, including on versions that serialize both operations.
    await new Promise(resolve => setTimeout(resolve, 10));
    finish();
    await Promise.all([mutation, login]);
    expect((await supabase.auth.getSession()).data.session?.user.id).toBe('second');
    expect(recoverySnapshot().phase).toBe('expired');
  } finally {
    finish?.();
    holdLogout = null;
    observer.dispose();
    await supabase.auth.stopAutoRefresh();
  }
});

// D38-1, review N66: the recovery sign-out removes the push registration first. Whenever no sign-out follows, the
// registration is asked for again.
it('asks for the push registration again when the sign-out after the removal throws', async () => {
  const { supabase } = require('../../lib/supabase.ts') as typeof import('../../lib/supabase.ts');
  const { observeRecovery, presentRecovery, recoverySnapshot, submitRecovery } = require('../passwordRecovery.ts') as typeof import('../passwordRecovery.ts');
  const { onPushRegistrationRequested } = require('../pushTokenService.ts') as typeof import('../pushTokenService.ts');
  let asked = 0; const stop = onPushRegistrationRequested(() => { asked += 1; });
  const observer = observeRecovery(() => presentRecovery('first'));
  const thrown = jest.spyOn(supabase.auth, 'signOut').mockRejectedValueOnce(new Error('offline'));
  try {
    await observer.handleLink('travelbuddy://update-password#type=recovery&access_token=' + first + '&refresh_token=fixture');
    await submitRecovery(recoverySnapshot().grant!, 'fixture-value');
    expect([asked, recoverySnapshot().phase]).toEqual([1, 'retrySignOut']);
    expect(calls.some(call => call.includes('logout'))).toBe(false);
  } finally {
    stop(); thrown.mockRestore(); observer.dispose();
    await supabase.auth.signOut(); await supabase.auth.stopAutoRefresh();
  }
});

it('asks for the push registration again when the grant is replaced during the removal, and does not sign the new session out', async () => {
  const { supabase } = require('../../lib/supabase.ts') as typeof import('../../lib/supabase.ts');
  const { observeRecovery, presentRecovery, recoverySnapshot, submitRecovery } = require('../passwordRecovery.ts') as typeof import('../passwordRecovery.ts');
  const { onPushRegistrationRequested, _setTestTokenProvider } = require('../pushTokenService.ts') as typeof import('../pushTokenService.ts');
  let asked = 0; const stop = onPushRegistrationRequested(() => { asked += 1; });
  const observer = observeRecovery(() => presentRecovery('first'));
  let release!: (v: string | null) => void; let reached!: () => void;
  const inRemoval = new Promise<void>(resolve => { reached = resolve; });
  // The removal step reads the leaving account from the token: holding that read holds the step.
  _setTestTokenProvider(() => new Promise<string | null>(resolve => { release = resolve; reached(); }));
  try {
    await observer.handleLink('travelbuddy://update-password#type=recovery&access_token=' + first + '&refresh_token=fixture');
    const mutation = submitRecovery(recoverySnapshot().grant!, 'fixture-value');
    await inRemoval;
    // Another account signs in on this phone while the removal is under way: the grant is no longer the one that asked.
    const login = await supabase.auth.setSession({ access_token: second, refresh_token: 'other-fixture' });
    expect(!!login.error).toBe(false);
    expect(recoverySnapshot().phase).toBe('expired');
    release(null);
    await mutation;
    expect(asked).toBe(1);
    expect(calls.some(call => call.includes('logout'))).toBe(false);
    expect((await supabase.auth.getSession()).data.session?.user.id).toBe('second');
  } finally {
    stop(); _setTestTokenProvider(null); observer.dispose();
    await supabase.auth.signOut(); await supabase.auth.stopAutoRefresh();
  }
});

