import { waitFor } from '@testing-library/react-native';
import { freshToken } from '../apiToken.ts';
import { supabase } from '../../lib/supabase.ts';
import { getMyLanguageSettings, updateMyLanguageSettings } from '../messaging.ts';

jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: jest.fn() }));
jest.mock('../../lib/supabase.ts', () => ({ ...jest.requireActual('../../lib/supabase.ts'), isSupabaseConfigured: true,
  supabase: { auth: { getSession: jest.fn() } },
}));

const originalFetch = global.fetch;
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const mockFetch = jest.fn();
const response = (language: string) => ({ ok: true, status: 200, json: async () => ({ preferred_language: language }) });
const scope = { userId: 'alice', isCurrent: () => true };

beforeEach(() => {
  jest.clearAllMocks();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://app.example';
  global.fetch = mockFetch;
  jest.mocked(freshToken).mockResolvedValue('alice-token');
  jest.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session: { user: { id: 'alice' }, access_token: 'alice-token' } } } as never);
  mockFetch.mockResolvedValue(response('fr'));
});

afterAll(() => {
  global.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

it('reuses the existing language endpoint and profile field with the captured viewer token', async () => {
  expect((await getMyLanguageSettings(scope)).data?.preferred_language).toBe('fr');
  expect((await updateMyLanguageSettings({ preferred_language: 'fr' }, scope)).ok).toBe(true);
  expect(mockFetch).toHaveBeenLastCalledWith('https://app.example/api/me/language-settings', expect.objectContaining({
    method: 'PATCH', headers: expect.objectContaining({ Authorization: 'Bearer alice-token' }), body: JSON.stringify({ preferred_language: 'fr' }),
  }));
});

it('rejects stale callbacks before token acquisition and another viewer after token acquisition', async () => {
  expect((await updateMyLanguageSettings({ preferred_language: 'fr' }, { ...scope, isCurrent: () => false })).ok).toBe(false);
  expect(freshToken).not.toHaveBeenCalled();
  jest.mocked(freshToken).mockResolvedValue('bob-token');
  jest.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session: { user: { id: 'bob' }, access_token: 'bob-token' } } } as never);
  expect((await updateMyLanguageSettings({ preferred_language: 'fr' }, scope)).ok).toBe(false);
  expect((await getMyLanguageSettings(scope)).ok).toBe(false);
  expect(mockFetch).not.toHaveBeenCalled();
});

it('rejects a pre-switch token even if the session now belongs to the intended account', async () => {
  jest.mocked(freshToken).mockResolvedValue('bob-token');
  expect((await updateMyLanguageSettings({ preferred_language: 'fr' }, scope)).ok).toBe(false);
  expect(mockFetch).not.toHaveBeenCalled();
});

it('fences a same-account logout/login during a deferred token request', async () => {
  let current = true;
  let finish!: (token: string) => void;
  jest.mocked(freshToken).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const saving = updateMyLanguageSettings({ preferred_language: 'fr' }, { ...scope, isCurrent: () => current });
  await waitFor(() => expect(finish).toBeDefined());
  current = false;
  finish('alice-token');
  expect((await saving).ok).toBe(false);
  expect(mockFetch).not.toHaveBeenCalled();
});

it('serializes same-account saves and a new login read behind an already transmitted request', async () => {
  let current = true;
  let finish!: (value: ReturnType<typeof response>) => void;
  mockFetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const first = updateMyLanguageSettings({ preferred_language: 'es' }, { ...scope, isCurrent: () => current });
  await waitFor(() => expect(finish).toBeDefined());
  const stale = updateMyLanguageSettings({ preferred_language: 'de' }, { ...scope, isCurrent: () => current });
  current = false;
  const newer = updateMyLanguageSettings({ preferred_language: 'fr' }, scope);
  const reading = getMyLanguageSettings(scope);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  finish(response('es'));
  expect((await first).ok).toBe(false);
  expect((await stale).ok).toBe(false);
  expect((await newer).ok).toBe(true);
  expect((await reading).data?.preferred_language).toBe('fr');
  expect(mockFetch).toHaveBeenCalledTimes(3);
  expect(mockFetch.mock.calls.map(([, init]) => init.body ?? 'GET')).toEqual([JSON.stringify({ preferred_language: 'es' }), JSON.stringify({ preferred_language: 'fr' }), 'GET']);
});

