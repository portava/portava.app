/** Finished deletions that somebody still has to look at: the list, and closing one. */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: the real request services run against an observed synthetic session.
jest.mock('../../../lib/supabase.ts', () => require('../../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../../services/apiToken.ts'), freshToken: () => mockToken(),
}));

import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { DeletionReceipts } from '../DeletionReceipts.tsx';

const mockToken = async () => observedOwnerAccessToken('operator-A', 'initial');
const [FIRST, SECOND, GENERATION] = ['1', '2', '3'].map(n => `${n.repeat(8)}-1111-4111-8111-111111111111`);
const receipt = { id: FIRST, generation: GENERATION, completedAt: '2026-12-19T10:00:00Z', marks: ['storage-unconfirmed', 'generated-copy-unconfirmed', 'something-new'], fileCount: 3, files: [{ bucket: 'post-media', path: 'synthetic/1.jpg' }] };
const reply = (status: number, body: unknown) => ({ status, ok: status === 200, headers: { get: () => null }, json: async () => body }) as unknown as Response;
const request = jest.fn<Promise<Response>, [string, RequestInit?]>();
const base = process.env.EXPO_PUBLIC_API_BASE_URL, originalFetch = global.fetch;
let owner: MessagingOwnerRequest;
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://admin.test';
  global.fetch = request as unknown as typeof fetch;
  request.mockReset();
  setDiscoveryViewerFromSession('operator-A');
  seedObservedOwnerSession('operator-A', 'initial');
  owner = captureMessagingOwnerRequest()!;
});
afterEach(async () => {
  await cleanup();
  global.fetch = originalFetch;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base;
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});
const list = (...receipts: unknown[]) => request.mockResolvedValueOnce(reply(200, { receipts, more: false }));
const show = () => render(<DeletionReceipts owner={owner} version={0} />);
const closed = { ok: true, closed: true, alreadyClosed: false, deletionRequestId: FIRST, generation: GENERATION };

