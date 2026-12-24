/**
 * The app restarts itself for another language. Whole runs of it on a fake phone, with the installed auth client, the
 * login service, the password reset and the entry file: who is signed in afterwards, and what is left on the phone.
 */
import { beginRun, comeToFront, goTo, phone, resetPhone } from '../../i18n/testing/fakePhone.ts';

jest.mock('expo-localization', () => require('../../i18n/testing/fakePhone.ts').localization());
jest.mock('expo-file-system', () => require('../../i18n/testing/fakePhone.ts').fileSystem());
jest.mock('expo-secure-store', () => require('../../i18n/testing/fakePhone.ts').secureStore());
jest.mock('expo', () => require('../../i18n/testing/fakePhone.ts').expo());
jest.mock('react-native/Libraries/ReactNative/I18nManager', () => require('../../i18n/testing/fakePhone.ts').i18nManager());
jest.mock('react-native/Libraries/AppState/AppState', () => require('../../i18n/testing/fakePhone.ts').appState());
// NOTE: intentionally exhaustive — the entry of expo-router has no exports; the screens are not part of these runs.
jest.mock('expo-router/entry', () => ({}));

const api = 'https://restart.invalid';
const environment = { EXPO_PUBLIC_SUPABASE_URL: api, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture-only', EXPO_PUBLIC_API_BASE_URL: api };
const before = { fetch: global.fetch, environment: Object.fromEntries(Object.keys(environment).map((name) => [name, process.env[name]])) };
const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const token = (session: string) => [encode({ alg: 'HS256', typ: 'JWT' }), encode({ sub: 'ann', session_id: session, exp: Math.floor(Date.now() / 1000) + 3600 }), 'sig'].join('.');
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'x-supabase-api-version': '2024-01-01' } });

/** The auth server: a login counts until somebody signs out of it, and each refresh token works once. */
let logins: Set<string>, refreshes: number, answerAboutMail: () => Promise<void>;
global.fetch = (async (url: string, init?: RequestInit) => {
  const { pathname, search } = new URL(String(url));
  const bearer = new Headers(init?.headers).get('Authorization')?.split('.')[1];
  const login = bearer ? JSON.parse(atob(bearer)).session_id as string : '';
  if (pathname === '/auth/v1/token') {
    if (search.includes('refresh_token')) {
      const used = JSON.parse(String(init?.body)).refresh_token as string;
      if (used !== `r-${refreshes}`) return json({ code: 'refresh_token_already_used', message: 'Already Used' }, 400);
      refreshes += 1;
    }
    logins.add('app');
    return json({ user: { id: 'ann' }, access_token: token('app'), refresh_token: `r-${refreshes}`, expires_in: 3600, token_type: 'bearer' });
  }
  if (pathname === '/auth/v1/logout') { logins.clear(); return new Response(null, { status: 204 }); }
  if (pathname === '/auth/v1/user') {
    if (login === 'mail') await answerAboutMail();
    return logins.has(login) ? json({ id: 'ann' }) : json({ code: 'session_not_found', message: 'Session does not exist' }, 403);
  }
  return json({});
}) as typeof fetch;

type Supabase = typeof import('../../lib/supabase.ts').supabase;
let client: Supabase | undefined;
const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => { setTimeout(resolve, 0); }); };

/** One run of the app. What was in memory before is gone; the phone keeps its files. */
async function run(appState: 'active' | 'background' = 'active') {
  await client?.auth.stopAutoRefresh();
  client = undefined;
  beginRun(appState);
  jest.resetModules();
  require('../../../index.ts');
  client = (require('../../lib/supabase.ts') as typeof import('../../lib/supabase.ts')).supabase;
  const account = require('../auth.ts') as typeof import('../auth.ts');
  const recovery = require('../passwordRecovery.ts') as typeof import('../passwordRecovery.ts');
  const restart = require('../../i18n/ownRestart.ts') as typeof import('../../i18n/ownRestart.ts');
  const { changeLanguage } = require('../../i18n/changeLanguage.ts') as typeof import('../../i18n/changeLanguage.ts');
  const signIn = (remember: boolean) => account.signIn('ann@example.invalid', 'fixture', remember);
  return { ...account, ...recovery, ...restart, signIn, changeLanguage, client };
}
const whoIsIn = (app: { getSessionUserId: () => Promise<string | null> }) => app.getSessionUserId();
/** Everything on the phone that could sign somebody in. */
const loginsOnPhone = () => Object.values(phone.secure).filter((text) => text.includes('refresh_token')).length;

