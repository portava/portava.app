import { submitReviewedShare } from '../safeReturnShareReceipt.ts';
import { fetchOwnedApi } from '../ownedApiRequest.ts';
import { getSecure, setSecure, deleteSecure } from '../../lib/secureStore.ts';

// NOTE: intentionally exhaustive — no native storage or network in this suite.
jest.mock('../../lib/secureStore.ts', () => ({ getSecure: jest.fn(), setSecure: jest.fn(), deleteSecure: jest.fn() }));
// NOTE: intentionally exhaustive — we exercise the caller's response handling.
jest.mock('../ownedApiRequest.ts', () => ({ fetchOwnedApi: jest.fn() }));
const stored = new Map<string, string>();
const send = jest.mocked(fetchOwnedApi);
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const owner = { ownerId: id(1), sessionId: id(2), isCurrent: jest.fn(() => true), invalidate: jest.fn() };
const review = { recipientContactId: id(3), reviewedRecipientUserId: id(4) };
const run = () => submitReviewedShare(id(5), review, { owner });
const payload = (index: number) => (send.mock.calls[index]![1]!.body as {reviewedShare: {requestId: string}}).reviewedShare;
function answer(requestId: string, replayed: boolean) {
  return { status: replayed ? 200 : 201, ok: true, json: async () => ({ ok: true, requestId, replayed,
    recipientNotified: replayed ? null : true,
    share: { id: id(6), sessionId: id(5), recipientContactId: id(3), recipientUserId: id(4),
      status: 'active', expiresAt: '2026-12-23T12:00:00Z' } }) };
}
beforeEach(() => {
  stored.clear();
  jest.resetAllMocks();
  owner.isCurrent.mockReturnValue(true);
  jest.mocked(getSecure).mockImplementation(async key => stored.get(key) ?? null);
  jest.mocked(setSecure).mockImplementation(async (key, value) => { stored.set(key, value); });
  jest.mocked(deleteSecure).mockImplementation(async key => { stored.delete(key); });
});
it('persists before dispatch, retries only on selection and rotates after a confirmed receipt', async () => {
  send.mockRejectedValueOnce(new Error('lost'));
  expect(await run()).toMatchObject({ ok: false });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![1]!.body).not.toHaveProperty('recipientContactId');
  expect(payload(0)).toMatchObject({ recoverOnly: false });
  const first = payload(0).requestId;
  expect([...stored.values()][0]).toContain(first);
  send.mockResolvedValueOnce(answer(first, true));
  expect(await run()).toMatchObject({ ok: true, replayed: true, recipientNotified: null });
  expect(payload(1)).toMatchObject({ requestId: first, recoverOnly: true });
  expect(stored.size).toBe(0);
  send.mockImplementationOnce(async () => answer(payload(2).requestId, false));
  expect(await run()).toMatchObject({ ok: true, replayed: false });
  expect(payload(2).requestId).not.toBe(first);
});
it('recovers from stored state alone after a restart', async () => {
  stored.set(`safeReturn.start.${owner.ownerId}.${id(5)}.${id(3)}`, JSON.stringify({ requestId: id(7), terms: JSON.stringify([id(4), 60]) }));
  send.mockResolvedValueOnce(answer(id(7), true));
  expect(await run()).toMatchObject({ ok: true, replayed: true });
  expect(payload(0)).toMatchObject({ requestId: id(7), recoverOnly: true });
  expect(setSecure).not.toHaveBeenCalled();
});
it('cannot send if storage fails, silently discards the ID or ownership changes', async () => {
  jest.mocked(getSecure).mockRejectedValueOnce(new Error('offline'));
  expect((await run()).ok).toBe(false);
  jest.mocked(setSecure).mockResolvedValueOnce(undefined);
  expect((await run()).ok).toBe(false);
  owner.isCurrent.mockReturnValueOnce(true).mockReturnValue(false);
  expect((await run()).ok).toBe(false);
  expect(send).not.toHaveBeenCalled();
});
it('does not accept a mismatched receipt or reuse the request for a changed recipient', async () => {
  send.mockResolvedValueOnce(answer(id(8), true));
  expect((await run()).ok).toBe(false);
  expect(stored.size).toBe(1);
  expect(await submitReviewedShare(id(5), { ...review, reviewedRecipientUserId: null }, { owner }))
    .toMatchObject({ error: 'recipient_changed' });
  expect(send).toHaveBeenCalledTimes(1);
});
it('coalesces competing screens and retires an ended receipt', async () => {
  send.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: 'conflict' }) });
  const outcomes = await Promise.all([run(), run()]);
  expect(outcomes.every(o => !o.ok)).toBe(true);
  expect(stored.size).toBe(0);
  expect(send).toHaveBeenCalledTimes(1);
});

it('never accepts a fresh grant on recovery or retries a missing receipt as a new start', async () => {
  send.mockRejectedValueOnce(new Error('lost'));
  await run();
  const requestId = payload(0).requestId;
  send.mockResolvedValueOnce(answer(requestId, false));
  expect(await run()).toMatchObject({ ok: false });
  expect(stored.size).toBe(1);
  send.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: 'conflict' }) });
  expect(await run()).toMatchObject({ error: 'share_changed' });
  expect(send).toHaveBeenCalledTimes(3);
  for (const i of [1, 2]) expect(payload(i)).toMatchObject({ requestId, recoverOnly: true });
  expect(stored.size).toBe(0);
});
