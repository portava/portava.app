/** Admin recovery and explicit irreversible deletion through canonical commands. */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentional stub — expo-router's real module needs a navigator.
jest.mock('expo-router', () => ({
  useFocusEffect: (fn: () => void) => require('react').useEffect(fn, [fn]),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
}));

// NOTE: the real admin gate and request services run against an observed synthetic session.
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));
jest.mock('../../../src/services/apiToken.ts', () => ({
  ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: () => mockToken(),
}));
jest.mock('../../../src/context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../../src/context/SessionContext.tsx'), useSession: () => mockContext,
}));

let mockWorkerOn = false;
// NOTE: intentional stub — the real provider fetches flags from the server.
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: (k: string) => k === 'account_deletion_worker_enabled' && mockWorkerOn }),
}));

jest.mock('../../../src/services/adminConsole', () => ({
  ...jest.requireActual('../../../src/services/adminConsole'),
  listDeletionRequests: jest.fn(),
  executeDeletionRequest: jest.fn(),
  recoverDeletionRequest: jest.fn(),
  reconcileDeletionRequest: jest.fn(),
}));

jest.mock('../../../src/services/adminDeletionReceipts.ts', () => ({
  ...jest.requireActual('../../../src/services/adminDeletionReceipts.ts'), listDeletionReceipts: jest.fn(),
}));

import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { listDeletionReceipts } from '../../../src/services/adminDeletionReceipts.ts';
import {
  disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken,
  emitObservedAuthEvent, observedOwnerSession,
} from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import * as svc from '../../../src/services/adminConsole';
import AdminDeletionRequestsScreen from '../deletion-requests';

const m = svc as jest.Mocked<typeof svc>;
const receipts = listDeletionReceipts as jest.MockedFunction<typeof listDeletionReceipts>;

const REQ = {
  id: 'u-del', user_id: 'u-del', status: 'pending',
  requested_at: '2026-10-01T00:00:00Z', scheduled_at: null,
  recovery_generation: '11111111-1111-4111-8111-111111111111', recovery_verified: true, execution_started_at: null,
};

