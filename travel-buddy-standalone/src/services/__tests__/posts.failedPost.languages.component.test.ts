/**
 * A post that did not go out says so in the language of the app. The phone's network layer and the JSON reader speak
 * English in every language, and their words must not reach the red box of the composer.
 */
import { inLanguage } from '../../i18n/testing/inLanguage.ts';

jest.mock('../../lib/supabase.ts', () => require('./observedAuthStub.ts'));

const WORDS = {
  en: { offline: 'Network unavailable. Try again.', unreadable: 'Something went wrong. Please try again.' },
  vi: { offline: 'Không có kết nối mạng. Hãy thử lại.', unreadable: 'Đã xảy ra lỗi. Vui lòng thử lại.' },
  ar: { offline: 'الشبكة غير متاحة. يُرجى إعادة المحاولة.', unreadable: 'حدث خطأ ما. يُرجى إعادة المحاولة.' },
} as const;

const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const originalFetch = global.fetch;
beforeEach(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; });
afterEach(() => {
  global.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

describe.each(['en', 'vi', 'ar'] as const)('a failed post in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...require('../posts.ts') as typeof import('../posts.ts'),
    ...require('../../components/PulseCreate.machine.ts') as typeof import('../../components/PulseCreate.machine.ts'),
    ...require('../apiToken.ts') as typeof import('../apiToken.ts'),
    ...require('../discoveryViewerScope.ts') as typeof import('../discoveryViewerScope.ts'),
    ...require('./observedOwnerSessionFixture.ts') as typeof import('./observedOwnerSessionFixture.ts'),
  }));

  it.each([
    ['the connection timed out', 'offline', async () => { throw new TypeError('Network request timed out'); }],
    ['the answer was no JSON', 'unreadable', async () => ({ ok: true, status: 201, json: async () => { throw new SyntaxError('JSON Parse error: Unexpected character: <'); } })],
  ] as const)('%s', async (_case, expected, answer) => {
    const { createPost, handleSubmitResult, seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken, setDiscoveryViewerFromSession, _setTestSupabase, _resetTestSupabase } = app();
    setDiscoveryViewerFromSession('writer');
    seedObservedOwnerSession('writer', 'login');
    _setTestSupabase({ auth: { getSession: async () => ({ data: { session: { access_token: observedOwnerAccessToken('writer', 'login'), expires_at: Math.floor(Date.now() / 1000) + 3600 } } }) } } as never);
    global.fetch = jest.fn(answer) as unknown as typeof fetch;

    const setError = jest.fn(); const onClose = jest.fn();
    await handleSubmitResult(await createPost({ content: 'Chợ Hàn' }), { onClose, signOut: async () => {}, navigate: jest.fn(), setError });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(setError.mock.calls).toEqual([[WORDS[locale][expected]]]);
    expect(onClose).not.toHaveBeenCalled();
    _resetTestSupabase(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  });
});