it('shows what was left open, also a mark this build does not know, and how many file names are missing', async () => {
  list(receipt); await show();
  await screen.findByTestId('receipt-' + FIRST);
  for (const text of ['Stored files: not all were confirmed removed', 'AI provider: it never confirmed that it deleted its copy of a draft', 'something new', 'post-media/synthetic/1.jpg', 'and 2 more file names']) expect(screen.getByText(text)).toBeTruthy();
  expect(request.mock.calls).toHaveLength(1);
  expect(request.mock.calls[0]).toEqual(['https://admin.test/api/admin/deletion-receipts', expect.objectContaining({ method: 'GET' })]);
});
it('shows nothing when nothing is open', async () => {
  list(); await show();
  await act(async () => {});
  expect(screen.toJSON()).toBeNull();
});
it('says so when the list failed or cannot be verified, and reads it again', async () => {
  for (const bad of [reply(503, { message: 'later' }), reply(200, {}), reply(200, { receipts: [receipt] }), ...[[{ ...receipt, marks: [] }], [receipt, receipt], [{ ...receipt, id: 'x' }], [{ ...receipt, fileCount: 0 }], [null]].map(receipts => reply(200, { receipts, more: false }))]) {
    request.mockResolvedValueOnce(bad); const view = await show();
    await screen.findByTestId('receipts-error'); expect(screen.queryByTestId('deletion-receipts')).toBeNull();
    list(receipt); await fireEvent.press(screen.getByText('Try again'));
    await screen.findByTestId('receipt-' + FIRST); await view.unmount();
  }
});
it('closes one receipt only with a reason, sends it once, and leaves the other in the list', async () => {
  list(receipt, { ...receipt, id: SECOND }); await show();
  const button = await screen.findByTestId('receipt-close-' + FIRST);
  await fireEvent.press(button);
  await fireEvent.changeText(screen.getByTestId('receipt-reason-' + FIRST), '  ab ');
  await fireEvent.press(button); expect(request).toHaveBeenCalledTimes(1);
  await fireEvent.changeText(screen.getByTestId('receipt-reason-' + FIRST), ' Looked in Storage ');
  let done!: (value: Response) => void; request.mockReturnValueOnce(new Promise(resolve => { done = resolve; }));
  await fireEvent.press(button); await fireEvent.press(button);
  await act(async () => { done(reply(200, closed)); });
  expect(screen.queryByTestId('receipt-' + FIRST)).toBeNull(); expect(screen.getByTestId('receipt-' + SECOND)).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
  const [url, init] = request.mock.calls[1];
  expect(url).toBe(`https://admin.test/api/admin/deletion-receipts/${FIRST}/close`);
  expect(JSON.parse(String(init!.body))).toEqual({ generation: GENERATION, reason: 'Looked in Storage', files: 1 });
});
it('says that a receipt is not closed only when the server refused', async () => {
  for (const [answer, message] of [[reply(409, { error: 'conflict', message: 'This deletion changed' }), /^Not closed: This deletion changed/], [reply(400, { error: 'invalid_payload', message: 'Enter what was checked' }), /^Not closed: Enter what/],
    [reply(503, { error: 'degraded_unavailable', message: 'Nothing was changed' }), /^Not closed: Nothing was changed/]] as const) {
    list(receipt); const view = await show();
    await fireEvent.changeText(await screen.findByTestId('receipt-reason-' + FIRST), 'Looked in Storage');
    request.mockResolvedValueOnce(answer); await fireEvent.press(screen.getByTestId('receipt-close-' + FIRST));
    await screen.findByText(message); expect(screen.getByTestId('receipt-' + FIRST)).toBeTruthy(); expect(screen.queryByText(/Outcome unconfirmed/)).toBeNull();
    await view.unmount();
  }
});
it('reads the list again when it is not known whether a receipt was closed, and never calls that not closed', async () => {
  const lost = () => request.mockRejectedValueOnce(new TypeError('Network request failed')), answers = (body: unknown, status = 200) => () => request.mockResolvedValueOnce(reply(status, body));
  for (const answer of [lost, answers({ error: 'db_error', message: 'Closing could not be confirmed' }, 500), answers({ ...closed, deletionRequestId: SECOND }), answers({ ...closed, generation: SECOND }), answers({ ok: true })]) {
    for (const after of [[receipt], []]) {
      list(receipt); const view = await show(), before = request.mock.calls.length;
      await fireEvent.changeText(await screen.findByTestId('receipt-reason-' + FIRST), 'Looked in Storage');
      answer(); list(...after); await fireEvent.press(screen.getByTestId('receipt-close-' + FIRST));
      await screen.findByText(new RegExp(`Outcome unconfirmed\\. Deletion receipt ${FIRST}`));
      expect(!!screen.queryByTestId('receipt-' + FIRST)).toBe(after.length === 1); expect(screen.queryByText(/Not closed/)).toBeNull();
      expect(request.mock.calls.length - before).toBe(2);
      await view.unmount();
    }
  }
});
it('says that more are waiting than the list holds', async () => {
  request.mockResolvedValueOnce(reply(200, { receipts: [receipt], more: true })); await show();
  await screen.findByText(/More finished deletions are waiting/);
});
it('drops a late list after a newer one, and shows nothing to the next person', async () => {
  let late!: (value: Response) => void; request.mockReturnValueOnce(new Promise(resolve => { late = resolve; }));
  const view = await show(); list({ ...receipt, id: SECOND });
  await view.rerender(<DeletionReceipts owner={owner} version={1} />);
  await screen.findByTestId('receipt-' + SECOND);
  await act(async () => { late(reply(200, { receipts: [receipt] })); });
  expect(screen.queryByTestId('receipt-' + FIRST)).toBeNull();
  await fireEvent.changeText(screen.getByTestId('receipt-reason-' + SECOND), 'Looked in Storage');
  seedObservedOwnerSession('operator-B', 'initial'); setDiscoveryViewerFromSession('operator-B');
  await fireEvent.press(screen.getByTestId('receipt-close-' + SECOND));
  expect(request).toHaveBeenCalledTimes(2);
});
