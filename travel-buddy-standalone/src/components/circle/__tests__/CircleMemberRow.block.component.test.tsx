import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { CircleMemberRow } from '../CircleMemberRow.tsx';
import { blockUser } from '../../../services/blocks.ts';
import { openDirectThread } from '../../../services/messaging.ts';
import { reportContent } from '../../../services/reports.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

jest.mock('../../../services/blocks.ts', () => ({ ...jest.requireActual('../../../services/blocks.ts'), blockUser: jest.fn() }));
jest.mock('../../../services/messaging.ts', () => ({ ...jest.requireActual('../../../services/messaging.ts'), openDirectThread: jest.fn() }));
jest.mock('../../../services/reports.ts', () => ({ ...jest.requireActual('../../../services/reports.ts'), reportContent: jest.fn() }));
jest.mock('../../ui/Avatar.tsx', () => ({ ...jest.requireActual('../../ui/Avatar.tsx'), Avatar: () => null }));
jest.mock('../../ui/VerifiedStamp.tsx', () => ({ ...jest.requireActual('../../ui/VerifiedStamp.tsx'), VerifiedStamp: () => null }));

afterEach(() => { jest.restoreAllMocks(); jest.clearAllMocks(); });

async function mount(canMessage = false, status: string | null = 'active') {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<CircleMemberRow member={{
    userId: 'b', username: 'bea', displayName: 'Bea', avatarUrl: null, status,
    statusLabel: null, visibilityMode: 'city_only', freshnessLabel: 'now', lastUpdatedAt: null,
    approximateLabel: null, venueLabel: null, publicLat: null, publicLng: null, isStale: false,
    canMessage, canViewProfile: true, safetyActionsAllowed: true, presenceAbsent: false,
  }} />);
  return alert;
}

async function confirmBlock() {
  const alert = await mount();
  await fireEvent.press(screen.getByLabelText('More actions for Bea'));
  for (const index of [0, 1]) {
    const block = alert.mock.calls[index][2]?.find(button => button.text === 'Block');
    expect(block?.onPress).toBeDefined();
    await act(async () => { await block!.onPress!(); });
  }
  expect(blockUser).toHaveBeenCalledWith('b');
  return alert;
}

it.each(['refused', 'offline'])('keeps the row and explains an unconfirmed block (%s)', async outcome => {
  if (outcome === 'offline') jest.mocked(blockUser).mockRejectedValueOnce(new Error('offline'));
  else jest.mocked(blockUser).mockResolvedValueOnce({ ok: false, error: 'Not authenticated' });
  const alert = await confirmBlock();
  expect(screen.getByLabelText('More actions for Bea')).toBeTruthy();
  expect(alert).toHaveBeenLastCalledWith('Block not confirmed', expect.any(String));
});

it('hides the row after a confirmed block', async () => {
  jest.mocked(blockUser).mockResolvedValueOnce({ ok: true });
  await confirmBlock();
  expect(screen.queryByLabelText('More actions for Bea')).toBeNull();
});

it('a chat that could not be opened is explained in the words of the app, not of the server', async () => {
  jest.mocked(openDirectThread).mockResolvedValueOnce({ ok: false, data: null, errorKind: 'forbidden', reason: 'message_request_required', message: 'This user requires a message request first. Use POST /api/users/:userId/message-request.' });
  const alert = await mount(true);
  await fireEvent.press(screen.getByLabelText('Message Bea'));
  expect(alert.mock.calls.map((call) => call.slice(0, 2))).toEqual([['Cannot open chat', 'This person takes a message request before a new chat, so nothing was sent. You can send one from their profile. If you already have a chat with them, use that one.']]);
});

it('a report or a block that somebody else answers after signing in sends nothing', async () => {
  setDiscoveryViewerFromSession('me');
  const press = async (call: number, text: string) => {
    const button = alert.mock.calls[call]![2]!.find((choice) => choice.text === text)!;
    await act(async () => { await button.onPress!(); });
  };
  const alert = await mount();
  await fireEvent.press(screen.getByLabelText('More actions for Bea'));
  await press(0, 'Report'); await press(0, 'Block');
  setDiscoveryViewerFromSession('other');
  await press(1, 'Harassment'); await press(1, 'Spam'); await press(1, 'Something else'); await press(2, 'Block');
  await press(0, 'Report'); await press(0, 'Block');
  expect(reportContent).not.toHaveBeenCalled();
  expect(blockUser).not.toHaveBeenCalled();
  expect(alert).toHaveBeenCalledTimes(3);
  setDiscoveryViewerFromSession('me'); // CONTROL: the person who was asked can still answer
  jest.mocked(reportContent).mockResolvedValueOnce({ ok: true } as never);
  await press(1, 'Spam');
  expect(reportContent).toHaveBeenCalledTimes(1);
  setDiscoveryViewerFromSession(null);
});

it('somebody without a status is in the list, and is not called available', async () => {
  await mount();
  expect(screen.getByText('Available')).toBeTruthy();
  await screen.unmount();
  await mount(false, null);
  expect(screen.getByText('Bea')).toBeTruthy();
  expect(screen.queryByText('Available')).toBeNull();
});
