import { forgetShareStarts, submitReviewedShare } from '../safeReturnShareReceipt.ts';
import { cancelSession, confirmSafe, getSessionContacts, startLiveShare } from '../safeReturn.ts';
import { fetchOwnedApi, RequestNotSentError } from '../ownedApiRequest.ts';
import { getSecure, setSecure, deleteSecure } from '../../lib/secureStore.ts';

// NOTE: intentionally exhaustive — no native storage or network in this suite.
jest.mock('../../lib/secureStore.ts', () => ({ getSecure: jest.fn(), setSecure: jest.fn(), deleteSecure: jest.fn() }));
// Only the request is replaced: we exercise the caller's response handling.
jest.mock('../ownedApiRequest.ts', () => ({ ...jest.requireActual('../ownedApiRequest.ts'), fetchOwnedApi: jest.fn() }));
jest.mock('../../lib/supabase.ts', () => require('./observedAuthStub.ts'));
const stored = new Map<string, string>();
const send = jest.mocked(fetchOwnedApi);
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const owner = { ownerId: id(1), sessionId: id(2), isCurrent: jest.fn(() => true), invalidate: jest.fn() };
const review = { recipientContactId: id(3), reviewedRecipientUserId: id(4) };
const run = () => submitReviewedShare(id(5), review, { owner });
const payload = (index: number) => (send.mock.calls[index]![1]!.body as {reviewedShare: {requestId: string}}).reviewedShare;
const slot = `safeReturn.start.${owner.ownerId}`;
const conflict = (reason?: string) => ({ ok: false, status: 409, json: async () => ({ error: 'conflict', reason }) });
function answer(requestId: string, replayed: boolean, recipientNotified: boolean | null = replayed ? null : true) {
  return { status: replayed ? 200 : 201, ok: true, json: async () => ({ ok: true, requestId, replayed,
    recipientNotified,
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
  send.mockRejectedValueOnce(new Error('lost'));
  await run();
  const { requestId } = payload(0);
  jest.mocked(setSecure).mockClear();
  send.mockResolvedValueOnce(answer(requestId, true));
  await jest.isolateModulesAsync(async () => {
    const restarted = require('../safeReturnShareReceipt.ts') as typeof import('../safeReturnShareReceipt.ts');
    expect(restarted.submitReviewedShare).not.toBe(submitReviewedShare);
    expect(await restarted.submitReviewedShare(id(5), review, { owner })).toMatchObject({ ok: true, replayed: true });
  });
  expect(payload(1)).toMatchObject({ requestId, recoverOnly: true });
  expect(setSecure).not.toHaveBeenCalled();
});
it('cannot send if storage fails, silently discards the ID or ownership changes', async () => {
  jest.mocked(getSecure).mockRejectedValueOnce(new Error('offline'));
  expect((await run()).ok).toBe(false);
  jest.mocked(setSecure).mockResolvedValueOnce(undefined);
  expect((await run()).ok).toBe(false);
  expect(stored.size).toBe(0);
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

it.each([true, false, null])('a replay carries what the server says about the notice (%s)', async notified => {
  send.mockRejectedValueOnce(new Error('lost'));
  await run();
  send.mockResolvedValueOnce(answer(payload(0).requestId, true, notified));
  expect(await run()).toMatchObject({ ok: true, replayed: true, recipientNotified: notified });
});

it('an earlier share that is over for certain does not cost a second choice: a new request starts at once', async () => {
  send.mockRejectedValueOnce(new Error('lost'));
  await run();
  send.mockResolvedValueOnce(conflict('ended'));
  send.mockImplementationOnce(async () => answer(payload(2).requestId, false));
  expect(await run()).toMatchObject({ ok: true, replayed: false });
  expect(send).toHaveBeenCalledTimes(3);
  expect(payload(1)).toMatchObject({ requestId: payload(0).requestId, recoverOnly: true });
  expect(payload(2)).toMatchObject({ recoverOnly: false });
  expect(payload(2).requestId).not.toBe(payload(0).requestId);
  expect(stored.size).toBe(0);
});

it.each([
  ['contact_changed', 'recipient_changed'], ['not_started', 'not_started'], ['receipt_missing', 'share_changed'], [undefined, 'share_changed'],
])('a first request refused as %s is told as %s, and never sent again', async (reason, error) => {
  send.mockResolvedValueOnce(conflict(reason));
  expect(await run()).toEqual({ ok: false, error });
  expect(send).toHaveBeenCalledTimes(1);
  expect(stored.size).toBe(0);
});

it.each(['{', '[]', 'null', JSON.stringify({ sessionId: id(5), starts: { [id(3)]: { requestId: 'x', terms: 't', at: Date.now() } } })])(
  'a damaged record %s asks for a check once, and the next choice starts', async damaged => {
    stored.set(slot, damaged);
    expect(await run()).toEqual({ ok: false, error: 'share_changed' });
    expect(send).not.toHaveBeenCalled();
    send.mockImplementationOnce(async () => answer(payload(0).requestId, false));
    expect(await run()).toMatchObject({ ok: true });
  });

it('what certainly was not sent, or was refused before a share, is not told as possibly active', async () => {
  const notStarted = { ok: false, error: 'not_started' };
  jest.mocked(setSecure).mockRejectedValueOnce(new Error('locked'));
  expect(await run()).toEqual(notStarted);
  expect(send).not.toHaveBeenCalled();
  send.mockRejectedValueOnce(new RequestNotSentError('no sign-in'));
  expect(await run()).toEqual(notStarted);
  for (const status of [400, 401, 403, 404]) {
    send.mockResolvedValueOnce({ ok: false, status, json: async () => { throw new Error('not JSON'); } });
    expect(await run()).toEqual(notStarted);
  }
  expect(stored.size).toBe(0);
  send.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ error: 'degraded_unavailable' }) });
  expect(await run()).toEqual({ ok: false, error: 'start_unconfirmed' });
  expect(stored.size).toBe(1);
});

