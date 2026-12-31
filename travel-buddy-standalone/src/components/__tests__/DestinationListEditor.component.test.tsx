import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
/**
 * DestinationListEditor — component tests.
 *
 * Covers:
 *  1. Renders the "Add stop" button with no rows initially.
 *  2. Add a destination row — picker opens, city selected, row appears.
 *  3. Remove a destination row — row hidden from list.
 *  4. Reorder in create mode — up-arrow swaps rows, no API call.
 *  5. Reorder in edit mode — calls reorderDestinations with new order.
 *  6. Edit mode add — calls addDestination when a city is picked.
 *
 * Key: all fireEvent calls must be awaited in RNTL v14 (they return Promises);
 * skipping await leaves state updates uncommitted and subsequent queries stale.
 *
 * For accessibility label queries, use screen.getAllByLabelText (RNTL v14 name
 * for what was accessibilityLabel in earlier versions).
 *
 * GlobalPlacePicker stub: all data is inlined in the factory with no external
 * variable refs — avoids temporal-dead-zone from jest.mock() hoisting.
 *
 * Run with:  pnpm test:component
 */

import React, { useState } from 'react';
import { Alert } from 'react-native';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { DestinationListEditor, type DestinationEntry } from '../trip/DestinationListEditor.tsx';

// NOTE: intentionally exhaustive — react-native-safe-area-context has native internals.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentionally exhaustive — GlobalPlacePicker pulls expo-location native
// internals. All city data is inlined (no external variable refs) so the hoisted
// factory never lands in the temporal dead zone.
jest.mock('../selectors/GlobalPlacePicker', () => {
  const ReactActual = jest.requireActual('react');
  const { Pressable, Text } = jest.requireActual('react-native');
  return {
    GlobalPlacePicker: ({ visible, onSelect, onClose }: any) =>
      visible
        ? ReactActual.createElement(
            Pressable,
            {
              testID: 'mock-place-picker',
              onPress: () => {
                onSelect({
                  id: 'p-tokyo', type: 'city', name: 'Tokyo',
                  displayName: 'Tokyo, Japan', country: 'Japan', city: 'Tokyo',
                  lat: 35.68, lng: 139.69,
                });
                onClose();
              },
            },
            ReactActual.createElement(Text, null, 'Pick city'),
          )
        : null,
  };
});

// NOTE: intentionally exhaustive — GlobalCalendarPicker pulls calendar native modules.
// The stub is interactive: when visible it renders a pressable that fires onConfirm
// with fixed dates (2025-06-01 → 2025-06-07) so date-change flows can be exercised.
jest.mock('../selectors/GlobalCalendarPicker', () => {
  const ReactActual = jest.requireActual('react');
  const { Pressable, Text } = jest.requireActual('react-native');
  return {
    GlobalCalendarPicker: ({ visible, onConfirm }: any) =>
      visible
        ? ReactActual.createElement(
            Pressable,
            {
              testID: 'mock-cal-picker',
              onPress: () => onConfirm({ start: '2025-06-01', end: '2025-06-07' }),
            },
            ReactActual.createElement(Text, null, 'Pick dates'),
          )
        : null,
  };
});

// NOTE: intentionally exhaustive — tripDestinations imports apiToken native deps.
jest.mock('../../services/tripDestinations', () => ({
  addDestination: jest.fn(),
  reorderDestinations: jest.fn(),
  deleteDestination: jest.fn(),
  patchDestination: jest.fn(),
}));