it('failure does not block a newer selection and never changes messaging automatic translation', async () => {
  mockFetch.mockRejectedValueOnce(new Error('Network request failed'));
  expect((await updateMyLanguageSettings({ preferred_language: null }, scope)).ok).toBe(false);
  expect((await updateMyLanguageSettings({ preferred_language: 'fr' }, scope)).ok).toBe(true);
  expect(mockFetch.mock.calls.every(([, init]) => !init.body.includes('auto_translate_messages'))).toBe(true);
});

describe('a server that takes a request and never answers', () => {
  beforeEach(() => { jest.useFakeTimers(); mockFetch.mockImplementationOnce(() => new Promise(() => {})); });
  afterEach(() => { jest.useRealTimers(); });
  const sent = () => mockFetch.mock.calls.map(([, init]) => init.body ?? 'GET');
  const change = (language: string) => JSON.stringify({ preferred_language: language });

  it('gives up a read after 15 seconds and lets a language chosen meanwhile through', async () => {
    const reading = getMyLanguageSettings(scope);
    await jest.advanceTimersByTimeAsync(5_000);
    const choosing = updateMyLanguageSettings({ preferred_language: 'fr' }, scope);
    await jest.advanceTimersByTimeAsync(9_000);
    expect(sent()).toEqual(['GET']);
    await jest.advanceTimersByTimeAsync(1_500);
    expect(await reading).toMatchObject({ ok: false, errorKind: 'network_unreachable' });
    expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect((await choosing).ok).toBe(true);
    expect(sent()).toEqual(['GET', change('fr')]);
  });

  it('says of a change after 30 seconds that it is not confirmed, never that it was saved', async () => {
    const changing = updateMyLanguageSettings({ preferred_language: 'es' }, scope);
    await jest.advanceTimersByTimeAsync(30_500);
    const answer = await changing;
    expect(answer).toMatchObject({ ok: false, data: null, unconfirmed: true });
    expect(answer.message).toMatch(/could not confirm/);
    expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect((await updateMyLanguageSettings({ preferred_language: 'fr' }, scope)).ok).toBe(true);
  });

  it('does not send a change whose time ran out while the login was renewed', async () => {
    mockFetch.mockReset().mockResolvedValue(response('fr'));
    let renew!: (token: string) => void;
    jest.mocked(freshToken).mockImplementationOnce(() => new Promise(resolve => { renew = resolve; }));
    const changing = updateMyLanguageSettings({ preferred_language: 'es' }, scope);
    await jest.advanceTimersByTimeAsync(30_500);
    expect((await changing).ok).toBe(false);
    renew('alice-token');
    await jest.advanceTimersByTimeAsync(10);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('keeps one waiting read for everybody who asks, behind the changes made before', async () => {
    const changing = updateMyLanguageSettings({ preferred_language: 'es' }, scope);
    await jest.advanceTimersByTimeAsync(10);
    let staying = true;
    const left = getMyLanguageSettings({ ...scope, isCurrent: () => staying });
    const reads = [1, 2, 3].map(() => getMyLanguageSettings(scope));
    const newer = updateMyLanguageSettings({ preferred_language: 'fr' }, scope);
    reads.push(getMyLanguageSettings(scope));
    staying = false;
    await jest.advanceTimersByTimeAsync(30_500);
    expect((await changing).ok).toBe(false);
    expect((await newer).ok).toBe(true);
    expect((await Promise.all(reads)).map(answer => answer.data?.preferred_language)).toEqual(['fr', 'fr', 'fr', 'fr']);
    expect(await left).toMatchObject({ ok: false, data: null }); // the answer is not for a login that has ended
    expect(sent()).toEqual([change('es'), change('fr'), 'GET']);
  });
});