it('while an earlier request is unresolved, a retry that was not sent says so, and keeps it', async () => {
  send.mockRejectedValueOnce(new Error('lost'));
  await run();
  for (const lost of [() => jest.mocked(getSecure).mockRejectedValueOnce(new Error('locked')),
    () => send.mockRejectedValueOnce(new RequestNotSentError('offline')),
    () => send.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({}) })]) {
    lost();
    expect(await run()).toEqual({ ok: false, error: 'start_unconfirmed' });
  }
  send.mockImplementationOnce(async () => answer(payload(0).requestId, true, true));
  expect(await run()).toMatchObject({ ok: true, replayed: true });
});

it('a storage that cannot be read may hold an earlier request, so nothing is told as not started', async () => {
  jest.mocked(getSecure).mockRejectedValueOnce(new Error('locked'));
  expect(await run()).toEqual({ ok: false, error: 'start_unconfirmed' });
  expect(send).not.toHaveBeenCalled();
  expect(setSecure).not.toHaveBeenCalled();
});

it('a delete that fails does not take back a confirmed start', async () => {
  jest.mocked(deleteSecure).mockRejectedValue(new Error('locked'));
  send.mockImplementationOnce(async () => answer(payload(0).requestId, false));
  expect(await run()).toMatchObject({ ok: true });
});

it('one slot for the account, without the contact\'s account, and a new session replaces it', async () => {
  send.mockRejectedValue(new Error('lost'));
  await run();
  await submitReviewedShare(id(5), { recipientContactId: id(9), reviewedRecipientUserId: id(10) }, { owner });
  expect([...stored.keys()]).toEqual([slot]);
  expect(Object.keys(JSON.parse(stored.get(slot)!).starts)).toEqual([id(3), id(9)]);
  expect(stored.get(slot)).not.toMatch(new RegExp(`${id(4)}|${id(10)}`));
  await submitReviewedShare(id(11), review, { owner });
  expect(JSON.parse(stored.get(slot)!)).toMatchObject({ sessionId: id(11) });
  expect(Object.keys(JSON.parse(stored.get(slot)!).starts)).toEqual([id(3)]);
});

it('two contacts chosen together both keep their request', async () => {
  send.mockRejectedValue(new Error('lost'));
  await Promise.all([run(), submitReviewedShare(id(5), { ...review, recipientContactId: id(9) }, { owner })]);
  expect(Object.keys(JSON.parse(stored.get(slot)!).starts)).toEqual([id(3), id(9)]);
});

