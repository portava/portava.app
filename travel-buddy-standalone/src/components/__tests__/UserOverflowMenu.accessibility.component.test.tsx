import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { UserOverflowMenu } from '../interaction/UserOverflowMenu.tsx';
import { CrewMemberCard } from '../../features/trips/crew/CrewMemberCard.tsx';
import { setDiscoveryViewerFromSession, _resetDiscoveryViewerScopeForTests } from '../../services/discoveryViewerScope.ts';

const mockModal = jest.fn();
// NOTE: iOS delivers this event after native animation, outside the renderer.
jest.mock('react-native', () => {
  const rn = jest.requireActual('react-native');
  return new Proxy(rn, { get(target, property, receiver) {
    if (property === 'Modal') return (props: any) => {
      mockModal(props);
      return props.visible ? require('react').createElement(target.View, null, props.children) : null;
    };
    return Reflect.get(target, property, receiver);
  } });
});
const mockBlock = jest.fn(), mockMute = jest.fn(), mockUnmute = jest.fn();
const mockRestrict = jest.fn(), mockUnrestrict = jest.fn(), mockReport = jest.fn();
const mockBlocked = new Set<string>();
// NOTE: substitute the account data and transport only. Render the actual hooks, launcher and sheets.
jest.mock('../../context/BlockedIdsContext.tsx', () => ({
  useBlockedIds: () => ({ blockedIds: mockBlocked, blockerIds: new Set(), addBlock: jest.fn(), isLoading: false }),
}));
// NOTE: intentionally exhaustive. These network writes use controlled results.
jest.mock('../../services/blocks.ts', () => ({ blockUser: (id: string) => mockBlock(id) }));
// NOTE: intentionally exhaustive. No account writes.
jest.mock('../../services/mutes.ts', () => ({
  muteUser: (id: string) => mockMute(id), unmuteUser: (id: string) => mockUnmute(id),
}));
// NOTE: intentionally exhaustive. No account writes.
jest.mock('../../services/restrict.ts', () => ({
  restrictUser: (id: string) => mockRestrict(id), unrestrictUser: (id: string) => mockUnrestrict(id),
}));
jest.mock('../../services/reports.ts', () => ({
  ...jest.requireActual('../../services/reports.ts'), submitReport: (input: unknown) => mockReport(input),
}));
// NOTE: avoid image hydration for the crew row.
jest.mock('../ui/Avatar.tsx', () => ({ Avatar: () => null }));

const button = (name: string) => screen.getByRole('button', { name });
async function choose(action: string) {
  await fireEvent.press(button('More options for Mai'));
  const dismiss = [...mockModal.mock.calls].reverse().find(([props]) => props.visible && props.animationType === 'fade')?.[0].onDismiss;
  await fireEvent.press(button(action));
  if (Platform.OS === 'ios') {
    expect(dismiss).toEqual(expect.any(Function));
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    await act(async () => { dismiss(); dismiss(); });
  }
}
beforeEach(() => {
  _resetDiscoveryViewerScopeForTests();
  setDiscoveryViewerFromSession('viewer');
  mockBlocked.clear();
  mockModal.mockClear();
  for (const op of [mockBlock, mockMute, mockUnmute, mockRestrict, mockUnrestrict, mockReport]) {
    op.mockReset().mockResolvedValue({ ok: true });
  }
});

it.each([
  ['Mute', mockMute], ['Unmute', mockUnmute], ['Restrict', mockRestrict],
  ['Unrestrict', mockUnrestrict], ['Block', mockBlock],
] as const)('exposes %s, allows cancel and requires separate confirmation', async (label, op) => {
  await render(<UserOverflowMenu userId="mai" displayName="Mai" isMuted={label === 'Unmute'} isRestricted={label === 'Unrestrict'} />);
  await choose(label);
  await fireEvent.press(button('Cancel'));
  expect(op).not.toHaveBeenCalled();
  await choose(label);
  await fireEvent.press(button(label));
  expect(op).toHaveBeenCalledTimes(1);
  expect(op).toHaveBeenCalledWith('mai');
});