const operator = { isAuthed: true, roleLoaded: true, loading: false, role: 'admin', userId: 'operator-A' };
let mockContext = operator;
const mockToken = async () => observedOwnerAccessToken(operator.userId, 'initial');
const session = expect.objectContaining({ owner: expect.objectContaining({ownerId: operator.userId}), isCurrent: expect.any(Function) });
let alertSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  receipts.mockResolvedValue({ ok: true, data: { rows: [], more: false } });
  mockContext = operator;
  setDiscoveryViewerFromSession(operator.userId);
  seedObservedOwnerSession(operator.userId, 'initial');
  mockWorkerOn = false;
  // Press the destructive button of whatever confirm is shown.
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
    buttons?.find((b) => b.style === 'destructive')?.onPress?.();
  });
});
afterEach(async () => {
  await cleanup();
  alertSpy.mockRestore();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

describe('Account deletions', () => {
  it('a failed read is an error, not "no accounts waiting"', async () => {
    m.listDeletionRequests.mockResolvedValue({ ok: false, error: 'HTTP 503' });
    await render(<AdminDeletionRequestsScreen />);
    await screen.findByTestId('deletions-error');
    expect(screen.queryByTestId('deletions-empty')).toBeNull();
  });

  it('states the owner and admin recovery rules even if the old worker flag is on', async () => {
    mockWorkerOn = true;
    m.listDeletionRequests.mockResolvedValue({ ok: true, data: [] });
    await render(<AdminDeletionRequestsScreen />); await screen.findByTestId('deletions-empty');
    expect(screen.getByText(/Users can recover their own profiles for 90 days/)).toBeTruthy();
    expect(screen.queryByText(/Automatic deletion is ON/)).toBeNull();
  });

  it('requires a reason, restores the selected generation, and removes the row only after success', async () => {
    m.listDeletionRequests.mockResolvedValue({ ok: true, data: [REQ] });
    m.recoverDeletionRequest.mockResolvedValue({ ok: true, data: { recovered: true, accountStatus: 'active' } });
    await render(<AdminDeletionRequestsScreen />);
    const recover = await screen.findByTestId('deletion-recover-u-del');
    await fireEvent.press(recover); expect(m.recoverDeletionRequest).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByTestId('deletion-reason-u-del'), 'Owner requested recovery');
    await fireEvent.press(recover); await screen.findByTestId('deletion-recovered');
    expect(m.recoverDeletionRequest).toHaveBeenCalledWith('u-del', REQ.recovery_generation, 'Owner requested recovery', session);
    expect(screen.queryByTestId('deletion-u-del')).toBeNull(); expect(m.executeDeletionRequest).not.toHaveBeenCalled();
  });

  it('failed recovery retains the row and explains the refusal', async () => {
    m.listDeletionRequests.mockResolvedValue({ ok: true, data: [REQ] });
    m.recoverDeletionRequest.mockResolvedValue({ ok: false, error: 'Permanent deletion has started' });
    await render(<AdminDeletionRequestsScreen />);
    await fireEvent.changeText(await screen.findByTestId('deletion-reason-u-del'), 'Owner requested recovery');
    await fireEvent.press(screen.getByTestId('deletion-recover-u-del'));
    await screen.findByText(/Action not completed: Permanent deletion has started/); expect(screen.getByTestId('deletion-u-del')).toBeTruthy();
  });

  it('says that permanent deletion is switched off, takes its button away and leaves recovery', async () => {
    m.recoverDeletionRequest.mockResolvedValue({ ok: true, data: { recovered: true, accountStatus: 'active' } });
    m.executeDeletionRequest.mockResolvedValue({ ok: false, error: 'Synthetic refusal' });
    for (const switchedOff of [undefined, true]) {
      m.listDeletionRequests.mockResolvedValue({ ok: true, data: [REQ, { ...REQ, id: 'u-two', user_id: 'u-two' }], switchedOff });
      const view = await render(<AdminDeletionRequestsScreen />);
      await fireEvent.changeText(await screen.findByTestId('deletion-reason-u-del'), 'Synthetic review');
      alertSpy.mockClear(); await fireEvent.press(screen.getByTestId('deletion-run-u-del'));
      if (!switchedOff) await screen.findByText(/Synthetic refusal/);
      expect(alertSpy).toHaveBeenCalledTimes(switchedOff ? 0 : 1);
      expect(screen.queryAllByText(/Permanent deletion is switched off on this server/)).toHaveLength(switchedOff ? 1 : 0);
      if (switchedOff) {
        await fireEvent.press(screen.getByTestId('deletion-recover-u-del')); await screen.findByTestId('deletion-recovered');
        expect(screen.getByTestId('deletion-switched-off')).toBeTruthy(); // It stays after a row has gone.
        await fireEvent.changeText(screen.getByTestId('deletion-reason-u-two'), 'Synthetic review');
        await fireEvent.press(screen.getByTestId('deletion-run-u-two')); expect(alertSpy).not.toHaveBeenCalled();
      }
      await view.unmount();
    }
    expect(m.executeDeletionRequest).toHaveBeenCalledTimes(1); // By the list that did not say so.
  });

  it('an executing or unverified deletion cannot be presented as recoverable', async () => {
    for (const row of [{ ...REQ, status: 'executing', execution_started_at: '2026-11-16T12:00:00Z' }, { ...REQ, recovery_verified: false }]) {
      m.listDeletionRequests.mockResolvedValue({ ok: true, data: [row] });
      const view = await render(<AdminDeletionRequestsScreen />);
      await fireEvent.changeText(await screen.findByTestId('deletion-reason-u-del'), 'Review recovery');
      await fireEvent.press(screen.getByTestId('deletion-recover-u-del')); expect(m.recoverDeletionRequest).not.toHaveBeenCalled();
      await view.unmount();
    }
  });

  it('runs a reviewed request only through the confirm, shows every step, and drops the row', async () => {
    m.listDeletionRequests.mockResolvedValue({ ok: true, data: [REQ] });
    m.executeDeletionRequest.mockResolvedValue({
      ok: true,
      data: {
        ok: true, userId: REQ.user_id, deletionRequestId: REQ.id, generation: REQ.recovery_generation,
        executedAt: '2026-10-02T00:00:00Z', stepCount: 2, steps: [
          { step: 'posts', ok: true, count: 3 },
          { step: 'auth_user', ok: true },
        ], warnings: [], marks: [], clean: true,
      },
    });
    await render(<AdminDeletionRequestsScreen />);
    expect(await screen.findByText(/Recoverable by an admin/)).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('deletion-reason-u-del'), 'Approved permanent deletion');
    await fireEvent.press(screen.getByTestId('deletion-run-u-del'));
    expect(alertSpy).toHaveBeenCalledTimes(1);
    await screen.findByTestId('deletion-result');
    expect(m.executeDeletionRequest).toHaveBeenCalledWith('u-del', REQ.recovery_generation, 'Approved permanent deletion', session);
    expect(m.executeDeletionRequest.mock.calls[0][3].reviewedRequestId).toBe(REQ.id);
    expect(screen.getByText('Permanent deletion verified.')).toBeTruthy();
    expect(screen.getByTestId('deletion-step-posts')).toBeTruthy();
    expect(screen.getByTestId('deletion-step-auth_user')).toBeTruthy();
    expect(screen.queryByTestId('deletion-u-del')).toBeNull();
  });

  it('cancelling the confirm deletes nothing', async () => {
    alertSpy.mockImplementation(() => {});
    m.listDeletionRequests.mockResolvedValue({ ok: true, data: [REQ] });
    await render(<AdminDeletionRequestsScreen />);
    await fireEvent.changeText(await screen.findByTestId('deletion-reason-u-del'), 'Approved permanent deletion');
    await fireEvent.press(screen.getByTestId('deletion-run-u-del'));
    expect(m.executeDeletionRequest).not.toHaveBeenCalled();
    expect(screen.getByTestId('deletion-u-del')).toBeTruthy();
  });

  it('a failed run keeps the row and says why', async () => {
    m.listDeletionRequests.mockResolvedValue({ ok: true, data: [REQ] });
    m.executeDeletionRequest.mockResolvedValue({ ok: false, error: 'Account deletion did not complete — auth_user: not found' });
    await render(<AdminDeletionRequestsScreen />);
    await fireEvent.changeText(await screen.findByTestId('deletion-reason-u-del'), 'Approved permanent deletion');
    await fireEvent.press(screen.getByTestId('deletion-run-u-del'));
    await screen.findByText(/Action not completed: Account deletion did not complete/);
    expect(screen.getByTestId('deletion-u-del')).toBeTruthy();
  });
  it.each([[false, /Action not completed: Two copies are unsettled/], [true, /Outcome unconfirmed.*Two copies are unsettled/]])('a failed run shows each of its warnings once (uncertain: %s)', async (uncertain, message) => {
    m.listDeletionRequests.mockResolvedValue({ ok: true, data: [REQ] });
    m.executeDeletionRequest.mockResolvedValue({ ok: false, uncertain, error: 'Two copies are unsettled', warnings: ['Ask the provider about ref-1', 'Media cleanup unconfirmed', 'Ask the provider about ref-1'] });
    await render(<AdminDeletionRequestsScreen />);
    await fireEvent.changeText(await screen.findByTestId('deletion-reason-u-del'), 'Approved permanent deletion');
    await fireEvent.press(screen.getByTestId('deletion-run-u-del'));
    await screen.findByText(message);
    expect(screen.getAllByText(/^Warning: /).map(node => [node.props.children].flat().join(''))).toEqual(['Warning: Ask the provider about ref-1', 'Warning: Media cleanup unconfirmed']);
  });
  it('keeps an uncertain outcome visible when the refreshed queue no longer has the request', async () => {
    m.listDeletionRequests.mockResolvedValueOnce({ ok: true, data: [REQ] }).mockResolvedValue({ ok: true, data: [] });
    m.executeDeletionRequest.mockResolvedValue({ ok: false, uncertain: true, error: 'Receipt could not be verified.' });
    await render(<AdminDeletionRequestsScreen />);
    await fireEvent.changeText(await screen.findByTestId('deletion-reason-u-del'), 'Approved permanent deletion');
    await fireEvent.press(screen.getByTestId('deletion-run-u-del'));
    await screen.findByTestId('deletions-empty');
    expect(screen.getByText(/Outcome unconfirmed.*Receipt could not be verified/)).toBeTruthy();
    expect(screen.queryByTestId('deletion-result')).toBeNull();
    expect(m.executeDeletionRequest).toHaveBeenCalledTimes(1);
    expect(m.listDeletionRequests).toHaveBeenCalledTimes(2);
  });
  it('checks a stable receipt after the user FK disappeared without dispatching another erase', async () => {
    const row = { ...REQ, id: 'receipt-1', deletion_request_id: 'receipt-1', user_id: null, status: 'executing', can_reconcile: true };
    m.listDeletionRequests.mockResolvedValue({ ok: true, data: [row] });
    m.reconcileDeletionRequest.mockResolvedValue({ ok: true, data: { completed: true, clean: true } });
    await render(<AdminDeletionRequestsScreen />);
    const check = await screen.findByTestId('deletion-reconcile-receipt-1');
    await fireEvent.press(check); expect(m.reconcileDeletionRequest).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByTestId('deletion-reason-receipt-1'),'Verify interrupted result');
    await fireEvent.press(screen.getByTestId('deletion-run-receipt-1')); await fireEvent.press(screen.getByTestId('deletion-recover-receipt-1'));
    await fireEvent.press(check); await screen.findByText('Permanent deletion was verified.');
    expect(m.reconcileDeletionRequest).toHaveBeenCalledWith('receipt-1',REQ.recovery_generation,'Verify interrupted result', session);
    expect(m.executeDeletionRequest).not.toHaveBeenCalled(); expect(m.recoverDeletionRequest).not.toHaveBeenCalled();
    expect(screen.queryByTestId('deletion-receipt-1')).toBeNull(); expect(alertSpy).not.toHaveBeenCalled();
  });
  it('never calls a deletion verified while something is open, and reads the list of those again', async () => {
    const receipt = { id: REQ.recovery_generation, generation: REQ.recovery_generation, completedAt: '2026-10-02T00:00:00Z', marks: ['storage-unconfirmed'], fileCount: 0, files: [] };
    const row = { ...REQ, id: 'receipt-1', deletion_request_id: 'receipt-1', user_id: null, status: 'executing', can_reconcile: true };
    for (const action of ['run', 'check'] as const) {
      receipts.mockReset().mockResolvedValueOnce({ ok: true, data: { rows: [], more: false } }).mockResolvedValue({ ok: true, data: { rows: [receipt], more: false } });
      m.listDeletionRequests.mockResolvedValue({ ok: true, data: [action === 'run' ? REQ : row] });
      m.executeDeletionRequest.mockResolvedValue({ ok: true, data: { ok: true, userId: REQ.user_id, deletionRequestId: REQ.id, generation: REQ.recovery_generation, stepCount: 0, executedAt: '2026-10-02T00:00:00Z', steps: [], warnings: [], marks: ['storage-unconfirmed'], clean: false } });
      m.reconcileDeletionRequest.mockResolvedValue({ ok: true, data: { completed: true, clean: false, marks: ['storage-unconfirmed'] } });
      const view = await render(<AdminDeletionRequestsScreen />), id = action === 'run' ? 'u-del' : 'receipt-1';
      await fireEvent.changeText(await screen.findByTestId('deletion-reason-' + id), 'Synthetic review');
      expect(screen.queryByTestId('deletion-receipts')).toBeNull();
      await fireEvent.press(screen.getByTestId((action === 'run' ? 'deletion-run-' : 'deletion-reconcile-') + id));
      await screen.findByText('The account is permanently deleted, but not everything was confirmed. Look under “Finished, still to check”.');
      await screen.findByTestId('receipt-' + receipt.id);
      expect(screen.queryByText(/verified\.$/)).toBeNull();
      expect(receipts).toHaveBeenCalledTimes(2);
      await view.unmount();
    }
  });
  it('sends nobody to a list that cannot name what is open', () => {
    const { leftOpenText } = jest.requireActual<typeof svc>('../../../src/services/adminConsole');
    for (const marks of [['outcomes-not-recorded', 'storage-unconfirmed'], ['storage-unconfirmed'], ['something-new']]) expect(leftOpenText(marks)).toBe('The account is permanently deleted, but not everything was confirmed. Look under “Finished, still to check”.');
    expect(leftOpenText(['outcomes-not-recorded'])).toMatch(/older version.*no list can show it/);
    for (const unread of [null, undefined, 'x']) expect(leftOpenText(unread)).toMatch(/could not be read\. Look under/);
  });
  it('shows the list of finished deletions even when nobody waits or the queue failed', async () => {
    receipts.mockResolvedValue({ ok: true, data: { rows: [{ id: REQ.recovery_generation, generation: REQ.recovery_generation, completedAt: '2026-10-02T00:00:00Z', marks: ['storage-unconfirmed'], fileCount: 0, files: [] }], more: false } });
    for (const queue of [{ ok: true as const, data: [] }, { ok: false as const, error: 'HTTP 503' }]) {
      m.listDeletionRequests.mockResolvedValue(queue);
      const view = await render(<AdminDeletionRequestsScreen />);
      await screen.findByTestId('deletion-receipts');
      await view.unmount();
    }
  });
  it('retains an unsettled receipt and does not offer another deletion', async () => {
    const row = { ...REQ, id: 'receipt-2', deletion_request_id: 'receipt-2', user_id: null, status: 'executing', can_reconcile: true };
    m.listDeletionRequests.mockResolvedValue({ ok: true, data: [row] });
    m.reconcileDeletionRequest.mockResolvedValue({ ok: false, error: 'Auth result remains unknown' });
    await render(<AdminDeletionRequestsScreen />);
    await fireEvent.changeText(await screen.findByTestId('deletion-reason-receipt-2'),'Verify result');
    await fireEvent.press(screen.getByTestId('deletion-reconcile-receipt-2'));
    await screen.findByText('Action not completed: Auth result remains unknown');
    expect(screen.getByTestId('deletion-receipt-2')).toBeTruthy(); expect(m.executeDeletionRequest).not.toHaveBeenCalled();
  });

});
describe('An attempt that never reported back', () => {
  const stuck = { ...REQ, id: 'stuck-1', deletion_request_id: 'stuck-1', status: 'executing', execution_started_at: '2026-10-01T01:00:00Z', can_reconcile: false, can_release: true };
  const after = { ...stuck, status: 'failed', can_release: false };
  async function press() {
    await render(<AdminDeletionRequestsScreen />);
    const button = await screen.findByTestId('deletion-release-stuck-1');
    await fireEvent.press(button); expect(m.reconcileDeletionRequest).not.toHaveBeenCalled(); // no reason yet
    await fireEvent.changeText(screen.getByTestId('deletion-reason-stuck-1'), 'The worker was stopped');
    await fireEvent.press(button);
  }
  it('is released with a reason, also while deletion is switched off, and stays in the queue as it now is', async () => {
    m.listDeletionRequests.mockResolvedValueOnce({ ok: true, data: [stuck], switchedOff: true }).mockResolvedValue({ ok: true, data: [after], switchedOff: true });
    m.reconcileDeletionRequest.mockResolvedValue({ ok: true, data: { released: true, alreadyReleased: false } });
    await press();
    // The attempt may have removed content before it stopped. Only the release itself deletes nothing.
    await screen.findByText('The interrupted attempt was released. The release deleted nothing, but the attempt may already have removed part of the account. Recovery stays closed. Permanent deletion needs a new review.');
    expect(m.reconcileDeletionRequest).toHaveBeenCalledWith('stuck-1', REQ.recovery_generation, 'The worker was stopped', session);
    expect(screen.getByText(/Permanent deletion incomplete/)).toBeTruthy(); expect(screen.queryByTestId('deletion-release-stuck-1')).toBeNull();
    expect(m.executeDeletionRequest).not.toHaveBeenCalled(); expect(alertSpy).not.toHaveBeenCalled(); expect(m.listDeletionRequests).toHaveBeenCalledTimes(2);
  });
  it('says why it is not released yet, and keeps the request', async () => {
    m.listDeletionRequests.mockResolvedValue({ ok: true, data: [stuck] });
    m.reconcileDeletionRequest.mockResolvedValue({ ok: false, error: 'This attempt began less than 15 minutes ago and may still be at work.' });
    await press(); await screen.findByText(/Action not completed: This attempt began less than 15 minutes ago/);
    expect(screen.getByTestId('deletion-stuck-1')).toBeTruthy();
  });
  it('has no such button on an older server', async () => {
    m.listDeletionRequests.mockResolvedValue({ ok: true, data: [{ ...stuck, can_release: undefined }] });
    await render(<AdminDeletionRequestsScreen />); await screen.findByTestId('deletion-stuck-1');
    expect(screen.queryByTestId('deletion-release-stuck-1')).toBeNull(); expect(screen.getByText(/Permanent deletion in progress/)).toBeTruthy();
  });
});
it('does not carry a private review reason to a new operator', async () => {
  m.listDeletionRequests.mockResolvedValue({ ok: true, data: [REQ] });
  const view = await render(<AdminDeletionRequestsScreen />);
  await fireEvent.changeText(await screen.findByTestId('deletion-reason-u-del'), 'Private synthetic reason');
  mockContext = {...operator, userId: 'operator-B'};
  await view.rerender(<AdminDeletionRequestsScreen />);
  expect(screen.queryByDisplayValue('Private synthetic reason')).toBeNull();
});