// ── Stateful wrapper so onChange propagates back into the component ───────────
function Wrapper({
  initialDestinations = [] as DestinationEntry[],
  tripId,
}: { initialDestinations?: DestinationEntry[]; tripId?: string }) {
  const [dests, setDests] = useState<DestinationEntry[]>(initialDestinations);
  return (
    <DestinationListEditor tripId={tripId} destinations={dests} onChange={setDests} />
  );
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('DestinationListEditor', () => {
  let mockAdd: jest.Mock;
  let mockReorder: jest.Mock;
  let mockDelete: jest.Mock;
  let mockPatch: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    const svc = require('../../services/tripDestinations.ts') as any;
    mockAdd = svc.addDestination;
    mockReorder = svc.reorderDestinations;
    mockDelete = svc.deleteDestination;
    mockPatch = svc.patchDestination;
    mockAdd.mockResolvedValue({
      id: 'dest-server-1', city: 'Tokyo', country: 'Japan', position: 1, created_at: '',
    });
    mockReorder.mockResolvedValue(true);
    mockDelete.mockResolvedValue(true);
    mockPatch.mockResolvedValue({ id: 'dest-server-99', city: 'Tokyo', arrival_date: '2025-06-01', departure_date: '2025-06-07' });
  });

  it('renders the Add stop button with no rows initially', async () => {
    const { getByTestId, queryByTestId } = await render(<Wrapper />);
    expect(getByTestId('add-destination')).toBeTruthy();
    expect(queryByTestId('remove-dest-0')).toBeNull();
  });

  it('adds a destination row when a city is picked (create mode)', async () => {
    const { getByTestId, getByRole, findByTestId, findByText } = await render(<Wrapper />);

    // Awaiting fireEvent is required in RNTL v14 — it returns a Promise and
    // the state update (setPlacePickerRow) only commits after the await.
    await fireEvent.press(getByTestId('add-destination'));

    // Picker appears after state commits — use async findBy to wait for it.
    const picker = await findByTestId('mock-place-picker');
    await fireEvent.press(picker);

    await findByText('Tokyo, Japan');
    expect(getByTestId('remove-dest-0')).toBeTruthy();
    for (const name of ['Pick city for stop 1', 'Remove stop 1', 'Add destination']) expect(getByRole('button', { name })).toBeTruthy();
    expect(getByRole('button', { name: 'Move destination 1 up' }).props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('removes a destination row', async () => {
    const { getByTestId, findByTestId, findByText, queryByText } = await render(<Wrapper />);

    await fireEvent.press(getByTestId('add-destination'));
    const picker = await findByTestId('mock-place-picker');
    await fireEvent.press(picker);
    await findByText('Tokyo, Japan');

    await fireEvent.press(getByTestId('remove-dest-0'));

    await waitFor(() => {
      expect(queryByText('Tokyo, Japan')).toBeNull();
    });
  });

  it('moves a stop up in create mode without calling the API', async () => {
    // Pre-populate so no picker presses needed — keeps press budget for the arrow.
    const initialDests: DestinationEntry[] = [
      { key: 'k1', city: 'Tokyo', country: 'Japan' },
      { key: 'k2', city: 'Paris', country: 'France' },
    ];

    await render(<Wrapper initialDestinations={initialDests} />);
    await screen.findByText('Tokyo, Japan');

    // RNTL v14 uses getAllByLabelText for accessibilityLabel queries.
    const moveUpBtns = screen.getAllByLabelText(/Move destination \d+ up/);
    await fireEvent.press(moveUpBtns[1]);

    expect(mockReorder).not.toHaveBeenCalled();
  });

  it('the handle is a button named with its stop, and a screen reader moves the stop with it instead of dragging', async () => {
    await render(<Wrapper tripId="trip-abc" initialDestinations={[
      { key: 'k1', id: 'dest-1', city: 'Tokyo', country: 'Japan' }, { key: 'k2', id: 'dest-2', city: 'Paris', country: 'France' }, { key: 'k3', id: 'dest-3', city: 'Rome', country: 'Italy' },
    ]} />);
    await screen.findByText('Tokyo, Japan');
    const handle = (name: string) => screen.getByRole('button', { name });
    const moves = (name: string) => handle(name).props.accessibilityActions.map((a: { label: string }) => a.label);
    expect([moves('Drag to reorder stop 1, Tokyo'), moves('Drag to reorder stop 2, Paris'), moves('Drag to reorder stop 3, Rome')]).toEqual([['Move down'], ['Move up', 'Move down'], ['Move up']]);
    await fireEvent(handle('Drag to reorder stop 3, Rome'), 'accessibilityAction', { nativeEvent: { actionName: 'up' } });
    await waitFor(() => expect(mockReorder).toHaveBeenCalledWith('trip-abc', ['dest-1', 'dest-3', 'dest-2']));
    expect(handle('Drag to reorder stop 2, Rome')).toBeTruthy();
  });

  it('calls reorderDestinations after reorder in edit mode', async () => {
    const initialDests: DestinationEntry[] = [
      { key: 'k1', id: 'dest-1', city: 'Tokyo', country: 'Japan' },
      { key: 'k2', id: 'dest-2', city: 'Paris', country: 'France' },
    ];

    await render(<Wrapper tripId="trip-abc" initialDestinations={initialDests} />);
    await screen.findByText('Tokyo, Japan');

    const moveUpBtns = screen.getAllByLabelText(/Move destination \d+ up/);
    await fireEvent.press(moveUpBtns[1]);

    await waitFor(() => {
      expect(mockReorder).toHaveBeenCalledWith('trip-abc', ['dest-2', 'dest-1']);
    });
  });

  it('calls deleteDestination with the correct destId when a server row is removed in edit mode', async () => {
    // Pre-populate with a row that already has a server ID (edit mode).
    const initialDests: DestinationEntry[] = [
      { key: 'k1', id: 'dest-server-99', city: 'Tokyo', country: 'Japan' },
    ];

    const { getByTestId, queryByText } = await render(
      <Wrapper tripId="trip-edit" initialDestinations={initialDests} />,
    );

    await screen.findByText('Tokyo, Japan');

    await fireEvent.press(getByTestId('remove-dest-0'));

    await waitFor(() => {
      expect(mockDelete).toHaveBeenCalledWith('trip-edit', 'dest-server-99');
    });

    // Row should also disappear from the UI.
    await waitFor(() => {
      expect(queryByText('Tokyo, Japan')).toBeNull();
    });
  });

  it('hides the row immediately on remove (optimistic) and fires DELETE in the background', async () => {
    // Pre-populate with a server row (edit mode).
    const initialDests: DestinationEntry[] = [
      { key: 'k1', id: 'dest-slow-99', city: 'Tokyo', country: 'Japan' },
    ];

    // Deferred promise — lets us verify DELETE fires before it resolves.
    let resolveDelete!: (v: boolean) => void;
    const deletePromise = new Promise<boolean>((res) => { resolveDelete = res; });
    mockDelete.mockReturnValue(deletePromise);

    const { getByTestId, queryByText } = await render(
      <Wrapper tripId="trip-slow" initialDestinations={initialDests} />,
    );

    await screen.findByText('Tokyo, Japan');

    // Fire the remove — the optimistic handler hides the row immediately.
    await fireEvent.press(getByTestId('remove-dest-0'));

    // Row should vanish instantly without waiting for the API.
    await waitFor(() => {
      expect(queryByText('Tokyo, Japan')).toBeNull();
    });

    // DELETE should have been fired in the background.
    expect(mockDelete).toHaveBeenCalledWith('trip-slow', 'dest-slow-99');

    // Resolving the deferred promise must not crash or resurface the row.
    resolveDelete(true);
    await waitFor(() => {
      expect(queryByText('Tokyo, Japan')).toBeNull();
    });
  });

  it('clears only the selected stop without reopening the date picker', async () => {
    await render(<Wrapper tripId="trip-patch" initialDestinations={[
      { key: 'stop', id: 'server-stop', city: 'Tokyo', country: 'Japan', arrivalDate: '2025-06-01', departureDate: '2025-06-07' },
    ]} />);
    await screen.findByText('Tokyo, Japan');
    const clear = screen.getByRole('button', { name: 'Clear dates for stop 1' });
    expectSeparateAction(clear);
    expectSeparateAction(screen.getByRole('button', { name: 'Pick dates for stop 1' }));
    await fireEvent.press(clear);
    expect(mockPatch).toHaveBeenCalledWith('trip-patch', 'server-stop', { arrivalDate: null, departureDate: null });
    expect(screen.queryByTestId('mock-cal-picker')).toBeNull();
  });

  it('calls patchDestination with correct destId and dates when dates are changed on a server row', async () => {
    const initialDests: DestinationEntry[] = [
      { key: 'k1', id: 'dest-server-99', city: 'Tokyo', country: 'Japan' },
    ];

    await render(<Wrapper tripId="trip-patch" initialDestinations={initialDests} />);
    await screen.findByText('Tokyo, Japan');

    // Open the date picker for the first row
    const dateBtn = screen.getAllByLabelText(/Pick dates for stop/)[0];
    await fireEvent.press(dateBtn);

    // The mock calendar picker fires onConfirm({ start, end }) when pressed
    const calPicker = await screen.findByTestId('mock-cal-picker');
    await fireEvent.press(calPicker);

    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalledWith(
        'trip-patch',
        'dest-server-99',
        { arrivalDate: '2025-06-01', departureDate: '2025-06-07' },
      );
    });
  });

  it('calls addDestination when a city is picked in edit mode', async () => {
    const { getByTestId, findByTestId, findByText } = await render(
      <Wrapper tripId="trip-xyz" />,
    );

    await fireEvent.press(getByTestId('add-destination'));
    const picker = await findByTestId('mock-place-picker');
    await fireEvent.press(picker);

    await findByText('Tokyo, Japan');

    await waitFor(() => {
      expect(mockAdd).toHaveBeenCalledWith(
        'trip-xyz',
        expect.objectContaining({ city: 'Tokyo', country: 'Japan' }),
      );
    });
  });

  describe('what the server did not take is not shown as saved', () => {
    const two: DestinationEntry[] = [
      { key: 'k1', id: 'dest-1', city: 'Lisbon', country: 'Portugal' },
      { key: 'k2', id: 'dest-2', city: 'Paris', country: 'France' },
    ];
    const cities = () => screen.getAllByLabelText(/^Pick city for stop/).map((row) => (row.children[0] as { children: unknown[] }).children.join(''));
    let said: jest.SpyInstance;
    beforeEach(() => { said = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
    afterEach(() => { said.mockRestore(); });
    const pick = async (stop: number) => {
      await fireEvent.press(screen.getByLabelText(`Pick city for stop ${stop}`));
      await fireEvent.press(await screen.findByTestId('mock-place-picker'));
    };

    it('another city for a saved stop takes the place of the old one', async () => {
      await render(<Wrapper tripId="t" initialDestinations={two} />);
      await pick(1);
      await screen.findByText('Tokyo, Japan');
      expect(mockAdd).toHaveBeenCalledWith('t', expect.objectContaining({ city: 'Tokyo', position: 1 }));
      expect(mockDelete.mock.calls).toEqual([['t', 'dest-1']]);
      await waitFor(() => expect(mockReorder).toHaveBeenCalledWith('t', ['dest-server-1', 'dest-2']));
      expect(cities()).toEqual(['Tokyo, Japan', 'Paris, France']);
      expect(said).not.toHaveBeenCalled();
    });

    it.each([
      ['the new stop was refused', () => mockAdd.mockResolvedValue(null), []],
      ['the server did not answer', () => mockAdd.mockRejectedValue(new Error('Network request failed')), []],
      ['the old stop could not go', () => mockDelete.mockResolvedValueOnce(false), [['t', 'dest-1'], ['t', 'dest-server-1']]],
    ])('the old city stays: %s', async (_why, arrange, deleted) => {
      arrange();
      await render(<Wrapper tripId="t" initialDestinations={two} />);
      await pick(1);
      await waitFor(() => expect(said).toHaveBeenCalledWith('Could not save this stop', expect.any(String)));
      expect(cities()).toEqual(['Lisbon, Portugal', 'Paris, France']);
      expect(mockDelete.mock.calls).toEqual(deleted);
    });

    it('a stop that could not be removed comes back', async () => {
      mockDelete.mockResolvedValue(false);
      await render(<Wrapper tripId="t" initialDestinations={two} />);
      await fireEvent.press(screen.getByTestId('remove-dest-0'));
      await waitFor(() => expect(said).toHaveBeenCalledWith('Could not remove this stop', expect.any(String)));
      expect(cities()).toEqual(['Lisbon, Portugal', 'Paris, France']);
    });

    it('two quick moves are judged by the last answer: a first one that was lost does not undo a second one that was saved', async () => {
      const answer: ((saved: boolean) => void)[] = [];
      mockReorder.mockImplementation(() => new Promise<boolean>((done) => { answer.push(done); }));
      await render(<Wrapper tripId="t" initialDestinations={[
        { key: 'k1', id: 'd1', city: 'Tokyo' }, { key: 'k2', id: 'd2', city: 'Paris' }, { key: 'k3', id: 'd3', city: 'Rome' },
      ]} />);
      const order = () => screen.getAllByRole('button', { name: /^Drag to reorder/ }).map((b) => String(b.props.accessibilityLabel).split(', ')[1]);
      const move = (which: string) => act(async () => { void fireEvent.press(screen.getByLabelText(`Move destination ${which}`)); }); // not waited for: the answer comes later
      await move('3 up'); await move('2 up');
      expect(order()).toEqual(['Rome', 'Tokyo', 'Paris']);
      await act(async () => { answer[1]!(true); });
      await act(async () => { answer[0]!(false); });
      expect(order()).toEqual(['Rome', 'Tokyo', 'Paris']);
      expect(said).not.toHaveBeenCalled();
      await move('1 down'); await move('2 down');
      await act(async () => { answer[2]!(true); });
      await act(async () => { answer[3]!(false); });
      expect(order()).toEqual(['Tokyo', 'Rome', 'Paris']); // what the server has: the first of the two
      expect(said).toHaveBeenCalledTimes(1);
      await move('1 down'); await move('2 down');
      await act(async () => { answer[4]!(false); });
      await act(async () => { answer[5]!(false); });
      expect(order()).toEqual(['Tokyo', 'Rome', 'Paris']); // neither was saved
      expect(said).toHaveBeenCalledTimes(2);
    });

    it('an order that was refused goes back', async () => {
      mockReorder.mockResolvedValue(false);
      await render(<Wrapper tripId="t" initialDestinations={two} />);
      await fireEvent.press(screen.getAllByLabelText(/Move destination \d+ up/)[1]);
      await waitFor(() => expect(said).toHaveBeenCalledWith('Could not save the new order', expect.any(String)));
      expect(cities()).toEqual(['Lisbon, Portugal', 'Paris, France']);
    });

    it('dates that were refused are not shown', async () => {
      mockPatch.mockResolvedValue(null);
      await render(<Wrapper tripId="t" initialDestinations={two} />);
      await fireEvent.press(screen.getByLabelText('Pick dates for stop 1'));
      await fireEvent.press(await screen.findByTestId('mock-cal-picker'));
      await waitFor(() => expect(said).toHaveBeenCalledWith('Could not save these dates', expect.any(String)));
      expect(screen.queryByText(/Jun/)).toBeNull();
    });
  });
});
