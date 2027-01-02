import { submitModerationReport } from '../moderation.ts';
import { captureMessagingOwnerRequest, messagingOwnerToken } from '../messagingOwnerRequest.ts';
import { freshToken } from '../apiToken.ts';

// NOTE: exhaustive. A real Supabase client starts native auth and storage at import. Test only synthetic owner decisions and local HTTP replies.
jest.mock('../../lib/supabase.ts', () => ({ isSupabaseConfigured: true }));
jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: jest.fn() }));
jest.mock('../messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: jest.fn(),
  messagingOwnerToken: jest.fn(),
}));

const payload = { subjectType: 'place', subjectId: 'mock-place', category: 'closed' } as const;
const fakeFetch = jest.fn();
const reply = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300, status, json: async () => body,
});
const original = globalThis.fetch;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
let current = true;

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://example.invalid';
  globalThis.fetch = fakeFetch;
  fakeFetch.mockReset().mockResolvedValue(reply(201, { reportId: 'test-receipt' }));
  current = true;
  jest.mocked(captureMessagingOwnerRequest).mockReturnValue({
    ownerId: 'test-actor', sessionId: 'original', isCurrent: () => current, invalidate: jest.fn(),
  });
  jest.mocked(freshToken).mockResolvedValue('synthetic');
  jest.mocked(messagingOwnerToken).mockResolvedValue('synthetic');
});
afterEach(() => {
  globalThis.fetch = original;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

it.each(['dismiss', 'replace viewer'])('stops before dispatch if the app must %s during preparation', async change => {
  let open = true;
  let finish!: (value: string) => void;
  const wait = new Promise<string>(resolve => { finish = resolve; });
  jest.mocked(messagingOwnerToken).mockReturnValue(wait);
  jest.mocked(freshToken).mockReturnValue(wait);
  const pending = submitModerationReport(payload, () => open);
  if (change === 'dismiss') open = false;
  else current = false;
  finish('synthetic');
  expect((await pending).ok).toBe(false);
  expect(fakeFetch).not.toHaveBeenCalled();
});

it('does not dispatch without a current owner', async () => {
  jest.mocked(captureMessagingOwnerRequest).mockReturnValue(null);
  expect((await submitModerationReport(payload, () => true)).ok).toBe(false);
  expect(fakeFetch).not.toHaveBeenCalled();
});

it.each([200, 201])('accepts a %i receipt once and sends only the report itself', async status => {
  fakeFetch.mockResolvedValueOnce(reply(status, { reportId: 'test-receipt' }));
  expect(await submitModerationReport(payload, () => true)).toMatchObject({ ok: true, reportId: 'test-receipt' });
  expect(fakeFetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fakeFetch.mock.calls[0][1].body)).toEqual(payload);
});

it.each([{}, { reportId: ' ' }, { reportId: 17 }])('needs a report ID before showing success for %j', async body => {
  fakeFetch.mockResolvedValueOnce(reply(200, body));
  expect((await submitModerationReport(payload, () => true)).ok).toBe(false);
  expect(fakeFetch).toHaveBeenCalledTimes(1);
});

it('does not repeat a POST after an uncertain outcome', async () => {
  fakeFetch.mockRejectedValueOnce(new Error('offline'));
  expect((await submitModerationReport(payload, () => true)).ok).toBe(false);
  expect(fakeFetch).toHaveBeenCalledTimes(1);
});