it('retires the pending confirmation when the reviewer changes', async () => {
  m.listDeletionRequests.mockResolvedValue({ ok: true, data: [REQ] });
  m.executeDeletionRequest.mockResolvedValue({ok:false,error:'Synthetic invocation only'});
  alertSpy.mockImplementation(() => undefined);
  const view = await render(<AdminDeletionRequestsScreen />);
  await fireEvent.changeText(await screen.findByTestId('deletion-reason-u-del'), 'Synthetic approval');
  await fireEvent.press(screen.getByTestId('deletion-run-u-del'));
  const confirm = alertSpy.mock.calls[0][2].find((b: {style?: string}) => b.style==='destructive').onPress;
  expect(confirm).toBeInstanceOf(Function);
  mockContext = {...operator, userId: 'operator-B'};
  await view.rerender(<AdminDeletionRequestsScreen />);
  await act(async () => {confirm();});
  expect(m.executeDeletionRequest).not.toHaveBeenCalled();
});

it('retires the existing review when access changes', async () => {
  m.listDeletionRequests.mockResolvedValue({ ok: true, data: [REQ] });
  const view = await render(<AdminDeletionRequestsScreen />);
  await screen.findByTestId('deletion-u-del');
  mockContext = {...operator, role: 'user'};
  await view.rerender(<AdminDeletionRequestsScreen />);
  expect(screen.queryByTestId('deletion-u-del')).toBeNull();
});