beforeAll(() => { Object.assign(process.env, environment); });
beforeEach(() => { resetPhone(); logins = new Set(['mail']); refreshes = 0; answerAboutMail = async () => {}; });
afterEach(async () => { await client?.auth.stopAutoRefresh(); client = undefined; jest.restoreAllMocks(); });
afterAll(() => {
  global.fetch = before.fetch;
  for (const [name, value] of Object.entries(before.environment)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
});

describe('a login without "Remember me"', () => {
  it('goes along when a language is chosen, is on the phone only for the restart, and still ends with the app', async () => {
    const app = await run();
    await app.signIn(false);
    expect(loginsOnPhone()).toBe(0);
    void app.changeLanguage('vi');
    await settle();
    expect([phone.reloads, loginsOnPhone()]).toEqual([1, 1]);
    const next = await run();
    expect([await whoIsIn(next), loginsOnPhone()]).toEqual(['ann', 0]);
    // It is the same kind of login as before: a refresh does not write it down, and the next start does not know it.
    expect((await next.client.auth.refreshSession()).error).toBeNull();
    expect(loginsOnPhone()).toBe(0);
    expect(await whoIsIn(await run())).toBeNull();
  });

  it("goes along when Android's own language changes, where nobody is asked", async () => {
    const app = await run();
    await app.signIn(false);
    goTo('background');
    phone.tags = ['vi-VN', 'en-US'];
    await settle();
    expect(phone.reloads).toBe(0);
    comeToFront();
    await settle();
    expect(phone.reloads).toBe(1);
    expect([await whoIsIn(await run()), loginsOnPhone()]).toEqual(['ann', 0]);
  });

  it('is handed over as the auth client has renewed it since', async () => {
    const app = await run();
    await app.signIn(false);
    void app.changeLanguage('vi');
    await settle();
    await app.client.auth.refreshSession();
    const next = await run();
    expect((await next.client.auth.refreshSession()).error).toBeNull();
    expect(await whoIsIn(next)).toBe('ann');
  });

  it('goes along too when the app is brought to the front once more while it restarts', async () => {
    const app = await run();
    await app.signIn(false);
    void app.changeLanguage('ar');
    await settle();
    goTo('background');
    comeToFront();
    await settle();
    expect(phone.reloads).toBe(1);
    expect(await whoIsIn(await run())).toBe('ann');
  });

  it.each([
    ['when the restart took too long to be one', async () => { const now = Date.now(); jest.spyOn(Date, 'now').mockImplementation(() => now + 31_000); }],
    ['when the clock of the phone was set back', async () => { const now = Date.now(); jest.spyOn(Date, 'now').mockImplementation(() => now - 1_000); }],
    // The run after the restart was stopped before it could take the login over.
    ['in any run but the one after the restart', async () => { beginRun('active'); jest.resetModules(); require('../../../index.ts'); }],
  ])('is refused and deleted %s', async (_when, meanwhile) => {
    const app = await run();
    await app.signIn(false);
    void app.changeLanguage('vi');
    await settle();
    expect(loginsOnPhone()).toBe(1);
    await client?.auth.stopAutoRefresh();
    await meanwhile();
    expect([await whoIsIn(await run()), loginsOnPhone()]).toEqual([null, 0]);
  });

  it('is refused when the phone does not delete it, because it could be used again', async () => {
    const app = await run();
    await app.signIn(false);
    void app.changeLanguage('vi');
    await settle();
    phone.secure = new Proxy(phone.secure as Record<string, string>, { deleteProperty: () => true });
    expect(await whoIsIn(await run())).toBeNull();
  });

  it('is not left behind by somebody who signs out while the restart is on its way', async () => {
    const app = await run();
    await app.signIn(false);
    void app.changeLanguage('vi');
    await settle();
    await app.signOut();
    expect(loginsOnPhone()).toBe(0);
    expect(await whoIsIn(await run())).toBeNull();
  });

  it('is not left behind when the phone refuses the restart, nor written down later', async () => {
    resetPhone({ refusesReload: true });
    const app = await run();
    await app.signIn(false);
    expect(await app.changeLanguage('vi')).toBe('restartFailed');
    await app.client.auth.refreshSession();
    expect([await whoIsIn(app), loginsOnPhone()]).toEqual(['ann', 0]);
    expect(await whoIsIn(await run())).toBeNull();
  });

  it('ends only for somebody who agreed, where the phone keeps no secrets', async () => {
    resetPhone({ secure: 'locked' });
    jest.spyOn(console, 'error').mockImplementation(() => {}); // the storage says once that it does not work
    const app = await run();
    await app.signIn(false);
    expect(await app.changeLanguage('vi')).toBe('signsOut');
    expect([phone.file, phone.reloads, await whoIsIn(app)]).toEqual([null, 0, 'ann']);
    goTo('background');
    phone.tags = ['ar-EG'];
    comeToFront();
    await settle();
    expect([phone.reloads, phone.forceRTL]).toEqual([0, true]); // Arabic at the next start
    void app.changeLanguage('vi', true);
    await settle();
    expect([phone.reloads, JSON.parse(phone.file!).choice]).toEqual([1, 'vi']);
  });
});

it('leaves a remembered login where it is', async () => {
  const app = await run();
  await app.signIn(true);
  const kept = { ...(phone.secure as Record<string, string>) };
  void app.changeLanguage('vi');
  await settle();
  expect([phone.reloads, phone.secure]).toEqual([1, kept]);
  expect(await whoIsIn(await run())).toBe('ann');
  expect(await whoIsIn(await run())).toBe('ann');
});

describe('a password reset', () => {
  const link = () => `travelbuddy://update-password#type=recovery&access_token=${token('mail')}&refresh_token=r-mail`;
  /** What app/_layout.tsx does with the link that the phone names at every start. */
  async function open(app: Awaited<ReturnType<typeof run>>, url: string) {
    const observer = app.observeRecovery(() => { app.presentRecovery('ann'); });
    if (app.firstOpened(url)) await observer.handleLink(url);
  }

  it('is not begun again by the link that opened the app before the restart: that would end the new login', async () => {
    const url = link();
    const app = await run();
    await open(app, url);
    await app.submitRecovery(app.recoverySnapshot().grant!, 'new-password');
    await app.signIn(true);
    void app.changeLanguage('vi');
    await settle();
    const next = await run();
    expect((require('../../../app/+native-intent.ts') as typeof import('../../../app/+native-intent.ts')).redirectSystemPath({ path: url, initial: true })).toBe('/');
    await open(next, url);
    expect([await whoIsIn(next), loginsOnPhone()]).toEqual(['ann', 1]);
    expect(phone.file).not.toContain('r-mail');
    // Another language once more, in the same process: the phone still names the old link.
    void next.changeLanguage('en');
    await settle();
    const third = await run();
    await open(third, url);
    expect(await whoIsIn(third)).toBe('ann');
    // A start that is no restart of ours opens whatever link it is given.
    expect((await run()).firstOpened(url)).toBe(true);
  });

  it('is not cut off by a restart that nobody asked for, neither the exchange of the link nor the open form', async () => {
    let answer!: () => void;
    answerAboutMail = () => new Promise((resolve) => { answer = resolve; });
    const app = await run('background');
    phone.tags = ['ar-EG'];
    const opening = open(app, link());
    await settle();
    comeToFront();
    await settle();
    expect(phone.reloads).toBe(0);
    answer();
    await opening;
    expect(app.recoverySnapshot().phase).toBe('ready');
    comeToFront();
    await settle();
    expect([phone.reloads, app.recoverySnapshot().phase]).toEqual([0, 'ready']);
  });

  it('that has not begun is left to the next run when the first one restarts before anybody has seen it', async () => {
    const app = await run('background');
    phone.tags = ['ar-EG'];
    expect(app.firstOpened('travelbuddy://trip/t1')).toBe(true);
    comeToFront();
    await settle();
    expect(phone.reloads).toBe(1);
    expect((await run()).firstOpened('travelbuddy://trip/t1')).toBe(true);
  });
});

it('a restart that nobody asked for waits for nothing that was left in the background in the meantime', async () => {
  const app = await run();
  let answer!: (busy: boolean) => void;
  app.onOwnRestart({ busy: () => new Promise((resolve) => { answer = resolve; }) });
  phone.tags = ['vi-VN'];
  comeToFront();
  await settle();
  goTo('background');
  answer(false);
  await settle();
  expect([phone.reloads, phone.file]).toEqual([0, null]);
  comeToFront();
  await settle();
  answer(false);
  await settle();
  expect(phone.reloads).toBe(1);
});
