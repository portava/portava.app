import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { CircleMemberRow } from '../CircleMemberRow.tsx';
import { blockUser } from '../../../services/blocks.ts';

jest.mock('../../../services/blocks.ts', () => ({ ...jest.requireActual('../../../services/blocks.ts'), blockUser: jest.fn() }));
jest.mock('../../../services/messaging.ts', () => ({ ...jest.requireActual('../../../services/messaging.ts'), openDirectThread: jest.fn() }));
jest.mock('../../../services/reports.ts', () => ({ ...jest.requireActual('../../../services/reports.ts'), reportContent: jest.fn() }));
jest.mock('../../ui/Avatar.tsx', () => ({ ...jest.requireActual('../../ui/Avatar.tsx'), Avatar: () => null }));
jest.mock('../../ui/VerifiedStamp.tsx', () => ({ ...jest.requireActual('../../ui/VerifiedStamp.tsx'), VerifiedStamp: () => null }));

afterEach(() => { jest.restoreAllMocks(); jest.clearAllMocks(); });

async function confirmBlock() {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<CircleMemberRow member={{
    userId: 'b', username: 'bea', displayName: 'Bea', avatarUrl: null, status: 'active',
    statusLabel: null, visibilityMode: 'city_only', freshnessLabel: 'now', lastUpdatedAt: null,
    approximateLabel: null, venueLabel: null, publicLat: null, publicLng: null, isStale: false,
    canMessage: false, canViewProfile: true, safetyActionsAllowed: true, presenceAbsent: false,
  }} />);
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