it.each(['refresh', 'edit reason', 'new session', 'double confirm'])('retires the reviewed action on %s', async event => {
  m.listDeletionRequests.mockResolvedValue({ ok: true, data: [REQ] });
  m.executeDeletionRequest.mockResolvedValue({ok:false,error:'Synthetic refusal'});
  alertSpy.mockImplementation(() => undefined);
  await render(<AdminDeletionRequestsScreen />);
  await fireEvent.changeText(await screen.findByTestId('deletion-reason-u-del'), 'Synthetic approval');
  await fireEvent.press(screen.getByTestId('deletion-run-u-del'));
  const confirm = alertSpy.mock.calls[0][2].find((b: {style?: string}) => b.style === 'destructive').onPress;
  if (event === 'refresh') {
    let parent = screen.getByTestId('deletion-u-del').parent;
    while (parent && !parent.props.refreshControl) parent = parent.parent;
    const refresh = parent?.props.refreshControl.props.onRefresh;
    expect(refresh).toBeInstanceOf(Function);
    await act(async () => { refresh(); });
    await screen.findByTestId('deletion-u-del');
  }
  if (event === 'edit reason') await fireEvent.changeText(screen.getByTestId('deletion-reason-u-del'), 'Reconsider');
  if (event === 'new session') await act(async () => { emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(operator.userId, 'second')); });
  await act(async () => { confirm(); confirm(); });
  expect(m.executeDeletionRequest).toHaveBeenCalledTimes(event === 'double confirm' ? 1 : 0);
});

