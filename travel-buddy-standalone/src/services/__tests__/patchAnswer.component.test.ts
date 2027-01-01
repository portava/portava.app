/** The mute switch and the message settings wait for their answer: how long, and what the person is told when none comes. */
import { freshToken } from '../apiToken.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import { editMessage, muteThread, updateMyMessageSettings, type MsgResult } from '../messaging.ts';
import { UNCONFIRMED_CHANGE, errorCopy } from '../../lib/errorCopy.ts';

jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: jest.fn() }));
jest.mock('../../lib/supabase.ts', () => ({ ...jest.requireActual('../../lib/supabase.ts'), isSupabaseConfigured: true, supabase: null }));

const originalFetch = global.fetch, originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const mockFetch = jest.fn();
const silent = () => new Promise(() => {});
const respond = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });

beforeEach(() => {
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://app.example';
  global.fetch = mockFetch.mockReset();
  jest.mocked(freshToken).mockReset().mockResolvedValue('alice-token');
});
afterEach(() => { jest.useRealTimers(); });
afterAll(() => {
  global.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

/** The answer as soon as it is there, and what stands meanwhile. */
function watch<T>(asked: Promise<T>) {
  const seen: { answer?: T } = {};
  void asked.then((answer) => { seen.answer = answer; });
  return seen;
}

describe.each<[string, () => Promise<MsgResult<unknown>>]>([
  ['the mute switch', () => muteThread('t1', true)],
  ['a message setting', () => updateMyMessageSettings({ allow_message_requests: false })],
  ['an edited message', () => editMessage('m1', 'Hello')],
])('%s', (_name, change) => {
  it('waits ten seconds for a server that takes the request and stays silent, and does not call it failed', async () => {
    mockFetch.mockImplementation(silent);
    const seen = watch(change());
    await jest.advanceTimersByTimeAsync(9_500);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(seen.answer).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(seen.answer).toEqual({ ok: false, data: null, errorKind: 'network_unreachable', unconfirmed: true, message: UNCONFIRMED_CHANGE });
    expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it('gives up an answer that begins and never ends', async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: silent });
    const seen = watch(change());
    await jest.advanceTimersByTimeAsync(10_500);
    expect(seen.answer).toMatchObject({ ok: false, unconfirmed: true, message: UNCONFIRMED_CHANGE });
  });

  it('says that nothing was changed when the time ran out before the request left, and never sends it later', async () => {
    let renew!: (token: string) => void;
    jest.mocked(freshToken).mockImplementation(() => new Promise((resolve) => { renew = resolve; }));
    const seen = watch(change());
    await jest.advanceTimersByTimeAsync(10_500);
    expect(seen.answer).toMatchObject({ ok: false, message: 'We could not check your sign-in, so nothing was changed. Try again.' });
    expect(seen.answer).not.toHaveProperty('unconfirmed');
    renew('alice-token');
    await jest.advanceTimersByTimeAsync(10);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('does not change anything for somebody who signed in while the token was fetched', async () => {
    setDiscoveryViewerFromSession('alice');
    jest.mocked(freshToken).mockImplementation(async () => { setDiscoveryViewerFromSession('bob'); return 'bob-token'; });
    const answer = await change();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(answer).toEqual({ ok: false, data: null, errorKind: 'unauthenticated' });
    _resetDiscoveryViewerScopeForTests();
  });

  it('does not say "Nothing was changed" of a request that lost its connection', async () => {
    mockFetch.mockRejectedValue(new TypeError('Network request failed'));
    const answer = await change();
    expect(answer).toMatchObject({ ok: false, errorKind: 'network_unreachable', unconfirmed: true });
    expect(errorCopy(answer.message, 'Nothing was changed. Please try again.', UNCONFIRMED_CHANGE)).toBe(UNCONFIRMED_CHANGE);
  });

  it('does not say it of a gateway that broke off either', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 502, json: async () => { throw new SyntaxError('JSON Parse error'); } });
    expect(await change()).toMatchObject({ ok: false, errorKind: 'db_error', unconfirmed: true, message: UNCONFIRMED_CHANGE });
  });

  it.each([
    [404, { error: 'not_found', message: 'This conversation is gone.' }],
    [503, { error: 'degraded_unavailable', message: 'We could not check this just now.' }],
  ])('hands on a refusal of the server as it is (%s)', async (status, body) => {
    mockFetch.mockResolvedValue(respond(status, body));
    const answer = await change();
    expect(answer).toMatchObject({ ok: false, message: body.message });
    expect(answer).not.toHaveProperty('unconfirmed');
  });

  it('hands on the answer of the server', async () => {
    mockFetch.mockResolvedValue(respond(200, { ok: true, muted: true }));
    expect(await change()).toEqual({ ok: true, data: { ok: true, muted: true } });
  });
});
