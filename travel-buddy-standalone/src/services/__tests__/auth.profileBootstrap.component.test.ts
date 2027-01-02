import { ensureProfile } from '../auth.ts';

let mockOwner = 'one';
let mockEpoch = 0;
let mockObserved = true;
const mockReadToken = jest.fn(async () => 'fixture');
// NOTE: intentionally exhaustive — test only needs the owner's current session and a paused refresh.
jest.mock('../messagingOwnerRequest.ts', () => ({
  captureMessagingOwnerRequest: () => {
    if (!mockObserved) return null;
    const epoch = mockEpoch;
    return { ownerId: mockOwner, sessionId: String(epoch), isCurrent: () => epoch === mockEpoch };
  },
  messagingOwnerToken: async () => mockReadToken(),
}));
// NOTE: intentionally exhaustive — no network or native client in a bootstrap test.
jest.mock('../../lib/supabase.ts', () => ({ isSupabaseConfigured: true, supabase: {} }));
jest.mock('../apiToken.ts', () => ({
  ...jest.requireActual('../apiToken.ts'),
  freshToken: () => mockReadToken(),
  isCurrentSessionToken: async (id: string) => id === mockOwner,
}));

const before = process.env.EXPO_PUBLIC_API_BASE_URL;
const originalFetch = global.fetch;
const post = jest.fn(async () => new Response('{"ok":true}', { status: 200 }));
const recover = () => ensureProfile(mockOwner, 'fixture@example.invalid', {}, 'recovery');

beforeEach(() => {
  mockEpoch++;
  mockObserved = true;
  mockOwner = 'one';
  post.mockClear();
  mockReadToken.mockClear();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://bootstrap.invalid';
  global.fetch = post;
});
afterEach(() => {
  global.fetch = originalFetch;
  if (before === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = before;
  jest.restoreAllMocks();
});

it('joins defensive recovery during login and skips a remount only after acknowledgement', async () => {
  await Promise.all([ensureProfile('one', 'fixture@example.invalid'), recover()]);
  await recover();
  expect(post).toHaveBeenCalledTimes(1);
  await ensureProfile('one', 'fixture@example.invalid', { name: 'Chosen' });
  expect(post).toHaveBeenCalledTimes(2);
});

it('retains recovery after failure or an unconfirmed response, then expires the successful receipt', async () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(10000);
  post.mockResolvedValueOnce(new Response('{}', { status: 503 }));
  post.mockResolvedValueOnce(new Response('{}', { status: 200 }));
  await expect(ensureProfile('one', 'fixture@example.invalid')).rejects.toThrow('503');
  await recover();
  await recover();
  await recover();
  expect(post).toHaveBeenCalledTimes(3);
  now.mockReturnValue(15000);
  await recover();
  expect(post).toHaveBeenCalledTimes(4);
});

it('retries a failed in-flight login ensure from recovery', async () => {
  post.mockRejectedValueOnce(new Error('offline'));
  const first = ensureProfile('one', 'fixture@example.invalid');
  const second = recover();
  await expect(first).rejects.toThrow('offline');
  await second;
  expect(post).toHaveBeenCalledTimes(2);
});

it('separates a replacement login of the same person and a different account', async () => {
  await recover();
  mockEpoch++;
  await recover();
  mockEpoch++;
  mockOwner = 'two';
  await recover();
  await recover();
  expect(post).toHaveBeenCalledTimes(3);
});

it('rechecks the account without sharing work before the viewer observer is ready', async () => {
  mockObserved = false;
  await recover();
  await recover();
  await expect(ensureProfile('another', 'another@example.invalid')).rejects.toThrow('session changed');
  expect(post).toHaveBeenCalledTimes(2);
});

it('does not send outgoing profile details after a switch during refresh', async () => {
  let finish!: (token: string) => void;
  mockReadToken.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const outgoing = recover();
  mockEpoch++;
  mockOwner = 'two';
  await recover();
  finish('second-fixture');
  await expect(outgoing).rejects.toThrow('session changed');
  expect(post).toHaveBeenCalledTimes(1);
});