it('ignores a recovery response after the role is withdrawn', async () => {
  m.listDeletionRequests.mockResolvedValue({ ok: true, data: [REQ] });
  let done!: () => void;
  m.recoverDeletionRequest.mockImplementation(() => new Promise(resolve => {
    done = () => resolve({ok: true, data: {recovered: true, accountStatus: 'active'}});
  }));
  const view = await render(<AdminDeletionRequestsScreen />);
  await fireEvent.changeText(await screen.findByTestId('deletion-reason-u-del'), 'Synthetic approval');
  await fireEvent.press(screen.getByTestId('deletion-recover-u-del'));
  expect(m.recoverDeletionRequest).toHaveBeenCalledTimes(1);
  mockContext = {...operator, role:'user'};
  await view.rerender(<AdminDeletionRequestsScreen />);
  await act(async () => { done(); });
  expect(screen.queryByTestId('deletion-recovered')).toBeNull();
  expect(screen.queryByTestId('deletion-u-del')).toBeNull();
});

describe('Read-only deletion evidence', () => {
  const base = process.env.EXPO_PUBLIC_API_BASE_URL;
  const originalFetch = global.fetch;
  const id = '22222222-2222-4222-8222-222222222222';
  const row = { ...REQ, id, deletion_request_id: id };
  const unknown = { meaning: 'unknown', value: null };
  const report = {
    requestId: id, generation: REQ.recovery_generation, phase: 'claimed_partly_erased',
    nextAction: 'hold_for_decision', decisionNeeded: 'Check the worker status.',
    reasons: ['held_report_evidence'], notChecked: ['trail_fares'], attempts: { failed: 0 },
    receipt: { deleted: { posts: { value: 0, meaning: 'total' }, media_assets: { value: 25, meaning: 'at_least' },
      media_events: unknown }, tombstoned: { posts: unknown } },
    evidence: { identity: 'unknown', identityVendor: null, mediaObjectsUnknown: null, erasureBegan: true },
  };
  const reply = (status: number, body: unknown) => ({ status, ok: status === 200, json: async () => body }) as Response;
  const request = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
  beforeEach(() => {
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://admin.test';
    global.fetch = request;
    request.mockReset();
    m.listDeletionRequests.mockResolvedValue({ ok: true, data: [row] });
  });
  afterEach(() => {
    global.fetch = originalFetch;
    if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
    else process.env.EXPO_PUBLIC_API_BASE_URL = base;
  });
  async function open() {
    const view = await render(<AdminDeletionRequestsScreen />);
    await fireEvent.press(await screen.findByTestId('deletion-report-' + id));
    return view;
  }
  it('reads the selected receipt and preserves zero, lower bounds, uncertainty and holds', async () => {
    request.mockResolvedValue(reply(200, report));
    await open();
    await screen.findByText('Deletion evidence · Read only');
    expect(request).toHaveBeenCalledWith('https://admin.test/api/admin/deletion-requests/' + id +
      '/reconciliation?generation=' + REQ.recovery_generation, expect.objectContaining({ method: 'GET', cache: 'no-store' }));
    for (const text of ['Posts deleted · 0', 'Media assets deleted · at least 25', 'Media events deleted · unknown',
      'Pause for an owner decision.', 'Review flags · held report evidence', 'Records not checked · trail fares']) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(request).toHaveBeenCalledTimes(1);
    expect(m.executeDeletionRequest).not.toHaveBeenCalled();
    expect(m.reconcileDeletionRequest).not.toHaveBeenCalled();
    expect(m.recoverDeletionRequest).not.toHaveBeenCalled();
  });
  it.each([403, 404, 409, 'generation', 'requestId'] as const)('clears the queue after %s', async fault => {
    request.mockResolvedValue(typeof fault === 'number' ? reply(fault, { message: 'private' })
      : reply(200, { ...report, [fault]: 'different' }));
    await open();
    await screen.findByTestId('deletions-error');
    expect(screen.queryByTestId('deletion-run-' + id)).toBeNull();
    expect(screen.queryByText(/private|Posts deleted/)).toBeNull();
  });
  it('withholds malformed counts and allows a fresh read', async () => {
    request.mockResolvedValueOnce(reply(200, { ...report, attempts: { failed: -1 } }))
      .mockResolvedValueOnce(reply(200, report));
    await open();
    await fireEvent.press(await screen.findByText('Retry evidence'));
    await screen.findByText('Posts deleted · 0');
  });
  it('discards a delayed reply after closing the panel', async () => {
    let finish!: (response: Response) => void;
    request.mockReturnValue(new Promise<Response>(resolve => { finish = resolve; }));
    await open();
    expect(request).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByTestId('deletion-report-' + id));
    await act(async () => { finish(reply(200, report)); });
    expect(screen.queryByText(/Posts deleted/)).toBeNull();
  });
});
