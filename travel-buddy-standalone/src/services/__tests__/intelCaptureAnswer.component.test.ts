/** A report whose answer does not come: how long it is waited for, what the person is told, and what the next press sends. */
import { freshToken } from '../apiToken.ts';
import { approveClaim, confirmClaim, correctClaim, proposeClaim, submitObservation, type CaptureResult } from '../intelCapture.ts';
import { intelWriteErrorCopy } from '../../lib/intel/captureErrors.ts';
import { setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';

// NOTE: intentional stub. The real module builds a Supabase client from env; only the configured flag is read here.
jest.mock('../../lib/supabase.ts', () => ({ isSupabaseConfigured: true, supabase: null }));
jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: jest.fn() }));

const originalFetch = global.fetch, originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const mockFetch = jest.fn();
const silent = () => new Promise(() => {});
const respond = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
const UNSURE = 'We could not confirm this. Check your connection, then tap to try again.';

beforeEach(() => {
  jest.useFakeTimers();
  setDiscoveryViewerFromSession('alice');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  global.fetch = mockFetch.mockReset();
  jest.mocked(freshToken).mockReset().mockResolvedValue('tok');
});
afterEach(() => { jest.useRealTimers(); });
afterAll(() => {
  global.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

type Answer = Omit<CaptureResult, 'observation'>;
function watch(asked: Promise<Answer>) {
  const seen: { answer?: Answer } = {};
  void asked.then((answer) => { seen.answer = answer; });
  return seen;
}
const keys = () => mockFetch.mock.calls.map(([, init]) => init.headers['Idempotency-Key']);
const busy = { subjectId: 's1', claimType: 'crowd.level', value: { level: 'busy' } };

describe.each<[string, () => Promise<Answer>]>([
  ['a report', () => submitObservation({ subjectId: 's1', claimType: 'crowd.level', value: { level: 'busy' }, idempotencyKey: 'form-1' } as never)],
  ['a report to be checked', () => proposeClaim('o1')],
  ['an approval', () => approveClaim('o1', 'c1')],
  ['an answer about a report', () => confirmClaim('c1', 'agree')],
  ['a correction', () => correctClaim('c1', busy)],
])('%s', (_name, send) => {
  it('waits ten seconds for a silent server and then does not say that it was not sent', async () => {
    mockFetch.mockImplementation(silent);
    const seen = watch(send());
    await jest.advanceTimersByTimeAsync(9_500);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(seen.answer).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(seen.answer).toMatchObject({ ok: false, unconfirmed: true });
    expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect(intelWriteErrorCopy(seen.answer!, 'send')).toEqual({ message: UNSURE, retryable: true });
  });

  it('is not sent once the time ran out while the sign-in was renewed, and says so', async () => {
    let renew!: (token: string) => void;
    jest.mocked(freshToken).mockImplementation(() => new Promise((resolve) => { renew = resolve; }));
    const seen = watch(send());
    await jest.advanceTimersByTimeAsync(10_500);
    expect(seen.answer).toMatchObject({ ok: false });
    expect(seen.answer).not.toHaveProperty('unconfirmed');
    expect(intelWriteErrorCopy(seen.answer!, 'send').message).toBe('This could not be sent. Tap to try again.');
    renew('tok');
    await jest.advanceTimersByTimeAsync(10);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('is not sent in the name of somebody who signed in while the token was fetched', async () => {
    jest.mocked(freshToken).mockImplementation(async () => { setDiscoveryViewerFromSession('bob'); return 'bob-token'; });
    const answer = await send();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(answer).toMatchObject({ ok: false });
    expect(answer).not.toHaveProperty('unconfirmed');
  });

  it('a gateway that broke off may have passed it on, a refusal of the server did not', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 502, json: async () => { throw new SyntaxError('x'); } });
    expect(await send()).toMatchObject({ ok: false, error: 'http_502', unconfirmed: true });
    mockFetch.mockResolvedValueOnce(respond(403, { error: 'forbidden', message: 'consent_required' }));
    const refused = await send();
    expect(refused).toMatchObject({ ok: false, code: 'forbidden', error: 'consent_required' });
    expect(refused).not.toHaveProperty('unconfirmed');
  });
});

it('an answer that begins and never ends is given up as well', async () => {
  mockFetch.mockResolvedValue({ ok: true, status: 200, json: silent });
  const seen = watch(confirmClaim('c1', 'agree'));
  await jest.advanceTimersByTimeAsync(10_500);
  expect(seen.answer).toMatchObject({ ok: false, unconfirmed: true });
});

describe('the same correction again', () => {
  it('goes out with its first key until the server has confirmed it, and then counts as a new one', async () => {
    mockFetch.mockImplementationOnce(silent);
    const lost = watch(correctClaim('c9', busy));
    await jest.advanceTimersByTimeAsync(10_500);
    expect(lost.answer).toMatchObject({ ok: false, unconfirmed: true });
    mockFetch.mockResolvedValueOnce(respond(401, { error: 'unauthenticated' })); // says nothing about the first one
    await correctClaim('c9', busy);
    mockFetch.mockResolvedValueOnce(respond(200, { observation: { id: 'o1' }, deduped: true }));
    expect(await correctClaim('c9', busy)).toMatchObject({ ok: true, deduped: true });
    mockFetch.mockResolvedValueOnce(respond(201, { observation: { id: 'o2' } }));
    await correctClaim('c9', busy);
    const [first, second, third, later] = keys();
    expect(first).toMatch(/^corr-/);
    expect([second, third]).toEqual([first, first]);
    expect(later).not.toBe(first);
  });

  it('after another one in between it is a new one: the server would give back the first and keep the other as the newest', async () => {
    const quiet = { ...busy, value: { level: 'quiet' } };
    mockFetch.mockRejectedValueOnce(new TypeError('Network request failed')); // stored, and the answer was lost
    await correctClaim('c12', busy);
    mockFetch.mockResolvedValueOnce(respond(201, { observation: { id: 'o2' } }));
    await correctClaim('c12', quiet);
    mockFetch.mockResolvedValueOnce(respond(201, { observation: { id: 'o3' } }));
    await correctClaim('c12', busy);
    expect(new Set(keys()).size).toBe(3);
  });

  it('much later it is a new report, not the one of that time', async () => {
    mockFetch.mockRejectedValue(new TypeError('Network request failed'));
    await correctClaim('c13', busy);
    jest.setSystemTime(Date.now() + 9 * 60_000);
    await correctClaim('c13', busy);
    jest.setSystemTime(Date.now() + 2 * 60_000);
    await correctClaim('c13', busy);
    const [first, soon, later] = keys();
    expect(soon).toBe(first);
    expect(later).not.toBe(first);
  });

  it('is not confused with another answer, another report or another account', async () => {
    mockFetch.mockRejectedValue(new TypeError('Network request failed'));
    await correctClaim('c10', busy);
    await correctClaim('c10', { ...busy, value: { level: 'quiet' } });
    await correctClaim('c11', busy);
    setDiscoveryViewerFromSession('bob');
    await correctClaim('c10', busy);
    expect(new Set(keys()).size).toBe(4);
  });
});
