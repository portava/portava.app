import React from 'react';
import { TripPlanReadError } from '../../features/trips/shared/tripApi.ts';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Alert } from 'react-native';
import * as planApi from '../../features/trips/planning/tripPlan.ts';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { TripPlanSection } from '../../features/trips/planning/TripPlanSection.tsx';
import { TripPlanPrivacyCard } from '../../features/trips/planning/TripPlanPrivacyCard.tsx';
import { TripPlanAttendanceCard } from '../../features/trips/plans/TripPlanAttendanceCard.tsx';
import { shareCardRead } from '../../features/trips/planning/shareCardRead.ts';

it('shares sibling reads only within one trip and mounted viewer scope', async () => {
  const load = jest.fn(async (id: string) => id);
  const one = shareCardRead(load);
  const two = shareCardRead(load);
  const a = one('trip');
  expect(one('trip')).toBe(a);
  expect(two('trip')).not.toBe(a);
  expect(one('other')).not.toBe(a);
  expect(load).toHaveBeenCalledTimes(3);
  await expect(a).resolves.toBe('trip');
});

it('does not reuse an unfinished read after a write or on a later refresh', async () => {
  let finish!: (value: string) => void;
  const prior = new Promise<string>(resolve => { finish = resolve; });
  const load = jest.fn(async () => 'new').mockReturnValueOnce(prior);
  const read = shareCardRead(load);
  const before = read('trip');
  await Promise.resolve();
  await expect(read('trip')).resolves.toBe('new');
  finish('old');
  await expect(before).resolves.toBe('old');
  expect(load).toHaveBeenCalledTimes(2);
});

it('lets the viewer retry after a failed read', async () => {
  const load = jest.fn(async () => 'ok').mockRejectedValueOnce(new Error('offline'));
  const read = shareCardRead(load);
  await expect(read('trip')).rejects.toThrow('offline');
  await expect(read('trip')).resolves.toBe('ok');
});

it('opens all three plan views with one read and makes another request on manual refresh', async () => {
  const fetchPlan = jest.fn(async () => ({ items: [], canEdit: false }));
  const shared = jest.fn(shareCardRead(fetchPlan));
  const props = { tripId: 'trip', currentUserId: 'viewer', loadPlans: shared };
  const safeReturn = { session: null, asking: false, update: jest.fn(), dismiss: jest.fn(), refresh: jest.fn() };
  await render(<SafeAreaProvider initialMetrics={{
    frame: { x: 0, y: 0, width: 390, height: 844 },
    insets: { top: 44, bottom: 34, left: 0, right: 0 },
  }}>
    <TripPlanSection {...props} isOwner={false} safeReturn={safeReturn} />
    <TripPlanPrivacyCard {...props} />
    <TripPlanAttendanceCard {...props} loadStructure={jest.fn().mockResolvedValue({ state: 'off' })} />
  </SafeAreaProvider>);
  await screen.findByText('No plans yet.');
  await screen.findByTestId('plan-privacy-empty');
  expect(shared.mock.calls).toEqual([['trip'], ['trip'], ['trip']]);
  expect(fetchPlan).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByLabelText('Refresh trip plan'));
  expect(fetchPlan.mock.calls).toEqual([['trip'], ['trip']]);
});

