/**
 * Live Pulse card buttons do what their words say (Pulse buttons lab, 2026-12-17).
 *
 * The server names each button (primary_action / secondary_action .label) and
 * the card decides what a press does by the action's type. These cases press
 * each button whose old behaviour did not match its word and check what it
 * does now, with only synthetic items and mocked services.
 */
import React from 'react';
import { Alert, Share } from 'react-native';
import { render, fireEvent, screen, act } from '@testing-library/react-native';
import { router } from 'expo-router';
import { LivePulseCard } from '../LivePulseCard.tsx';
import type { LivePulseItem } from '../../services/livePulse.ts';
import { useRankOutcome } from '../../hooks/useRankOutcome.ts';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
// NOTE: intentional stub — record attribution without sending outcomes.
jest.mock('../../hooks/useRankOutcome.ts', () => ({
  useRankOutcome: jest.fn(() => ({ reportSave: jest.fn(), reportRsvp: jest.fn() })),
}));
jest.mock('../../services/events.ts', () => ({ ...jest.requireActual('../../services/events.ts'), shareEvent: jest.fn(), saveEvent: jest.fn(), unsaveEvent: jest.fn() }));
jest.mock('../../services/hiddenGems.ts', () => ({ ...jest.requireActual('../../services/hiddenGems.ts'), saveGem: jest.fn() }));
import { saveEvent, shareEvent, unsaveEvent } from '../../services/events.ts';
import { invalidateDiscoveryCaches } from '../../services/discoveryViewerScope.ts';
import { saveGem } from '../../services/hiddenGems.ts';

const base: LivePulseItem = {
  id: 'x', item_type: 'event', item_id: 'id-1', status_label: 'My Plan', title: 'Night market',
  subtitle: null, city: null, starts_at: null, ends_at: null, people_count: null,
  user_relationship: 'joined', primary_action: null, secondary_action: null,
  reason_labels: [], expires_at: null, is_joinable: false,
};
const item = (over: Partial<LivePulseItem>): LivePulseItem => ({ ...base, ...over });

let share: jest.SpyInstance;
let alert: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(saveGem).mockReset();
  share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as any);
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { share.mockRestore(); alert.mockRestore(); });

describe('Invite on an event you are going to', () => {
  const going = item({ id: 'event:ev-1', item_id: 'ev-1', primary_action: { type: 'navigate_event', label: 'View' },
    secondary_action: { type: 'share_event', label: 'Invite' } });

  it('opens the share sheet with the event\'s share link and stays on Pulse', async () => {
    jest.mocked(shareEvent).mockResolvedValue({ ok: true, data: { token: 'tok 1' } } as any);
    await render(<LivePulseCard item={going} />);
    await fireEvent.press(screen.getByText('Invite'));
    expect(shareEvent).toHaveBeenCalledWith('ev-1');
    expect(share).toHaveBeenCalledTimes(1);
    const sent = share.mock.calls[0][0];
    expect(sent.url).toMatch(/\/event\/ev-1\?share=tok%201$/);
    expect(sent.message).toContain('Night market');
    expect(sent.message).not.toContain('/event/'); // an iPhone sends the link beside the message, so it stands there once
    expect(router.push).not.toHaveBeenCalled();
  });

  it('still shares the event\'s own link for a guest and withholds it on an unknown failure', async () => {
    jest.mocked(shareEvent).mockResolvedValue({ ok: false, guestLink: true });
    await render(<LivePulseCard item={going} />);
    await fireEvent.press(screen.getByText('Invite'));
    expect(share.mock.calls[0][0].url).toMatch(/\/event\/ev-1$/);
    jest.mocked(shareEvent).mockRejectedValue(new Error('offline'));
    await fireEvent.press(screen.getByText('Invite'));
    expect(share).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith('Could not share', expect.any(String));
  });

  it.each(['new viewer', 'other item', 'unmount'])('retires a late invitation after %s', async change => {
    let finish!: (result: any) => void;
    jest.mocked(shareEvent).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const view = await render(<LivePulseCard item={going} />);
    await fireEvent.press(screen.getByText('Invite'));
    await fireEvent.press(screen.getByLabelText('Invite'));
    expect(shareEvent).toHaveBeenCalledTimes(1);
    if (change === 'new viewer') await act(async () => { invalidateDiscoveryCaches(); });
    if (change === 'other item') await view.rerender(<LivePulseCard item={{ ...going, item_id: 'ev-2' }} />);
    if (change === 'unmount') await view.unmount();
    await act(async () => { finish({ ok: true, data: { token: 'outdated' } }); });
    expect(share).not.toHaveBeenCalled();
  });

  it('View still opens the event', async () => {
    await render(<LivePulseCard item={going} />);
    await fireEvent.press(screen.getByText('View'));
    expect(router.push).toHaveBeenCalledWith('/event/ev-1');
    expect(share).not.toHaveBeenCalled();
  });
});