it('a request older than any share can last is not kept', async () => {
  send.mockRejectedValueOnce(new Error('lost'));
  await run();
  const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60 * 60 * 1000);
  try {
    send.mockImplementationOnce(async () => answer(payload(1).requestId, false));
    expect(await run()).toMatchObject({ ok: true, replayed: false });
    expect(payload(1)).toMatchObject({ recoverOnly: false });
    expect(stored.size).toBe(0);
  } finally { now.mockRestore(); }
});

it('a session that ends after the time limit still clears its slot', async () => {
  send.mockRejectedValueOnce(new Error('lost'));
  await run();
  const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60 * 60 * 1000);
  try {
    await forgetShareStarts(owner.ownerId, id(5));
    expect(stored.size).toBe(0);
  } finally { now.mockRestore(); }
});

it('sign-out and the end of the session clear the slot; another session and another account do not', async () => {
  const leave = async () => { send.mockRejectedValueOnce(new Error('lost')); await run(); expect(stored.size).toBe(1); };
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  await leave();
  await forgetShareStarts(id(12));
  await forgetShareStarts(owner.ownerId, id(13));
  expect(stored.size).toBe(1);
  await forgetShareStarts(owner.ownerId);
  expect(stored.size).toBe(0);
  const closed = (status: string) => ({ ok: true, status: 200, json: async () => ({ ok: true, session: { id: id(5), status, closedAt: '2026-12-23T12:00:00Z' } }) });
  await leave();
  send.mockResolvedValueOnce(closed('safe'));
  expect(await confirmSafe(id(5), { owner })).toMatchObject({ ok: true });
  await settle();
  expect(stored.size).toBe(0);
  await leave();
  send.mockResolvedValueOnce(closed('cancelled'));
  expect(await cancelSession(id(5), { owner })).toMatchObject({ ok: true });
  await settle();
  expect(stored.size).toBe(0);
});

describe('the server says whether it gives receipts', () => {
  const contact = { id: id(3), contactUserId: id(4), contactName: 'Ana', canReceiveLiveLocation: true };
  /** The contacts as the server lists them, then a start with the first one, as both screens do it. */
  async function start(offer: object) {
    send.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true, contacts: [contact], ...offer }) } as never);
    const [chosen] = (await getSessionContacts(id(5), { owner }))!;
    send.mockClear();
    return startLiveShare(id(5), { recipientContactId: chosen!.id, reviewedRecipientUserId: chosen!.contactUserId, durationMinutes: 45, receipt: chosen!.shareReceipts }, { owner });
  }

  it('it does: the request holds only the nested form, with its number', async () => {
    send.mockImplementation(async () => answer(payload(0).requestId, false));
    expect(await start({ shareReceipts: true })).toMatchObject({ ok: true, replayed: false });
    expect(send.mock.calls.map(c => c[1]!.body)).toEqual([{ reviewedShare: { ...review, durationMinutes: 45, requestId: expect.any(String), recoverOnly: false } }]);
  });

  it.each([{}, { shareReceipts: false }, { shareReceipts: 'yes' }])('it does not (%j), as an older one: the plain form goes out and nothing is stored', async offer => {
    send.mockResolvedValue(answer(id(7), false));
    expect(await start(offer)).toMatchObject({ ok: true });
    expect(send.mock.calls.map(c => c[1]!.body)).toEqual([{ ...review, durationMinutes: 45 }]);
    expect(setSecure).not.toHaveBeenCalled();
  });

  it.each([400, 409])('it did, and an older one answers the start (%s): nothing started, nothing is kept, and no plain form follows', async status => {
    send.mockResolvedValue({ ok: false, status, json: async () => status === 409 ? { error: 'conflict', reason: 'not_started' } : { error: 'invalid_payload' } } as never);
    expect(await start({ shareReceipts: true })).toEqual({ ok: false, error: 'not_started' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(stored.size).toBe(0);
  });

  it('a start without an end time is not confirmed', async () => {
    const endless = answer(id(7), false), body = await endless.json();
    send.mockResolvedValue({ ...endless, json: async () => ({ ...body, share: { ...body.share, expiresAt: null } }) } as never);
    expect(await start({})).toEqual({ ok: false, error: 'start_unconfirmed' });
  });
});
