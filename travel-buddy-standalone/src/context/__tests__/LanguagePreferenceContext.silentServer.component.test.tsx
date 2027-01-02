/**
 * The preferred language is read again until it is known. With the real messaging service every request of an account
 * waits for the one before it, so a first read that is never answered must end by itself: otherwise the later ones only
 * pile up behind it and translation stays off until a restart.
 */
import React from 'react';
import { act, cleanup, renderHook } from '@testing-library/react-native';
import { LanguagePreferenceProvider, useLanguagePreference } from '../LanguagePreferenceContext.tsx';

const mockSession = {
  access_token: `e30.${Buffer.from(JSON.stringify({ sub: 'alice', session_id: 'session-a' })).toString('base64url')}.synthetic`,
  refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: 4102444800, user: { id: 'alice' },
};
jest.mock('../SessionContext', () => ({ ...jest.requireActual('../SessionContext'), useSession: () => ({ userId: 'alice', configured: true, isAuthed: true }) }));
jest.mock('../../lib/supabase.ts', () => ({ ...jest.requireActual('../../lib/supabase.ts'), isSupabaseConfigured: true, supabase: { auth: {
  getSession: async () => ({ data: { session: mockSession }, error: null }),
  onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
} } }));

const originalFetch = global.fetch;
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const mockFetch = jest.fn();
const response = (language: string) => ({ ok: true, status: 200, json: async () => ({ preferred_language: language }) });
const wrapper = ({ children }: { children: React.ReactNode }) => <LanguagePreferenceProvider>{children}</LanguagePreferenceProvider>;
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://app.example';
  global.fetch = mockFetch;
  mockFetch.mockReset().mockImplementationOnce(() => new Promise(() => {}));
});
afterEach(async () => {
  await cleanup();
  jest.useRealTimers();
  global.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

it('shows the language after the first read was never answered, with one more request', async () => {
  mockFetch.mockResolvedValue(response('es'));
  const hook = await renderHook(useLanguagePreference, { wrapper });
  await wait(17_500); // 15 seconds without an answer, then 2 until it is asked again
  expect(hook.result.current).toMatchObject({ preferredLanguage: 'es', unread: false, loading: false });
  await wait(300_000);
  expect(mockFetch).toHaveBeenCalledTimes(2);
});

it('saves a language that was chosen by hand meanwhile', async () => {
  mockFetch.mockResolvedValue(response('fr'));
  const hook = await renderHook(useLanguagePreference, { wrapper });
  await wait(5_000);
  let saved: unknown;
  await act(async () => { void hook.result.current.updateLanguage('fr').then(answer => { saved = answer; }); });
  await wait(12_500);
  expect(saved).toMatchObject({ ok: true });
  expect(mockFetch.mock.calls[1][1]).toMatchObject({ method: 'PATCH', body: JSON.stringify({ preferred_language: 'fr' }) });
  expect(hook.result.current).toMatchObject({ preferredLanguage: 'fr', unread: false, loading: false });
});