it('Invite on a trip you host opens that trip\'s Invite sheet, not the top of the trip', async () => {
  await render(<LivePulseCard item={item({ id: 'trip:t-1', item_type: 'trip', item_id: 't-1', user_relationship: 'host',
    primary_action: { type: 'navigate_trip', label: 'View plan' }, secondary_action: { type: 'invite_to_trip', label: 'Invite' } })} />);
  await fireEvent.press(screen.getByText('Invite'));
  expect(router.push).toHaveBeenCalledWith('/trip/t-1?focus=invite');
  await fireEvent.press(screen.getByText('View plan'));
  expect(router.push).toHaveBeenLastCalledWith('/plan/t-1');
});

describe('Buddy requests', () => {
  const traveler = item({ id: 'buddy_request:bk-1', item_type: 'buddy_request', item_id: 'bk-1', user_relationship: 'pending',
    title: 'Buddy Request Pending', primary_action: { type: 'navigate_buddy_booking', label: 'View Request' },
    secondary_action: { type: 'cancel_buddy_booking', label: 'Cancel' } });
  const buddy = { ...traveler, title: 'New Booking Request', primary_action: { type: 'navigate_buddy_booking', label: 'Respond' },
    secondary_action: { type: 'decline_buddy_booking', label: 'Decline' } };

  it('View Request opens the booking; Cancel opens its cancel confirmation and cancels nothing itself', async () => {
    await render(<LivePulseCard item={traveler} />);
    await fireEvent.press(screen.getByText('View Request'));
    expect(router.push).toHaveBeenLastCalledWith('/(rent-a-buddy)/booking/bk-1');
    await fireEvent.press(screen.getByText('Cancel'));
    expect(router.push).toHaveBeenLastCalledWith('/(rent-a-buddy)/booking/bk-1?intent=cancel');
  });

  it('Respond opens the buddy\'s requests, where Accept and Decline are; Decline opens that request\'s Decline sheet', async () => {
    await render(<LivePulseCard item={buddy} />);
    await fireEvent.press(screen.getByText('Respond'));
    expect(router.push).toHaveBeenLastCalledWith('/(rent-a-buddy)/buddy-dashboard/requests');
    await fireEvent.press(screen.getByText('Decline'));
    expect(router.push).toHaveBeenLastCalledWith('/(rent-a-buddy)/buddy-dashboard/requests?decline=bk-1');
  });
});