it('does not submit details hidden by a reason change or a cancelled draft', async () => {
  const sent = jest.fn();
  await render(<UserOverflowMenu userId="mai" displayName="Mai" onReportSuccess={sent} />);
  await choose('Report');
  expect(button('Submit report')).toBeDisabled();
  await fireEvent.press(button('Something else'));
  expect(button('Something else').props.accessibilityState.selected).toBe(true);
  await fireEvent.changeText(screen.getByLabelText('Report details'), 'Private draft');
  await fireEvent.press(button('Cancel'));
  await choose('Report');
  expect(button('Submit report')).toBeDisabled();
  await fireEvent.press(button('Something else'));
  expect(screen.getByLabelText('Report details').props.value).toBe('');
  await fireEvent.changeText(screen.getByLabelText('Report details'), 'Also private');
  await fireEvent.press(button('Spam'));
  await fireEvent.press(button('Submit report'));
  expect(mockReport).toHaveBeenCalledWith({ targetUserId: 'mai', reason: 'spam', details: undefined });
  expect(sent).toHaveBeenCalledWith('mai');
});

it('keeps the report after failure and announces pending until a confirmed retry', async () => {
  const sent = jest.fn();
  let finish!: (result: { ok: true }) => void;
  mockReport.mockResolvedValueOnce({ ok: false, error: 'Offline' }).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render(<UserOverflowMenu userId="mai" displayName="Mai" onReportSuccess={sent} />);
  await choose('Report');
  await fireEvent.press(button('Something else'));
  await fireEvent.changeText(screen.getByLabelText('Report details'), '  details  ');
  await fireEvent.press(button('Submit report'));
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(button('Something else').props.accessibilityState.selected).toBe(true);
  await fireEvent.press(button('Submit report'));
  expect(button('Submit report').props.accessibilityState).toMatchObject({ disabled: true, busy: true });
  await fireEvent.press(button('Submit report'));
  expect(mockReport).toHaveBeenCalledTimes(2);
  expect(mockReport).toHaveBeenLastCalledWith({ targetUserId: 'mai', reason: 'other', details: 'details' });
  expect(sent).not.toHaveBeenCalled();
  await act(async () => { finish({ ok: true }); });
  expect(sent).toHaveBeenCalledTimes(1);
});

it.each(['viewer', 'subject'])('retires an open confirmation when the %s changes', async change => {
  const ui = await render(<UserOverflowMenu userId="mai" displayName="Mai" />);
  await choose('Block');
  if (change === 'viewer') await act(async () => { setDiscoveryViewerFromSession('other'); });
  else await ui.rerender(<UserOverflowMenu userId="new" displayName="New" />);
  expect(screen.queryByRole('button', { name: 'Block' })).toBeNull();
  expect(mockBlock).not.toHaveBeenCalled();
});

it('keeps the crew position label and the menu independently reachable, then hides a blocked row', async () => {
  const member = {userId:'mai',name:'Mai',handle:'mai',avatarUrl:null,statusLabel:'not_shared',areaLabel:null,
    planCheckInStatus:null,safeReturnActive:false,liveShareActive:false,liveShareExpiresAt:null,ghostMode:false,updatedAt:'2026-12-16T12:00:00Z'} as const;
  await render(<CrewMemberCard member={member} />);
  expect(screen.getByRole('link', {name:'Mai, Not sharing'})).toBeTruthy();
  expect(screen.getByTestId('crew-member-card-mai').props.accessible).not.toBe(true);
  await choose('Block');
  await fireEvent.press(button('Block'));
  expect(screen.queryByTestId('crew-member-card-mai')).toBeNull();
});

it('does not offer actions for a blocked person', async () => {
  mockBlocked.add('mai');
  await render(<UserOverflowMenu userId="mai" displayName="Mai" />);
  expect(screen.queryByRole('button')).toBeNull();
});

it.each([
  ['Block', mockBlock], ['Mute', mockMute], ['Restrict', mockRestrict],
] as const)('keeps %s pending, permits retry on failure and signals only a confirmed result', async (label, op) => {
  const success = jest.fn();
  let finish!: (result: { ok: boolean }) => void;
  op.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render(<UserOverflowMenu userId="mai" displayName="Mai" onBlockSuccess={success} onMuteSuccess={success} onRestrictSuccess={success} />);
  await choose(label);
  await act(async () => { void fireEvent.press(button(label)); });
  expect(button(label).props.accessibilityState).toMatchObject({ busy: true, disabled: true });
  await fireEvent.press(button(label));
  expect(op).toHaveBeenCalledTimes(1);
  expect(success).not.toHaveBeenCalled();
  await act(async () => { finish({ok:false}); });
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(success).not.toHaveBeenCalled();
  await fireEvent.press(button(label));
  expect(op).toHaveBeenCalledTimes(2);
  expect(success).toHaveBeenCalledTimes(1);
});
