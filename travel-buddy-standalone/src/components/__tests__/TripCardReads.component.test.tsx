import React from 'react';
import { TripPlanReadError } from '../../features/trips/shared/tripApi.ts';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Alert, AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as planApi from '../../features/trips/planning/tripPlan.ts';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { TripPlanSection } from '../../features/trips/planning/TripPlanSection.tsx';
import { TripPlanPrivacyCard } from '../../features/trips/planning/TripPlanPrivacyCard.tsx';
import { TripPlanAttendanceCard } from '../../features/trips/plans/TripPlanAttendanceCard.tsx';
import { shareCardRead } from '../../features/trips/planning/shareCardRead.ts';
import * as safeReturnApi from '../../services/safeReturn.ts';
import * as routeApi from '../../services/routePlan.ts';

type SetupProps = { visible: boolean; planItemId?: string; planEndsAt?: string | null };
const mockSetup = jest.fn((_props: SetupProps) => null);
// NOTE: intentional stub — records for which stop the setup is opened; the sheet has its own tests.
jest.mock('../safeReturn/SafeReturnSetupSheet.tsx', () => ({
  SafeReturnSetupSheet: (props: SetupProps) => mockSetup(props),
}));
/** The setup is asked for only once the sheet of the stop has closed. */
const stopHasClosed = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });

type PickerProps = { visible: boolean; title: string; onSelect: (place: unknown) => void };
const mockPicker = jest.fn((props: PickerProps) => (props.visible ? require('react').createElement(require('react-native').Text, null, `Search: ${props.title}`) : null));
// NOTE: intentional stub — hands back a chosen place; the search has its own tests.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: (props: PickerProps) => mockPicker(props) }));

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
  const safeReturn = { session: null, asking: false, failed: false, reading: false, answers: 0, layoverFailed: false, update: jest.fn(), dismiss: jest.fn(), refresh: jest.fn(), recheck: jest.fn() };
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
  const safeReturn = { session: null, asking: false, failed: false, reading: false, answers: 0, layoverFailed: false, update: jest.fn(), dismiss: jest.fn(), refresh: jest.fn(), recheck: jest.fn() };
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
  it.each([
    ['its scope', { privacyScope: 'selected_participants' }],
    ['its place', { locationIsPrivate: true }],
  ])('closes the edit of the trip\'s owner when the person who added the stop makes %s private, and offers no other', async (_what, over) => {
    const theirs = { ...versioned.items[0], creatorId: 'ana', privacyScope: 'crew', locationIsPrivate: false }, buffer = { current: null };
    const answer = (item: unknown) => jest.fn().mockResolvedValue({ canEdit: true, items: [item] });
    const view = await render(section(answer(theirs), true, buffer));
    await fireEvent.press(await screen.findByLabelText('Options for Museum'));
    await fireEvent.press(await screen.findByText('Edit / Reschedule'));
    await fireEvent.changeText(await screen.findByLabelText('Title'), 'Museum at noon');
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      // Nothing else of the stop is different, not even when it was last changed.
      await view.rerender(section(answer({ ...theirs, ...over }), true, buffer));
      expect(alert.mock.calls).toEqual([['Edit closed', 'This stop is no longer available to edit.']]);
      expect(screen.queryByLabelText('Save changes')).toBeNull();
      expect(buffer.current).toBeNull();
      expect(screen.getByText('Museum')).toBeTruthy();
      expect(screen.queryByLabelText('Options for Museum')).toBeNull();
    } finally { alert.mockRestore(); }
  });
  it('offers the owner to finish a private stop once the person who added it has left the trip, and nothing before', async () => {
    const theirs = { ...versioned.items[0], creatorId: 'ana', locationIsPrivate: true, mayChange: false };
    const answer = (item: unknown) => jest.fn().mockResolvedValue({ canEdit: true, items: [item] });
    const view = await render(section(answer(theirs), true));
    expect(await screen.findByText('Museum')).toBeTruthy();
    expect(screen.queryByLabelText('Options for Museum')).toBeNull();
    await view.rerender(section(answer({ ...theirs, mayChange: true }), true)); // nothing else of it is different
    await fireEvent.press(await screen.findByLabelText('Options for Museum'));
    expect(screen.getByText('Mark as done')).toBeTruthy();
    expect(screen.queryByText('Edit / Reschedule')).toBeNull();
  });
  it('closes an edit that was open when the server says that nothing of the stop may be edited any more', async () => {
    const theirs = { ...versioned.items[0], creatorId: 'ana', privacyScope: 'crew', locationIsPrivate: false }, buffer = { current: null };
    const answer = (item: unknown) => jest.fn().mockResolvedValue({ canEdit: true, items: [item] });
    const view = await render(section(answer(theirs), true, buffer));
    await fireEvent.press(await screen.findByLabelText('Options for Museum'));
    await fireEvent.press(await screen.findByText('Edit / Reschedule'));
    await fireEvent.changeText(await screen.findByLabelText('Title'), 'Museum at noon');
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      await view.rerender(section(answer({ ...theirs, mayChange: true }), true, buffer));
      expect(alert.mock.calls).toEqual([['Edit closed', 'This stop is no longer available to edit.']]);
      expect(buffer.current).toBeNull();
    } finally { alert.mockRestore(); }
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
    const asked = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await fireEvent.press(screen.getByLabelText('Cancel item editing'));
    await act(async () => { asked.mock.calls.at(-1)![2]!.find((b) => b.text === 'Stop')!.onPress!(); });
    asked.mockRestore();
    expect(buffer.current).toBeNull();
  });

  it.each(['removed', 'revised', 'on another clock now', 'refused', 'read-only'])('discards an interrupted edit when the stop is %s', async reason => {
    const { view, buffer } = await interruptedEdit();
    const read = reason === 'refused' ? jest.fn().mockRejectedValue(new TripPlanReadError(403, null))
      : jest.fn().mockResolvedValue({ canEdit: reason !== 'read-only', items: reason === 'removed' ? []
        : [{ ...versioned.items[0], ...(reason === 'revised' ? { updatedAt: '2030-01-02T00:00:00Z' } : {}),
          ...(reason === 'on another clock now' ? { timeKind: 'written', timeZone: 'Asia/Tokyo' } : {}) }] }); // the hour in the form would mean another one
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

  it.each(['the same plan', 'a new title', 'a new order'])('a drag held while a refresh brings %s', async brings => {
    const stops = { canEdit: true, items: ['Museum', 'Cafe'].map((title, i) => ({
      ...plan.items[0], title, id: String(i), tripId: 'trip', dayDate: '2030-05-01',
      startsAt: '2030-05-01T12:00:00Z', sortOrder: i, updatedAt: '2030-01-01T00:00:00Z',
    })) };
    const move = jest.spyOn(planApi, 'reorderTimelineStops').mockResolvedValue([0, 1]);
    try {
      const view = await render(section(jest.fn().mockResolvedValue(stops), true));
      const firstHandle = async () => (await screen.findAllByTestId('plan-item-drag-handle'))[0]!.props;
      let y = 0, time = 0;
      const touch = (to: number) => {
        const event = { nativeEvent: {}, touchHistory: { numberActiveTouches: 1, indexOfSingleActiveTouch: 0, mostRecentTimeStamp: ++time,
          touchBank: [{ touchActive: true, startPageX: 0, startPageY: 0, startTimeStamp: 1, currentPageX: 0, currentPageY: to, currentTimeStamp: time,
            previousPageX: 0, previousPageY: y, previousTimeStamp: time - 1 }] } };
        y = to;
        return event;
      };
      const start = await firstHandle();
      await act(async () => { start.onResponderGrant(touch(0)); start.onResponderMove(touch(80)); });
      const items = brings === 'a new order' ? [{ ...stops.items[1]!, sortOrder: 0 }, { ...stops.items[0]!, sortOrder: 1 }]
        : brings === 'a new title' ? [stops.items[0]!, { ...stops.items[1]!, title: 'Bakery', updatedAt: '2030-01-02T00:00:00Z' }]
        : stops.items.map(stop => ({ ...stop }));
      const reload = jest.fn().mockResolvedValue({ canEdit: true, items });
      await view.rerender(section(reload, true));
      expect(reload).toHaveBeenCalledTimes(1);
      // The finger goes on from where it was, by less than half a card.
      await act(async () => { (await firstHandle()).onResponderMove(touch(85)); });
      await act(async () => { (await firstHandle()).onResponderRelease(touch(85)); });
      if (brings === 'a new order') expect(move).not.toHaveBeenCalled();
      else expect(move.mock.calls).toEqual([['trip', ['1', '0']]]);
    } finally { move.mockRestore(); }
  });

  const place = { ...versioned.items[0], creatorId: 'ann', locationName: 'Secret garden', notes: 'Side door' };
  async function openDetails(item: typeof place & { creatorId: string } = place) {
    const view = await render(section(jest.fn().mockResolvedValue({ canEdit: true, items: [item] }), false, { current: null }));
    await fireEvent.press(await screen.findByText('Museum'));
    expect(await screen.findByLabelText('Close plan item')).toBeTruthy();
    return view;
  }
  it.each(['withheld', 'hidden', 'renamed'])('an open stop follows the refreshed plan when it is %s', async change => {
    const view = await openDetails();
    expect(screen.getByText('Side door')).toBeTruthy();
    const items = change === 'hidden' ? [] : [{ ...place, updatedAt: '2030-01-02T00:00:00Z',
      ...(change === 'withheld' ? { title: 'Private plan', locationName: null, notes: null } : { title: 'Gallery' }) }];
    await view.rerender(section(jest.fn().mockResolvedValue({ canEdit: true, items }), false, { current: null }));
    for (const detail of ['Side door', 'Secret garden']) expect(screen.queryAllByText(detail).length > 0).toBe(change === 'renamed');
    expect(screen.queryByLabelText('Close plan item') === null).toBe(change === 'hidden');
    if (change !== 'hidden') expect(screen.getAllByText(change === 'withheld' ? 'Private plan' : 'Gallery')).toHaveLength(2);
  });

  it('a refresh after a cancelled edit shows the stop, it does not open the form again', async () => {
    const mine = { ...versioned.items[0]!, notes: 'Side door' };
    const view = await render(section(jest.fn().mockResolvedValue({ canEdit: true, items: [mine] }), false, { current: null }));
    await fireEvent.press(await screen.findByLabelText('Options for Museum'));
    await fireEvent.press(await screen.findByText('Edit / Reschedule'));
    await fireEvent.press(await screen.findByLabelText('Cancel item editing'));
    expect(screen.queryByLabelText('Save changes')).toBeNull();
    const revised = { ...mine, title: 'Gallery', updatedAt: '2030-01-02T00:00:00Z' };
    await view.rerender(section(jest.fn().mockResolvedValue({ canEdit: true, items: [revised] }), false, { current: null }));
    expect(screen.getAllByText('Gallery')).toHaveLength(2);
    expect(screen.queryByLabelText('Save changes')).toBeNull();
  });

  it('a Safe Return suggestion ends with the stop it was for', async () => {
    const suggest = jest.spyOn(safeReturnApi, 'getSuggestion')
      .mockImplementation(async id => ({ suggest: id === 'stop' }) as never);
    try {
      const other = { ...place, id: 'other', title: 'Cafe' };
      const view = await openDetails();
      await view.rerender(section(jest.fn().mockResolvedValue({ canEdit: true, items: [other] }), false, { current: null }));
      expect(screen.queryByLabelText('Close plan item')).toBeNull();
      await fireEvent.press(await screen.findByText('Cafe'));
      await fireEvent.press(await screen.findByLabelText('Close plan item'));
      await stopHasClosed();
      expect(mockSetup.mock.calls.some(([props]) => props.visible)).toBe(false);
    } finally { suggest.mockRestore(); }
  });

  it('a refused refresh takes down the open route builder with its stops', async () => {
    const located = { canEdit: true, items: [{ ...place, lat: 1, lng: 2 }] };
    const view = await render(section(jest.fn().mockResolvedValue(located)));
    await fireEvent.press(await screen.findByText('Route'));
    expect((await screen.findAllByText('Museum')).length).toBeGreaterThan(1);
    await view.rerender(section(jest.fn().mockRejectedValue(new TripPlanReadError(403, null))));
    await screen.findByText('Members-only');
    expect(screen.queryByText('Museum')).toBeNull();
  });

  describe('an open route builder and a refreshed plan', () => {
    const stops = ['Museum', 'Cafe', 'Park'].map((title, i) => ({ ...place, id: `stop-${i}`, title, lat: i, lng: i, sortOrder: i }));
    const answer = (items: unknown[]) => jest.fn().mockResolvedValue({ canEdit: true, items });
    const withheld = { ...stops[0]!, title: 'Private plan', locationName: null, notes: null, lat: null, lng: null, locationIsPrivate: true, locationWithheld: true };
    const held = () => screen.queryAllByLabelText(/^Remove stop \d+: /).map(button => button.props.accessibilityLabel);
    const picker = (title: string) => mockPicker.mock.calls.map(([props]) => props).filter(props => props.title === title).at(-1)!;
    async function openBuilder(items: unknown[] = stops) {
      const view = await render(section(answer(items)));
      await fireEvent.press(await screen.findByText('Route'));
      await screen.findByText('Build Route');
      return view;
    }

    it.each([['withheld', [withheld, stops[1], stops[2]]], ['removed', [stops[1], stops[2]]]])(
      'drops a stop that was %s and keeps the rest as arranged', async (_change, items) => {
        const create = jest.spyOn(routeApi, 'createRoutePlan').mockRejectedValue(new Error('offline'));
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        try {
          const view = await openBuilder();
          await fireEvent.press(screen.getByLabelText('Move stop 3, Park, up'));
          await fireEvent.changeText(screen.getByPlaceholderText('e.g. Saturday Night Out'), 'Day out');
          await fireEvent.press(screen.getByLabelText('Scenic'));
          await fireEvent.press(screen.getByText('Set starting location'));
          await act(async () => { picker('Set start point').onSelect({ name: 'Station', lat: 5, lng: 6 }); });
          await fireEvent.press(screen.getByText('Add a stop'));
          await act(async () => { picker('Add a stop').onSelect({ id: 'p', name: 'Bakery', lat: 7, lng: 8 }); });
          await view.rerender(section(answer(items)));
          expect(held()).toEqual(['Remove stop 1: Park', 'Remove stop 2: Cafe', 'Remove stop 3: Bakery']);
          expect(screen.queryByText('Museum')).toBeNull();
          await fireEvent.press(screen.getByLabelText('Generate Route'));
          expect(create).toHaveBeenCalledTimes(1);
          expect(create.mock.calls[0]![0]).toMatchObject({ title: 'Day out', routeStyle: 'scenic',
            startLocation: { label: 'Station' }, stops: [{ title: 'Park' }, { title: 'Cafe' }, { title: 'Bakery' }] });
        } finally { create.mockRestore(); alert.mockRestore(); }
      });

    it('stays open, with its open place search, when too few stops are left', async () => {
      const view = await openBuilder(stops.slice(0, 2));
      await fireEvent.press(screen.getByText('Add a stop'));
      expect(screen.queryByText('Search: Add a stop')).not.toBeNull();
      await view.rerender(section(answer([withheld, stops[1]])));
      expect(screen.getByText('Build Route')).toBeTruthy();
      expect(screen.queryByText('Museum')).toBeNull();
      expect(held()).toEqual(['Remove stop 1: Cafe']);
      expect(screen.getByText(/^A stop was removed from this route/)).toBeTruthy();
      expect(screen.queryByText('Search: Add a stop')).not.toBeNull();
      // Closed from outside, because the plan may not be read any more: the search closes too.
      await view.rerender(section(jest.fn().mockRejectedValue(new TripPlanReadError(403, null))));
      expect(screen.queryByText('Build Route')).toBeNull();
      expect(screen.queryByText('Search: Add a stop')).toBeNull();
    });

    it('is not disturbed when its stops did not change', async () => {
      const view = await openBuilder();
      await fireEvent.press(screen.getByLabelText('Remove stop 1: Museum'));
      await fireEvent.press(screen.getByLabelText('Remove stop 1: Cafe'));
      await fireEvent.changeText(screen.getByPlaceholderText('e.g. Saturday Night Out'), 'Day out');
      // The stop that was withheld is one the person had already taken out, and another one is new.
      await view.rerender(section(answer([withheld, { ...stops[1]! }, { ...stops[2]! }, { ...stops[1]!, id: 'new', title: 'Pier' }])));
      expect(await screen.findByText('Pier')).toBeTruthy();
      expect(held()).toEqual(['Remove stop 1: Park']);
      expect(screen.getByDisplayValue('Day out')).toBeTruthy();
    });
  });

  // Only the person who added a private stop has a form for it: theirs stays, when a gem they copied was closed to them before they opened it.
  it.each([true, false])('an organizer\'s, or its maker\'s, open edit form when the stop is a withheld slot (was visible before: %s)', async wasVisible => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    // Ending a share does not change the stop itself, so updatedAt stays.
    const open = { ...place, creatorId: wasVisible ? 'ana' : 'viewer' }, slot = { ...open, title: 'Private plan', locationName: null, notes: null, locationWithheld: true };
    const before = wasVisible ? open : slot;
    const buffer = { current: null };
    try {
      const view = await render(section(jest.fn().mockResolvedValue({ canEdit: true, items: [before] }), true, buffer));
      await fireEvent.press(await screen.findByLabelText(`Options for ${before.title}`));
      await fireEvent.press(await screen.findByText('Edit / Reschedule'));
      expect(await screen.findByDisplayValue(before.title)).toBeTruthy();
      await view.rerender(section(jest.fn().mockResolvedValue({ canEdit: true, items: [slot] }), true, buffer));
      expect(screen.queryByDisplayValue('Museum')).toBeNull();
      expect(screen.queryByDisplayValue('Side door')).toBeNull();
      expect(buffer.current === null).toBe(wasVisible);
      expect(alert).toHaveBeenCalledTimes(wasVisible ? 1 : 0);
    } finally { alert.mockRestore(); }
  });

  it.each([false, true])('a late Safe Return suggestion for a withdrawn stop does not take over the next stop (which has its own: %s)', async own => {
    let suggestMuseum!: (value: never) => void;
    const suggest = jest.spyOn(safeReturnApi, 'getSuggestion').mockImplementation(id =>
      id === 'stop' ? new Promise(resolve => { suggestMuseum = resolve; }) : Promise.resolve({ suggest: own } as never));
    mockSetup.mockClear();
    try {
      const view = await openDetails();
      await view.rerender(section(jest.fn().mockResolvedValue({ canEdit: true, items: [{ ...place, id: 'other', title: 'Cafe' }] }), false, { current: null }));
      await fireEvent.press(await screen.findByText('Cafe'));
      await act(async () => { suggestMuseum({ suggest: true } as never); });
      await fireEvent.press(await screen.findByLabelText('Close plan item'));
      await stopHasClosed();
      const opened = mockSetup.mock.calls.filter(([props]) => props.visible).map(([props]) => props.planItemId);
      expect([...new Set(opened)]).toEqual(own ? ['other'] : []);
    } finally { suggest.mockRestore(); }
  });

  it('a Safe Return suggestion for a withdrawn stop does not open after a stop from the map', async () => {
    const cafe = { ...place, id: 'other', title: 'Cafe', locationIsPrivate: false };
    const suggest = jest.spyOn(safeReturnApi, 'getSuggestion').mockResolvedValue({ suggest: true } as never);
    const onMap = jest.spyOn(planApi, 'fetchTripPlanMap').mockResolvedValue([cafe] as never);
    mockSetup.mockClear();
    try {
      const view = await openDetails();
      await view.rerender(section(jest.fn().mockResolvedValue({ canEdit: true, items: [cafe] }), false, { current: null }));
      await fireEvent.press(await screen.findByText('Map'));
      await fireEvent.press(await screen.findByText('Cafe'));
      await fireEvent.press(await screen.findByLabelText('Close plan item'));
      await stopHasClosed();
      expect(suggest.mock.calls).toEqual([['stop']]);
      expect(mockSetup.mock.calls.some(([props]) => props.visible)).toBe(false);
    } finally { suggest.mockRestore(); onMap.mockRestore(); await AsyncStorage.clear(); }
  });

  describe('a Safe Return suggestion and the stop it is for', () => {
    const mine = { ...place, creatorId: 'viewer', locationIsPrivate: false, endsAt: '2030-05-01T14:00:00Z' };
    const cafe = { ...mine, id: 'other', title: 'Cafe' };
    const setups = () => mockSetup.mock.calls.map(([props]) => props).filter(props => props.visible);
    const plans = (...items: unknown[]) => section(jest.fn().mockResolvedValue({ canEdit: true, items }), false, { current: null });
    const confirmRemoval = (alert: jest.SpyInstance) => alert.mock.calls[0]![2].find((button: { text: string }) => button.text === 'Remove').onPress();
    beforeEach(() => { mockSetup.mockClear(); });
    afterEach(async () => { jest.restoreAllMocks(); await AsyncStorage.clear(); });

    it('does not open the setup for a stop that was just removed', async () => {
      jest.spyOn(safeReturnApi, 'getSuggestion').mockResolvedValue({ suggest: true } as never);
      jest.spyOn(planApi, 'removePlanItem').mockResolvedValue(undefined);
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      await openDetails(mine);
      await fireEvent.press(screen.getByText('Remove'));
      await act(async () => { await confirmRemoval(alert); });
      expect(screen.queryByText('Museum')).toBeNull();
      expect(screen.queryByLabelText('Close plan item')).toBeNull();
      await stopHasClosed();
      expect(setups()).toEqual([]);
    });

    it('a removal answered late leaves the stop opened meanwhile alone', async () => {
      jest.spyOn(safeReturnApi, 'getSuggestion').mockResolvedValue({ suggest: false } as never);
      let removed!: () => void;
      jest.spyOn(planApi, 'removePlanItem').mockImplementation(() => new Promise(resolve => { removed = resolve; }));
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      await render(plans(mine, cafe));
      await fireEvent.press(await screen.findByText('Museum'));
      await fireEvent.press(await screen.findByText('Remove'));
      let removal!: Promise<void>;
      await act(async () => { removal = confirmRemoval(alert); });
      await fireEvent.press(screen.getByLabelText('Close plan item'));
      await fireEvent.press(screen.getByText('Cafe'));
      await act(async () => { removed(); await removal; });
      expect(screen.queryByText('Museum')).toBeNull();
      expect(screen.getByLabelText('Close plan item')).toBeTruthy();
      expect(screen.getAllByText('Cafe')).toHaveLength(2);
    });

    it('a late answer does not turn a setup opened from the map to another stop', async () => {
      let suggestMuseum!: (value: never) => void;
      jest.spyOn(safeReturnApi, 'getSuggestion').mockImplementation(() => new Promise(resolve => { suggestMuseum = resolve as never; }));
      jest.spyOn(planApi, 'fetchTripPlanMap').mockResolvedValue([cafe] as never);
      await render(plans(mine, cafe));
      await fireEvent.press(await screen.findByText('Museum'));
      await fireEvent.press(await screen.findByLabelText('Close plan item'));
      await fireEvent.press(screen.getByText('Map'));
      await fireEvent.press(await screen.findByText('Cafe'));
      await fireEvent.press(await screen.findByText('Set up Safe Return for this activity'));
      await stopHasClosed();
      expect(setups().at(-1)).toMatchObject({ planItemId: 'other' });
      await act(async () => { suggestMuseum({ suggest: true } as never); });
      expect([...new Set(setups().map(props => props.planItemId))]).toEqual(['other']);
    });

    it('opens the setup with the end time the stop has when it is closed', async () => {
      jest.spyOn(safeReturnApi, 'getSuggestion').mockResolvedValue({ suggest: true } as never);
      const view = await openDetails(mine);
      const later = { ...mine, endsAt: '2030-05-01T18:00:00Z', timeKind: 'moment', timeZone: 'Asia/Tokyo', effectiveDay: null, endInstant: '2030-05-01T18:00:00.000Z', updatedAt: '2030-01-02T00:00:00Z' };
      await view.rerender(plans(later));
      await fireEvent.press(await screen.findByLabelText('Close plan item'));
      await stopHasClosed();
      expect(setups().at(-1)).toMatchObject({ planItemId: 'stop', planEndsAt: later.endInstant });
    });
  });

  describe('a refresh that left before a save', () => {
    const mine = { ...place, creatorId: 'viewer', status: 'tentative' };
    const saved = { ...mine, title: 'Gallery', notes: 'Front door', updatedAt: '2030-01-02T00:00:00Z' };
    const slot = { ...mine, title: 'Private plan', locationName: null, notes: null, locationWithheld: true };
    const answer = (...items: unknown[]) => ({ canEdit: true, items }) as unknown as planApi.TripPlanResult;
    let wake!: (state: 'active') => void;
    let polls: Array<(result: planApi.TripPlanResult) => void>;
    beforeEach(() => {
      polls = [];
      jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: typeof wake) => {
        wake = listener;
        return { remove() {} };
      }) as never);
      jest.spyOn(planApi, 'fetchTripPlan').mockImplementation(() => new Promise(resolve => { polls.push(resolve); }));
      jest.spyOn(safeReturnApi, 'getSuggestion').mockResolvedValue({ suggest: false } as never);
    });
    afterEach(() => { jest.restoreAllMocks(); });
    const startPoll = () => act(async () => { wake('active'); });
    const finishPoll = (index: number, ...items: unknown[]) => act(async () => { polls[index]!(answer(...items)); });
    async function openStop(loadPlans = jest.fn().mockResolvedValue(answer(mine))) {
      await render(section(loadPlans, false, { current: null }));
      await fireEvent.press(await screen.findByText('Museum'));
      await screen.findByLabelText('Close plan item');
    }
    async function save(result: unknown = saved) {
      jest.spyOn(planApi, 'updatePlanItem').mockResolvedValue(result as never);
      await fireEvent.press(screen.getByText('Edit'));
      await fireEvent.changeText(await screen.findByLabelText('Title'), 'Gallery'); // a form without a change sends nothing
      await fireEvent.press(await screen.findByLabelText('Save changes'));
    }
    // The button waits for its own save, so a press through fireEvent would not return here.
    async function pressHeld(target: ReturnType<typeof screen.getByText>) {
      let button = target;
      while (!button.props.onClick) button = button.parent!;
      await act(async () => { void button.props.onClick({ stopPropagation() {} }); });
    }

    it('in the background, does not bring back the old text, and reads the plan again', async () => {
      await openStop();
      await startPoll();
      await save();
      await finishPoll(0, mine);
      expect(screen.queryByText('Museum')).toBeNull();
      expect(screen.getAllByText('Gallery')).toHaveLength(2);
      expect(screen.getByText('Front door')).toBeTruthy();
      expect(polls).toHaveLength(2);
      await fireEvent.press(screen.getByText('Edit'));
      expect(await screen.findByDisplayValue('Front door')).toBeTruthy();
      await finishPoll(1, saved);
      expect(screen.getByDisplayValue('Gallery')).toBeTruthy();
      expect(screen.queryByText(/This stop changed/)).toBeNull();
      await startPoll();
      expect(polls).toHaveLength(3);
    });

    it('does not mark a new edit of the saved stop as changed', async () => {
      await openStop();
      await startPoll();
      await save();
      await fireEvent.press(screen.getByText('Edit'));
      await finishPoll(0, mine);
      expect(screen.getByDisplayValue('Gallery')).toBeTruthy();
      expect(screen.queryByText(/This stop changed/)).toBeNull();
    });

    it('from the refresh button, does not bring back the old text, and reads the plan again', async () => {
      const reads: typeof polls = [];
      const load = jest.fn().mockResolvedValueOnce(answer(mine))
        .mockImplementation(() => new Promise(resolve => { reads.push(resolve); }));
      await openStop(load);
      await pressHeld(screen.getByLabelText('Refresh trip plan'));
      await save();
      await act(async () => { reads[0]!(answer(mine)); });
      expect(screen.queryByText('Museum')).toBeNull();
      expect(screen.getByText('Front door')).toBeTruthy();
      expect(reads).toHaveLength(2);
      await act(async () => { reads[1]!(answer({ ...saved, title: 'Tower', updatedAt: '2030-01-03T00:00:00Z' })); });
      expect(screen.getAllByText('Tower')).toHaveLength(2);
    });

    it.each(['Mark as done', 'Move to unscheduled'])('does not undo "%s" from the timeline', async action => {
      const day = { ...mine, dayDate: '2030-05-01' };
      const done = { ...day, updatedAt: saved.updatedAt, ...(action === 'Mark as done' ? { status: 'done' } : { dayDate: null }) };
      jest.spyOn(planApi, 'updatePlanItem').mockResolvedValue(done as never);
      await render(section(jest.fn().mockResolvedValue(answer(day)), false, { current: null }));
      await screen.findByText('Museum');
      await startPoll();
      await fireEvent.press(await screen.findByLabelText('Options for Museum'));
      await fireEvent.press(await screen.findByText(action));
      const shown = () => (action === 'Mark as done' ? screen.queryByText('Done') : screen.queryAllByText('Unscheduled')[0]);
      expect(shown()).toBeTruthy();
      await finishPoll(0, day);
      expect(shown()).toBeTruthy();
      expect(polls).toHaveLength(2);
    });

    it.each(['Mark as tentative', 'Remove from plan', 'Move later'])('does not undo "%s" from the timeline either', async action => {
      const stops = ['Museum', 'Cafe'].map((title, i) => ({
        ...mine, title, id: String(i), status: 'planned', sortOrder: i, dayDate: '2030-05-01', startsAt: '2030-05-01T12:00:00Z',
      }));
      jest.spyOn(planApi, 'updatePlanItem').mockResolvedValue({ ...stops[0], status: 'tentative', updatedAt: saved.updatedAt } as never);
      jest.spyOn(planApi, 'removePlanItem').mockResolvedValue(undefined);
      jest.spyOn(planApi, 'reorderTimelineStops').mockResolvedValue([0, 1]);
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      await render(section(jest.fn().mockResolvedValue(answer(...stops)), true, { current: null }));
      await screen.findByText('Museum');
      await startPoll();
      await fireEvent.press(screen.getByLabelText('Options for Museum'));
      await fireEvent.press(await screen.findByText(action));
      if (action === 'Remove from plan') {
        await act(async () => { await alert.mock.calls[0]![2]!.find(button => button.text === 'Remove')!.onPress!(); });
      }
      const shown = () => ({
        titles: screen.queryAllByText(/^(Museum|Cafe)$/).map(node => node.props.children),
        tentative: screen.queryAllByText('Tentative').length,
      });
      const expected = {
        titles: action === 'Remove from plan' ? ['Cafe'] : action === 'Move later' ? ['Cafe', 'Museum'] : ['Museum', 'Cafe'],
        tentative: action === 'Mark as tentative' ? 1 : 0,
      };
      expect(shown()).toEqual(expected);
      await finishPoll(0, ...stops);
      expect(shown()).toEqual(expected);
      expect(polls).toHaveLength(2);
    });

    it.each(['timeline save', 'removal'])('a %s answered after the plan was opened anew leaves a form in it alone', async write => {
      let finish!: (row: unknown) => void;
      const held = () => new Promise(resolve => { finish = resolve; }) as never;
      jest.spyOn(planApi, 'updatePlanItem').mockImplementation(held);
      jest.spyOn(planApi, 'removePlanItem').mockImplementation(held);
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const buffer = { current: null };
      const view = await render(section(jest.fn().mockResolvedValue(answer(mine)), false, buffer));
      if (write === 'removal') {
        await fireEvent.press(await screen.findByText('Museum'));
        await fireEvent.press(await screen.findByText('Remove'));
        await act(async () => { void alert.mock.calls[0]![2]!.find(button => button.text === 'Remove')!.onPress!(); });
      } else {
        await fireEvent.press(await screen.findByLabelText('Options for Museum'));
        await pressHeld(screen.getByText('Mark as done'));
      }
      alert.mockClear();
      await view.rerender(<></>);
      const cafe = { ...mine, id: 'other', title: 'Cafe' };
      await view.rerender(section(jest.fn().mockResolvedValue(answer(mine, cafe)), false, buffer));
      await fireEvent.press(await screen.findByLabelText('Options for Cafe'));
      await fireEvent.press(await screen.findByText('Edit / Reschedule'));
      await fireEvent.changeText(await screen.findByLabelText('Title'), 'Cafe at noon');
      await act(async () => { finish({ ...mine, status: 'done', updatedAt: saved.updatedAt }); });
      expect(alert).not.toHaveBeenCalled();
      expect(buffer.current).toMatchObject({ id: 'other', title: 'Cafe at noon' });
    });

    it('a timeline save answered after its stop was opened also reaches the open stop', async () => {
      let finish!: (row: unknown) => void;
      jest.spyOn(planApi, 'updatePlanItem').mockImplementation(() => new Promise(resolve => { finish = resolve as never; }));
      await render(section(jest.fn().mockResolvedValue(answer(mine)), false, { current: null }));
      await fireEvent.press(await screen.findByLabelText('Options for Museum'));
      await pressHeld(screen.getByText('Mark as done'));
      await fireEvent.press(screen.getByText('Museum'));
      await screen.findByLabelText('Close plan item');
      await act(async () => { finish({ ...mine, status: 'done', updatedAt: saved.updatedAt }); });
      expect(screen.queryByText(/^Mark\s+Done$/)).toBeNull();
      expect(screen.getByText(/^Mark\s+Tentative$/)).toBeTruthy();
    });

    it('still hides a stop that it brings as withheld', async () => {
      await openStop();
      await startPoll();
      await save();
      await finishPoll(0, slot);
      for (const text of ['Gallery', 'Front door', 'Secret garden']) expect(screen.queryByText(text)).toBeNull();
      expect(screen.getAllByText('Private plan')).toHaveLength(2);
      expect(polls).toHaveLength(2);
    });

    it.each(['timeline', 'open stop'])('a save from the %s answered after its stop was withheld does not show it again', async from => {
      let finish!: (row: unknown) => void;
      jest.spyOn(planApi, 'updatePlanItem').mockImplementation(() => new Promise(resolve => { finish = resolve as never; }));
      await render(section(jest.fn().mockResolvedValue(answer(mine)), false, { current: null }));
      if (from === 'timeline') {
        await fireEvent.press(await screen.findByLabelText('Options for Museum'));
        await pressHeld(screen.getByText('Mark as done'));
      } else {
        await fireEvent.press(await screen.findByText('Museum'));
        await screen.findByLabelText('Close plan item');
        await pressHeld(screen.getByText(/^Mark\s+Done$/));
      }
      await startPoll();
      await finishPoll(0, slot);
      await act(async () => { finish({ ...mine, status: 'done', updatedAt: saved.updatedAt }); });
      for (const text of ['Museum', 'Side door', 'Secret garden']) expect(screen.queryByText(text)).toBeNull();
      expect(screen.getAllByText('Private plan')).toHaveLength(from === 'timeline' ? 1 : 2);
      // The next complete read decides.
      await startPoll();
      await finishPoll(1, saved);
      expect(screen.getAllByText('Gallery').length).toBeGreaterThan(0);
    });

    it('a stop whose save answers that it is hidden from the viewer leaves the plan', async () => {
      const cafe = { ...mine, id: 'other', title: 'Cafe' };
      await openStop(jest.fn().mockResolvedValue(answer(mine, cafe)));
      await save({ id: 'stop', tripId: 'trip', privacyScope: 'only_me', hidden: true });
      expect(screen.queryByLabelText('Close plan item')).toBeNull();
      expect(screen.queryByText('Museum')).toBeNull();
      expect(screen.getByText('Cafe')).toBeTruthy();
    });

    it.each([true, false])('keeps a stop that was just added and opened, once (the read already had it: %s)', async had => {
      const added = { ...mine, id: 'new', title: 'Pier', notes: 'By the water' };
      let finish!: (row: unknown) => void;
      jest.spyOn(planApi, 'createPlanItem').mockImplementation(() => new Promise(resolve => { finish = resolve as never; }));
      await render(section(jest.fn().mockResolvedValue(answer(mine)), false, { current: null }));
      await screen.findByText('Museum');
      await fireEvent.press(screen.getByText('Add'));
      await fireEvent.changeText(await screen.findByPlaceholderText('e.g. Dinner at Anzani'), 'Pier');
      await startPoll();
      await pressHeld(screen.getByText('Add to Trip Plan'));
      if (had) await finishPoll(0, mine, added);
      await act(async () => { finish(added); });
      expect(screen.getAllByText('Pier')).toHaveLength(1);
      await fireEvent.press(screen.getByText('Pier'));
      expect(await screen.findByText('By the water')).toBeTruthy();
      if (!had) await finishPoll(0, mine);
      expect(screen.getByText('By the water')).toBeTruthy();
      expect(screen.getAllByText('Pier')).toHaveLength(2);
    });
  });

  it.each(['form', 'status button'])('a save finished by the %s after access was refused does not open the stop again', async by => {
    let finish!: (item: unknown) => void;
    const save = jest.spyOn(planApi, 'updatePlanItem').mockImplementation(() => new Promise(resolve => { finish = resolve as never; }));
    const mine = { ...place, creatorId: 'viewer' };
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      const view = await openDetails(mine);
      if (by === 'form') {
        await fireEvent.press(screen.getByText('Edit'));
        await fireEvent.changeText(await screen.findByLabelText('Title'), 'Gallery');
        await fireEvent.press(await screen.findByLabelText('Save changes'));
      } else {
        // The button waits for its own save, so a press through fireEvent would not return here.
        let button = screen.getByText(/^Mark\s+Done$/).parent!;
        while (!button.props.onClick) button = button.parent!;
        await act(async () => { void button.props.onClick({ stopPropagation() {} }); });
      }
      expect(save).toHaveBeenCalledTimes(1);
      await view.rerender(section(jest.fn().mockRejectedValue(new TripPlanReadError(403, null)), false, { current: null }));
      await screen.findByText('Members-only');
      await act(async () => { finish({ ...mine, status: 'done' }); });
      expect(screen.queryByLabelText('Close plan item')).toBeNull();
      expect(screen.queryByText('Museum')).toBeNull();
    } finally { save.mockRestore(); alert.mockRestore(); }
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
