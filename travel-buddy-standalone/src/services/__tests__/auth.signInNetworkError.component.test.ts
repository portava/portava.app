/**
 * auth.signInNetworkError.component.test.ts
 *
 * supabase-js does not throw when the auth server cannot be reached: it
 * returns `{ error: AuthRetryableFetchError }` whose message is the transport
 * failure ("Network request failed" on React Native). signIn/signUp must still
 * turn that into the "Cannot reach the server" message the sign-in screen
 * allow-lists; otherwise the screen falls back to "Check your details", which
 * tells an offline traveler that their password is wrong.
 *
 * Reproduced on the iOS simulator (Release, embedded bundle) with the backend
 * stopped: rumazi-ios-startup-lab, 2026-12-17.
 */

import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js';
import { signIn, signUp, requestPasswordReset, changePassword } from '../auth.ts';
import { speaking } from '../../i18n/testing/speaking.ts';

const OFFLINE = 'Cannot reach the server. Check your internet connection and try again.';

const mockSignInWithPassword = jest.fn();
const mockSignUp = jest.fn();
const mockReset = jest.fn();
const mockUpdate = jest.fn();

// NOTE: exhaustive like auth.requestPasswordReset. A real client would initialize native storage and an auth observer on import.
jest.mock('../../lib/supabase', () => ({
  supabase: {
    auth: {
      signInWithPassword: (...args: any[]) => mockSignInWithPassword(...args),
      signUp: (...args: any[]) => mockSignUp(...args),
      resetPasswordForEmail: (...args: any[]) => mockReset(...args),
      updateUser: (...args: any[]) => mockUpdate(...args),
    },
  },
  isSupabaseConfigured: true,
}));

const noSession = { data: { user: null, session: null } };

const previousBase = process.env.EXPO_PUBLIC_API_BASE_URL;
afterEach(() => {
  if (previousBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = previousBase;
});

beforeEach(() => {
  mockSignInWithPassword.mockReset();
  mockSignUp.mockReset();
  delete process.env.EXPO_PUBLIC_API_BASE_URL; // signUp's signup-status probe fails open without a base URL
});

describe('signIn when the auth server is unreachable', () => {
  it('returns the offline message for a returned (not thrown) fetch failure', async () => {
    mockSignInWithPassword.mockResolvedValue({ ...noSession, error: new AuthRetryableFetchError('Network request failed', 0) });
    await expect(signIn('traveler@example.com', 'pw')).resolves.toEqual({ userId: null, error: OFFLINE });
  });

  it('still returns the offline message when the client throws', async () => {
    mockSignInWithPassword.mockRejectedValue(new TypeError('Network request failed'));
    await expect(signIn('traveler@example.com', 'pw')).resolves.toEqual({ userId: null, error: OFFLINE });
  });

  it('keeps real credential errors unchanged', async () => {
    mockSignInWithPassword.mockResolvedValue({ ...noSession, error: new AuthApiError('Invalid login credentials', 400, 'invalid_credentials') });
    await expect(signIn('traveler@example.com', 'wrong')).resolves.toEqual({ userId: null, error: 'Invalid login credentials' });
  });
});

describe('signUp when the auth server is unreachable', () => {
  it('returns the offline message for a returned (not thrown) fetch failure', async () => {
    mockSignUp.mockResolvedValue({ ...noSession, error: new AuthRetryableFetchError('Network request failed', 0) });
    await expect(signUp('traveler@example.com', 'secret1')).resolves.toEqual({ userId: null, error: OFFLINE });
  });
});

it('uses connection guidance even if the client returns a platform-specific error', async () => {
  mockSignInWithPassword.mockResolvedValue({ ...noSession, error: new AuthRetryableFetchError('The Internet connection appears to be offline.', 0) });
  expect((await signIn('traveler@example.invalid', 'pw')).error).toBe(OFFLINE);
});

it('distinguishes an unreachable host from an unavailable API for sign in and signup', async () => {
  const error = new AuthRetryableFetchError('private provider response', 503);
  const message = 'The server is temporarily unavailable. Please try again.';
  mockSignInWithPassword.mockResolvedValue({ ...noSession, error });
  mockSignUp.mockRejectedValue(error);
  expect((await signIn('traveler@example.invalid', 'pw')).error).toBe(message);
  expect((await signUp('traveler@example.invalid', 'pw')).error).toBe(message);
});

it('also distinguishes returned transport failures during reset and update', async () => {
  const error = new AuthRetryableFetchError('offline', 0);
  mockReset.mockResolvedValueOnce({ error });
  mockUpdate.mockResolvedValueOnce({ data: {}, error });
  expect(await requestPasswordReset('traveler@example.invalid')).toEqual({ error: OFFLINE });
  expect(await changePassword('synthetic')).toEqual({ error: OFFLINE });
});

// Supabase gives its reasons in English only. They stay as they are for an English reader, and nobody else reads them.
it('says in the language of the app why a new password was refused', async () => {
  const same = new AuthApiError('New password should be different from the old password.', 422, 'same_password');
  const weak = new AuthApiError('Password is known to be weak and easy to guess, please choose a different one.', 422, 'weak_password');
  const other = new AuthApiError('User from sub claim in JWT does not exist', 403, 'user_not_found');
  const answers = async () => {
    const said = [];
    for (const error of [same, weak, other]) {
      mockUpdate.mockResolvedValueOnce({ data: {}, error });
      said.push((await changePassword('synthetic')).error);
    }
    mockUpdate.mockRejectedValueOnce(new Error('storage is locked'));
    return [...said, (await changePassword('synthetic')).error];
  };
  expect(await answers()).toEqual([same.message, weak.message, other.message, 'storage is locked']);
  expect(await speaking('vi', answers)).toEqual([
    'Mật khẩu mới phải khác mật khẩu cũ.', 'Mật khẩu này quá dễ đoán. Hãy chọn mật khẩu khác.', 'Đã xảy ra lỗi. Vui lòng thử lại.', 'Đã xảy ra lỗi. Vui lòng thử lại.',
  ]);
});
