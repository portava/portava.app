/**
 * Signing in, in other languages, with the real auth service behind the screen. The screen shows only messages that it
 * knows, so a message of ours has to be known in every language: "no connection" must not become "check your details".
 */
import React from 'react';
import { inLanguage } from '../../../src/i18n/testing/inLanguage.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { replace: jest.fn(), push: jest.fn() }, useLocalSearchParams: () => ({}),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => ({ userId: null, isAuthed: false, loading: false, configured: true }),
}));
const mockAsk = jest.fn();
// NOTE: intentionally exhaustive — the real client opens storage and an auth observer on import.
jest.mock('../../../src/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: { auth: { signInWithPassword: (...asked: unknown[]) => mockAsk(...asked), onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } },
}));
jest.mock('../../../src/services/authProviders', () => ({
  ...jest.requireActual('../../../src/services/authProviders'), getAuthProviderAvailability: async () => ({ apple: false, google: true, email: true }),
}));
jest.mock('../../../src/services/ssoAuth', () => ({
  ...jest.requireActual('../../../src/services/ssoAuth'), signInWithGoogle: jest.fn(),
}));

const load = () => ({
  SignIn: (require('../sign-in') as typeof import('../sign-in')).default,
  signInWithGoogle: jest.mocked((require('../../../src/services/ssoAuth') as typeof import('../../../src/services/ssoAuth')).signInWithGoogle),
  ...require('@supabase/supabase-js') as typeof import('@supabase/supabase-js'),
  ...require('../../../src/i18n/index.ts') as typeof import('../../../src/i18n/index.ts'),
});

const WORDS = {
  vi: {
    title: 'Chào mừng bạn trở lại', signIn: 'Đăng nhập', email: 'Email', password: 'Mật khẩu', meet: 'GẶP GỠ: người mới', nightlife: 'KHÁM PHÁ: về đêm',
    offline: 'Không thể kết nối tới máy chủ. Hãy kiểm tra kết nối Internet rồi thử lại.', wrong: 'Thông tin đăng nhập không đúng', forgot: 'Quên mật khẩu?', reset: 'Đặt lại mật khẩu',
    google: 'Tiếp tục với Google', googleOffline: 'Không thể kết nối với máy chủ. Hãy kiểm tra kết nối internet của bạn rồi thử lại.',
  },
  ar: {
    title: 'مرحبًا بعودتك', signIn: 'تسجيل الدخول', email: 'البريد الإلكتروني', password: 'كلمة المرور', meet: 'تعارف: أشخاص جدد', nightlife: 'استكشاف: حياة ليلية',
    offline: 'تعذّر الوصول إلى الخادم. يُرجى التحقق من اتصال الإنترنت وإعادة المحاولة.', wrong: 'بيانات تسجيل الدخول غير صحيحة', forgot: 'هل نسيت كلمة المرور؟', reset: 'إعادة تعيين كلمة المرور',
    google: 'المتابعة باستخدام Google', googleOffline: 'لا يمكن الوصول إلى الخادم. يُرجى التحقق من اتصالك بالإنترنت وإعادة المحاولة.',
  },
} as const;

describe.each(['vi', 'ar'] as const)('signing in, in %s', (locale) => {
  const app = inLanguage(locale, load);
  const words = WORDS[locale];
  beforeEach(() => { jest.clearAllMocks(); });

  it('speaks its language, sends what was typed, and says why it did not work', async () => {
    const { SignIn, AuthApiError, AuthRetryableFetchError, render, screen, fireEvent, englishOnScreen } = app();
    const noSession = { data: { user: null, session: null } };
    await render(<SignIn />);
    expect(screen.getByText(words.title)).toBeTruthy();
    expect(screen.getByLabelText(words.meet)).toBeTruthy();
    expect(screen.getByLabelText(words.nightlife)).toBeTruthy();
    expect(englishOnScreen('auth')).toEqual([]);

    await fireEvent.changeText(screen.getByLabelText(words.email), ' mai@example.invalid ');
    await fireEvent.changeText(screen.getByLabelText(words.password), 'Synthetic 1');
    mockAsk.mockResolvedValueOnce({ ...noSession, error: new AuthRetryableFetchError('Network request failed', 0) });
    await fireEvent.press(screen.getByLabelText(words.signIn));
    expect(await screen.findByText(words.offline)).toBeTruthy();
    mockAsk.mockResolvedValueOnce({ ...noSession, error: new AuthApiError('Invalid login credentials', 400, 'invalid_credentials') });
    await fireEvent.press(screen.getByLabelText(words.signIn));
    expect(await screen.findByText(words.wrong)).toBeTruthy();
    expect(mockAsk.mock.calls).toEqual(Array(2).fill([{ email: 'mai@example.invalid', password: 'Synthetic 1' }]));
    expect(englishOnScreen('auth')).toEqual([]);
    await fireEvent.press(screen.getByText(words.forgot));
    expect(await screen.findByText(words.reset)).toBeTruthy();
    expect(englishOnScreen('auth')).toEqual([]);
  });

  it('knows the messages of the Google sign-in too', async () => {
    const { SignIn, signInWithGoogle, tr, render, screen, fireEvent } = app();
    signInWithGoogle.mockResolvedValue({ userId: null, error: tr('ui.cannotReachServerCheckInternetConnection') });
    await render(<SignIn />);
    await fireEvent.press(await screen.findByLabelText(words.google));
    expect(await screen.findByText(words.googleOffline)).toBeTruthy();
  });
});
