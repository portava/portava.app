import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Platform } from 'react-native';
import { moveAccessibilityFocusTo } from '../../platform/input-assistance/components/a11yFocus.ts';
import { UserOverflowMenu } from '../interaction/UserOverflowMenu.tsx';
import { CrewMemberCard } from '../../features/trips/crew/CrewMemberCard.tsx';
import { setDiscoveryViewerFromSession, _resetDiscoveryViewerScopeForTests } from '../../services/discoveryViewerScope.ts';

const mockModal = jest.fn();
type MockShown = { shown: boolean; props: any };
const mockMounted = new Set<MockShown>();
// NOTE: iOS delivers this event after native animation, outside the renderer.
jest.mock('react-native', () => {
  const rn = jest.requireActual('react-native');
  const React = jest.requireActual('react');
  // One component identity, so a render does not look like a remount.
  const Modal = (props: any) => {
    mockModal(props);
    const entry = React.useRef({ shown: false }).current;
    entry.props = props;
    if (props.visible) entry.shown = true;
    React.useEffect(() => { mockMounted.add(entry); return () => { mockMounted.delete(entry); }; }, [entry]);
    return props.visible ? React.createElement(rn.View, null, props.children) : null;
  };
  return new Proxy(rn, { get: (target, property, receiver) =>
    property === 'Modal' ? Modal : Reflect.get(target, property, receiver) });
});
// NOTE: replace only the native focus bridge.
jest.mock('../../platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../platform/input-assistance/components/a11yFocus.ts'),
  moveAccessibilityFocusTo: jest.fn(() => true),
}));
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
// A confirmed block is announced after its row has gone. Keep that timer inside its own test.
afterEach(async () => { await cleanup(); jest.clearAllTimers(); jest.useRealTimers(); });
beforeEach(() => {
  jest.useFakeTimers();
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

describe.each(['ios', 'android'] as const)('focus return on %s', os => {
  const native = Platform.OS;
  const focus = moveAccessibilityFocusTo as jest.Mock;
  beforeEach(() => { Platform.OS = os; focus.mockClear(); });
  afterEach(async () => { await cleanup(); Platform.OS = native; });

  // UIKit reports a dismissal only to a modal that is still mounted.
  const settle = () => act(async () => {
    if (os !== 'ios') return;
    for (const entry of [...mockMounted]) {
      if (!entry.shown || entry.props.visible) continue;
      entry.shown = false;
      entry.props.onDismiss?.();
    }
  });
  const open = async () => { await fireEvent.press(button('More options for Mai')); };
  const openSheet = async (action: string) => { await open(); await fireEvent.press(button(action)); await settle(); };
  const shownModal = () => [...mockMounted].find(entry => entry.props.visible)!;
  const exits: [string, () => Promise<unknown>][] = [
    ['Cancel', async () => fireEvent.press(button('Cancel'))],
    ['the backdrop', async () => fireEvent.press(screen.getByRole('header').parent!.parent!)],
    ['system back', () => act(async () => { shownModal().props.onRequestClose(); })],
    ['screen reader escape', async () => fireEvent(screen.getByRole('header'), 'accessibilityEscape')],
  ];
  const expectReturned = async () => {
    expect(screen.queryByRole('header')).toBeNull();
    // iOS must wait for UIKit, or the focus request is lost under the closing modal.
    if (os === 'ios') expect(focus).not.toHaveBeenCalled();
    await settle();
    await settle();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus.mock.calls[0][0].props.accessibilityLabel).toBe('More options for Mai');
  };

  it.each(exits)('returns to the opener once when the menu closes by %s', async (_name, exit) => {
    await render(<UserOverflowMenu userId="mai" displayName="Mai" />);
    await open();
    await exit();
    await expectReturned();
  });

  describe.each(['Mute', 'Restrict', 'Report', 'Block'])('%s sheet', action => {
    it('takes focus from the menu', async () => {
      await render(<UserOverflowMenu userId="mai" displayName="Mai" />);
      await openSheet(action);
      expect(screen.getByRole('header')).toBeTruthy();
      expect(focus).not.toHaveBeenCalled();
    });

    // iOS puts focus back on the opener when the first menu closes, behind the new sheet.
    it('moves focus to its title once it is on screen', async () => {
      await render(<UserOverflowMenu userId="mai" displayName="Mai" />);
      await openSheet(action);
      await act(async () => { shownModal().props.onShow?.(); });
      expect(focus).toHaveBeenCalledTimes(1);
      expect(focus.mock.calls[0][0].props.accessibilityRole).toBe('header');
    });

    it.each(exits)('returns to the opener once when closed by %s', async (_name, exit) => {
      await render(<UserOverflowMenu userId="mai" displayName="Mai" />);
      await openSheet(action);
      await exit();
      await expectReturned();
    });
  });

  const announce = AccessibilityInfo.announceForAccessibilityWithOptions as jest.Mock;
  const results: [string, boolean, string][] = [
    ['Mute', false, 'Mai muted'], ['Unmute', true, 'Mai unmuted'],
    ['Restrict', false, 'Mai restricted'], ['Unrestrict', true, 'Mai unrestricted'],
    ['Report', false, 'Report sent'],
  ];
  const submit = async (action: string) => {
    if (action === 'Report') await fireEvent.press(button('Spam'));
    await fireEvent.press(button(action === 'Report' ? 'Submit report' : action));
  };

  it.each(results)('returns to the opener and then announces a confirmed %s', async (action, on, said) => {
    announce.mockClear();
    await render(<UserOverflowMenu userId="mai" displayName="Mai" isMuted={on} isRestricted={on} />);
    await openSheet(action);
    await submit(action);
    await expectReturned();
    // iOS lands the focus move about 0.8 s later and cuts off earlier speech.
    await act(async () => { jest.advanceTimersByTime(900); });
    expect(announce).not.toHaveBeenCalled();
    await act(async () => { jest.advanceTimersByTime(1000); });
    expect(announce.mock.calls).toEqual([[said, { queue: true }]]);
    expect(announce.mock.invocationCallOrder[0]).toBeGreaterThan(focus.mock.invocationCallOrder[0]);
  });

  it('announces a result that arrives after the sheet was closed without moving focus again', async () => {
    announce.mockClear();
    let finish!: (result: { ok: true }) => void;
    mockMute.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await render(<UserOverflowMenu userId="mai" displayName="Mai" />);
    await openSheet('Mute');
    await act(async () => { void fireEvent.press(button('Mute')); });
    await fireEvent.press(button('Close'));
    await expectReturned();
    await act(async () => { finish({ ok: true }); });
    await settle();
    expect(announce.mock.calls).toEqual([['Mai muted', { queue: true }]]);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('keeps focus in the sheet and reports a refused change', async () => {
    announce.mockClear();
    mockMute.mockResolvedValueOnce({ ok: false });
    await render(<UserOverflowMenu userId="mai" displayName="Mai" />);
    await openSheet('Mute');
    await submit('Mute');
    await settle();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(focus).not.toHaveBeenCalled();
    // Android reads the alert through its live region. iOS has no live regions.
    expect(announce).toHaveBeenCalledTimes(os === 'ios' ? 1 : 0);
  });

  it('returns again after the menu is reopened', async () => {
    await render(<UserOverflowMenu userId="mai" displayName="Mai" />);
    await open();
    await fireEvent.press(button('Cancel'));
    await expectReturned();
    focus.mockClear();
    await openSheet('Block');
    await fireEvent.press(button('Cancel'));
    await expectReturned();
  });

  it('does not focus a row that was recycled while closing', async () => {
    const ui = await render(<UserOverflowMenu userId="mai" displayName="Mai" />);
    await openSheet('Block');
    await ui.rerender(<UserOverflowMenu userId="new" displayName="New" />);
    await settle();
    expect(focus).not.toHaveBeenCalled();
  });
});

it('leaves focus to the sheet when Cancel is tapped while iOS is still closing the menu', async () => {
  const focus = moveAccessibilityFocusTo as jest.Mock;
  focus.mockClear();
  await render(<UserOverflowMenu userId="mai" displayName="Mai" />);
  await fireEvent.press(button('More options for Mai'));
  const cancel = [...mockMounted].find(entry => entry.props.visible)!.props.onRequestClose;
  await fireEvent.press(button('Block'));
  await act(async () => { cancel(); });
  const menu = [...mockMounted].find(entry => entry.shown)!;
  await act(async () => { menu.props.onDismiss(); });
  expect(screen.getByRole('header', { name: 'Block Mai?' })).toBeTruthy();
  expect(focus).not.toHaveBeenCalled();
});