describe('a plan refresh while editing', () => {
  const plan = { canEdit: true, items: [{ id: 'stop', title: 'Museum', creatorId: 'viewer', category: 'activity', status: 'planned', warnings: [] }] };
  const safeReturn = { session: null, asking: false, update: jest.fn(), dismiss: jest.fn(), refresh: jest.fn() };
  const section = (loadPlans: jest.Mock, owner = false, editBuffer?: { current: null }) => (
    <SafeAreaProvider initialMetrics={{
      frame: { x: 0, y: 0, width: 390, height: 844 },
      insets: { top: 44, bottom: 34, left: 0, right: 0 },
    }}>
      <TripPlanSection editBuffer={editBuffer} tripId="trip" currentUserId="viewer" isOwner={owner} safeReturn={safeReturn} loadPlans={loadPlans} />
    </SafeAreaProvider>
  );
  const versioned = { ...plan, items: [{ ...plan.items[0], tripId: 'trip', updatedAt: '2030-01-01T00:00:00Z' }] };
  async function openEdit() {
    const buffer = { current: null };
    const view = await render(section(jest.fn().mockResolvedValue(versioned), false, buffer));
    await fireEvent.press(await screen.findByLabelText('Options for Museum'));
    await fireEvent.press(await screen.findByText('Edit / Reschedule'));
    await fireEvent.changeText(await screen.findByLabelText('Title'), 'Museum at noon');
    await fireEvent.changeText(screen.getByLabelText('Notes'), 'Meet outside');
    return { view, buffer };
  }
  it('keeps typing visible but prevents stale saves until the user reloads the revised stop', async () => {
    const { view, buffer } = await openEdit();
    const revised = { ...versioned.items[0], title: 'Gallery', updatedAt: '2030-01-02T00:00:00Z' };
    await view.rerender(section(jest.fn().mockResolvedValue({ canEdit: true, items: [revised] }), false, buffer));
    expect(await screen.findByText(/This stop changed/)).toBeTruthy();
    expect(screen.getByDisplayValue('Meet outside')).toBeTruthy();
    expect(screen.getByLabelText('Save changes').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByText('Discard my edits and reload'));
    expect(await screen.findByDisplayValue('Gallery')).toBeTruthy();
    expect(screen.queryByDisplayValue('Meet outside')).toBeNull();
    expect(buffer.current).toMatchObject({ updatedAt: revised.updatedAt });
  });
  it('does not retry a failed save over a revision received while saving', async () => {
    const { view, buffer } = await openEdit();
    let fail!: (error: Error) => void;
    const save = jest.spyOn(planApi, 'updatePlanItem').mockImplementation(() =>
      new Promise((_, reject) => { fail = reject; }));
    try {
      await fireEvent.press(screen.getByLabelText('Save changes'));
      expect(buffer.current).toBeNull();
      const revised = { ...versioned.items[0], title: 'Gallery', updatedAt: '2030-01-03T00:00:00Z' };
      await view.rerender(section(jest.fn().mockResolvedValue({ canEdit: true, items: [revised] }), false, buffer));
      expect(screen.queryByText('Discard my edits and reload')).toBeNull();
      await act(async () => { fail(new Error('Save failed')); });
      expect(await screen.findByText(/This stop changed/)).toBeTruthy();
      expect(screen.getByDisplayValue('Meet outside')).toBeTruthy();
      expect(screen.getByLabelText('Save changes').props.accessibilityState.disabled).toBe(true);
      await fireEvent.press(screen.getByLabelText('Save changes'));
      expect(save).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByText('Discard my edits and reload'));
      expect(await screen.findByDisplayValue('Gallery')).toBeTruthy();
    } finally { save.mockRestore(); }
  });
  it.each(['removed', 'read-only'])('explains why an active edit closed when the stop became %s', async reason => {
    const { view, buffer } = await openEdit();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      await view.rerender(section(jest.fn().mockResolvedValue({ canEdit: reason === 'removed',
        items: reason === 'removed' ? [] : versioned.items }), false, buffer));
      expect(alert).toHaveBeenCalledWith('Edit closed', expect.any(String));
      expect(screen.queryByDisplayValue('Meet outside')).toBeNull();
      expect(buffer.current).toBeNull();
    } finally { alert.mockRestore(); }
  });
  async function interruptedEdit() {
    const { view, buffer } = await openEdit();
    await view.rerender(<></>);
    expect(screen.queryByDisplayValue('Meet outside')).toBeNull();
    expect(buffer.current).toBeTruthy();
    return { view, buffer };
  }
  it('restores the unsaved stop only after a fresh plan read and clears it on cancel', async () => {
    const { view, buffer } = await interruptedEdit();
    let finish!: (value: typeof versioned) => void;
    await view.rerender(section(jest.fn().mockImplementation(() => new Promise(resolve => { finish = resolve; })), false, buffer));
    expect(screen.queryByDisplayValue('Meet outside')).toBeNull();
    await act(async () => { finish(versioned); });
    expect(await screen.findByDisplayValue('Museum at noon')).toBeTruthy();
    expect(screen.getByDisplayValue('Meet outside')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Cancel item editing'));
    expect(buffer.current).toBeNull();
  });

  it.each(['removed', 'revised', 'refused', 'read-only'])('discards an interrupted edit when the stop is %s', async reason => {
    const { view, buffer } = await interruptedEdit();
    const read = reason === 'refused' ? jest.fn().mockRejectedValue(new TripPlanReadError(403, null))
      : jest.fn().mockResolvedValue({ canEdit: reason !== 'read-only', items: reason === 'removed' ? []
        : [{ ...versioned.items[0], ...(reason === 'revised' ? { updatedAt: '2030-01-02T00:00:00Z' } : {}) }] });
    await view.rerender(section(read, false, buffer));
    expect(buffer.current).toBeNull();
    expect(screen.queryByDisplayValue('Meet outside')).toBeNull();
  });

  it('reports an unconfirmed move once even when a new shared read is pending', async () => {
    const stops = { canEdit: true, items: ['Museum', 'Cafe'].map((title, i) => ({
      ...plan.items[0], title, id: String(i), tripId: 'trip', dayDate: '2030-05-01',
      startsAt: '2030-05-01T12:00:00Z', sortOrder: i,
    })) };
    let rejectMove!: (reason: Error) => void;
    let resolveRead!: (value: typeof stops) => void;
    const move = jest.spyOn(planApi, 'reorderTimelineStops').mockImplementation(() =>
      new Promise((_, reject) => { rejectMove = reject; }));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      const view = await render(section(jest.fn().mockResolvedValue(stops), true));
      await fireEvent.press(await screen.findByLabelText('Options for Museum'));
      await fireEvent.press(await screen.findByText('Move later'));
      expect(move).toHaveBeenCalledWith('trip', ['1', '0']);
      const reload = jest.fn().mockImplementationOnce(() =>
        new Promise(resolve => { resolveRead = resolve; })).mockResolvedValue(stops);
      await view.rerender(section(reload, true));
      await act(async () => { rejectMove(new Error('lost response')); });
      expect(alert).toHaveBeenCalledTimes(1);
      expect(alert).toHaveBeenCalledWith('Order not confirmed', expect.any(String));
      expect(reload).toHaveBeenCalledTimes(2);
      await act(async () => { resolveRead({ ...stops, items: [] }); });
      expect(screen.getByText('Museum')).toBeTruthy();
    } finally {
      move.mockRestore();
      alert.mockRestore();
    }
  });

  it.each([503, 401, 403])('handles a %i after opening an item', async status => {
    const view = await render(section(jest.fn().mockResolvedValue(plan)));
    await fireEvent.press(await screen.findByLabelText('Options for Museum'));
    await fireEvent.press(await screen.findByText('Edit / Reschedule'));
    await fireEvent.changeText(await screen.findByLabelText('Title'), 'Museum at noon');
    await view.rerender(section(jest.fn().mockRejectedValue(new TripPlanReadError(status, null))));
    if (status === 503) {
      await screen.findByText(/Could not refresh the trip plan/);
      expect(screen.getByDisplayValue('Museum at noon')).toBeTruthy();
      await view.rerender(section(jest.fn().mockResolvedValue(plan)));
      expect(screen.queryByText(/Could not refresh the trip plan/)).toBeNull();
      expect(screen.getByDisplayValue('Museum at noon')).toBeTruthy();
    } else {
      await screen.findByText('Members-only');
      expect(screen.queryByDisplayValue('Museum at noon')).toBeNull();
      expect(screen.queryByText('Museum')).toBeNull();
    }
  });
});

// NOTE: intentional stub — keep this screen focused, including when a refreshed
// shared loader replaces the previous callback without a navigation event.
jest.mock('expo-router', () => ({
  useRouter: () => ({}),
  useFocusEffect: (effect: React.EffectCallback) => require('react').useEffect(effect, [effect]),
}));