describe.each([
  ['a hidden gem', 'hidden_gem', 'Explore'],
  ['a Compass pick', 'compass', 'Explore'],
] as const)('Save on %s', (_name, type, primary) => {
  const gem = item({ id: `${type}:g-1`, item_type: type, item_id: 'g-1', title: 'Blue cave',
    primary_action: { type: 'navigate_gem', label: primary }, secondary_action: { type: 'save_gem', label: 'Save' } });

  it('restores the viewer bookmark after remount and honors a later removal', async () => {
    const view = await render(<LivePulseCard item={{ ...gem, user_relationship: 'saved' }} sessionId="batch-1" />);
    await fireEvent.press(screen.getByLabelText('Saved'));
    expect(saveGem).not.toHaveBeenCalled();
    await view.rerender(<LivePulseCard item={gem} sessionId="batch-2" />);
    expect(screen.getByLabelText('Save').props.accessibilityState.selected).toBe(false);
  });

  it('turns into Saved once the save is confirmed, and a second press saves nothing more', async () => {
    let finish!: (v: { alreadySaved: boolean }) => void;
    jest.mocked(saveGem).mockImplementation(() => new Promise((r) => { finish = r; }));
    const done = jest.fn();
    await render(<LivePulseCard item={gem} onActionDone={done} />);
    await fireEvent.press(screen.getByText('Save'));
    expect(screen.getByLabelText('Save').props.accessibilityState).toMatchObject({ busy: true });
    await fireEvent.press(screen.getByLabelText('Save'));
    expect(saveGem).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ alreadySaved: false }); });
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(screen.getByLabelText('Saved').props.accessibilityState).toMatchObject({ selected: true, disabled: true });
    await fireEvent.press(screen.getByText('Saved'));
    expect(saveGem).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();
  });

  it('ignores a late save when a different viewer receives the same item', async () => {
    const reportSave = jest.fn(), done = jest.fn();
    jest.mocked(useRankOutcome).mockReturnValue({ reportSave, reportRsvp: jest.fn() } as any);
    let finish!: (value: { alreadySaved: boolean }) => void;
    jest.mocked(saveGem).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await render(<LivePulseCard item={gem} onActionDone={done} />);
    await fireEvent.press(screen.getByText('Save'));
    await act(async () => { invalidateDiscoveryCaches(); finish({ alreadySaved: false }); });
    expect(screen.queryByText('Saved')).toBeNull();
    expect(reportSave).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });

  it('withholds success and attribution on a missing receipt and allows a retry', async () => {
    const reportSave = jest.fn(), dismiss = jest.fn();
    jest.mocked(useRankOutcome).mockReturnValue({ reportSave, reportRsvp: jest.fn() } as any);
    jest.mocked(saveGem).mockResolvedValueOnce({} as any).mockResolvedValueOnce({ alreadySaved: false });
    await render(<LivePulseCard item={{ ...gem, recommendationId:'g'.repeat(22) }}
      sessionId="ef032001-2111-4000-8000-000000000001" onDismiss={dismiss} />);
    await fireEvent.press(screen.getByText('Save'));
    expect(screen.queryByText('Saved')).toBeNull();
    expect(reportSave).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Could not save', expect.stringContaining('Try again'));
    await fireEvent.press(screen.getByText('Save'));
    expect(screen.getByText('Saved')).toBeTruthy();
    // The server excludes Compass from Live Pulse serve rows.
    expect(reportSave).toHaveBeenCalledTimes(type === 'hidden_gem' ? 1 : 0);
    if (type === 'hidden_gem') expect(reportSave).toHaveBeenCalledWith(gem.item_id, 'g'.repeat(22));
    await fireEvent.press(screen.getByRole('button', { name: 'Dismiss Blue cave' }));
    expect(dismiss).toHaveBeenCalledWith(gem.id);
  });

  it('says Could not save when the save fails, and stays Save', async () => {
    jest.mocked(saveGem).mockRejectedValue(new Error('500'));
    await render(<LivePulseCard item={gem} />);
    await fireEvent.press(screen.getByText('Save'));
    expect(alert).toHaveBeenCalledWith('Could not save', 'Could not confirm the save for Blue cave. Try again.');
    expect(screen.getByText('Save')).toBeTruthy();
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('shows Saved for a gem that was already saved, without counting a new save', async () => {
    const reportSave = jest.fn();
    jest.mocked(useRankOutcome).mockReturnValue({ reportSave, reportRsvp: jest.fn() } as any);
    jest.mocked(saveGem).mockResolvedValue({ alreadySaved: true });
    await render(<LivePulseCard item={gem} />);
    await fireEvent.press(screen.getByText('Save'));
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(reportSave).not.toHaveBeenCalled();
  });
});

it.each([
  ['save_event', saveEvent, 'Could not save this event'],
  ['unsave_event', unsaveEvent, 'Could not remove this event from your saves'],
] as const)('says so when %s is refused, and is quiet when it worked', async (type, service, title) => {
  jest.mocked(service).mockResolvedValueOnce({ ok: false, message: 'db_error' } as never).mockResolvedValueOnce({ ok: true, data: { ok: true } } as never);
  await render(<LivePulseCard item={item({ primary_action: { type, label: 'Do it' } })} />);
  await fireEvent.press(screen.getByText('Do it'));
  expect(alert.mock.calls.map(([said]) => said)).toEqual([title]);
  await fireEvent.press(screen.getByText('Do it'));
  expect(service).toHaveBeenCalledTimes(2);
  expect(alert).toHaveBeenCalledTimes(1);
});
