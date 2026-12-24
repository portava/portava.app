/** In a browser a language is changed by loading the page again. A login without "Remember me" goes along, in its own tab only. */
const mockReload = jest.fn();
jest.mock('../../i18n/phone.ts', () => ({ ...jest.requireActual('../../i18n/phone.ts'), restartApp: async () => { mockReload(); } }));
// NOTE: intentionally exhaustive — the entry of expo-router has no exports; the screens are not part of these runs.
jest.mock('expo-router/entry', () => ({}));

const KEY = 'sb-portava-auth-token';
const fetchBefore = globalThis.fetch;
/** The page is loaded: a new run, with what the browser has kept. */
async function openPage() {
  jest.resetModules();
  require('../../../index.ts');
  const { duringLogin, sessionStorageFor } = require('../signInPersistence.ts') as typeof import('../signInPersistence.ts');
  const { SecureStoreAdapter } = require('../secureStore.ts') as typeof import('../secureStore.ts');
  const { changeLanguage } = require('../../i18n/changeLanguage.ts') as typeof import('../../i18n/changeLanguage.ts');
  return { duringLogin, changeLanguage, storage: sessionStorageFor(SecureStoreAdapter) };
}
const settle = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); };
const kept = (storage: Storage) => Object.values({ ...storage }).filter((text) => text.includes('the login')).length;

afterEach(() => { globalThis.fetch = fetchBefore; localStorage.clear(); sessionStorage.clear(); mockReload.mockClear(); });

it('goes along once, never into the storage that all tabs share, and ends when the page is loaded otherwise', async () => {
  const page = await openPage();
  await page.duringLogin(false, () => page.storage.setItem(KEY, 'the login'));
  void page.changeLanguage('vi');
  await settle();
  expect([mockReload.mock.calls.length, kept(sessionStorage), kept(localStorage)]).toEqual([1, 1, 0]);
  const next = await openPage();
  expect([await next.storage.getItem(KEY), kept(sessionStorage), kept(localStorage)]).toEqual(['the login', 0, 0]);
  expect(await (await openPage()).storage.getItem(KEY)).toBeNull();
});

it('is not brought back when a closed tab is opened again later', async () => {
  const page = await openPage();
  await page.duringLogin(false, () => page.storage.setItem(KEY, 'the login'));
  void page.changeLanguage('vi');
  await settle();
  const now = Date.now();
  const clock = jest.spyOn(Date, 'now').mockImplementation(() => now + 31_000);
  try {
    const next = await openPage();
    expect([await next.storage.getItem(KEY), kept(sessionStorage)]).toEqual([null, 0]);
  } finally { clock.mockRestore(); }
});
