/**
 * The two sheets that add to a plan: a day and an hour are chosen together, a meetup keeps its own time.
 *
 * @jest-environment ./src/jest.timeZoneEnv.js
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const R = require('react');
  const MockModal = ({ children, visible }: any) => (visible ? R.createElement(actual.View, null, children) : null);
  const immediate = () => ({ start: (cb?: (r: { finished: boolean }) => void) => cb?.({ finished: true }), stop() {}, reset() {} });
  const MockAnimated = Object.assign({}, actual.Animated, { timing: immediate, spring: immediate, loop: immediate });
  return new Proxy(actual, { get(target, prop, receiver) {
    if (prop === 'Modal') return MockModal;
    if (prop === 'ActivityIndicator') return () => null;
    if (prop === 'Animated') return MockAnimated;
    return Reflect.get(target, prop, receiver);
  } });
});
// NOTE: intentionally exhaustive — the wire is covered by useRankOutcome's own suites.
jest.mock('../../hooks/useRankOutcome.ts', () => ({ useRankOutcome: () => ({ reportTripAdd: () => {} }) }));
const mockAddPlace = jest.fn(async (..._args: unknown[]) => ({ id: 'item' }));
const mockCreate = jest.fn(async (..._args: unknown[]) => ({ id: 'item' }));
jest.mock('../../features/trips/planning/tripPlan.ts', () => ({
  ...jest.requireActual('../../features/trips/planning/tripPlan.ts'),
  fetchPlanEditableTrips: async () => [{ id: 't1', title: 'My trip', destinationCity: 'Hanoi' }],
  addPlaceToPlan: (...args: unknown[]) => mockAddPlace(...args),
  createPlanItem: (...args: unknown[]) => mockCreate(...args),
}));
// NOTE: intentional stub — the signed-in account is not under test.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'me', isAuthed: true }) }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
type Picker = { mode?: string; value: Date | null; onChange: (d: Date) => void };
let mockPickers: { day?: Picker; time?: Picker } = {};
// NOTE: intentional stub — the native picker is replaced by its props, so a test can choose a day or an hour.
jest.mock('../DateTimePickerField', () => ({
  DatePickerField: (props: Picker) => { mockPickers[props.mode === 'time' ? 'time' : 'day'] = props; return null; },
}));
// NOTE: intentional stub — lock handling is not under test.
jest.mock('../itinerary/LockTypeSelector.tsx', () => ({ LockTypeSelector: () => null }));

import { AddToPlanSheet } from '../AddToPlanSheet.tsx';
import { PlanPickerControllerProvider, usePlanPicker, type PlanPickerSource } from '../PlanPickerController.tsx';

let picker: ReturnType<typeof usePlanPicker>;
function Probe() { picker = usePlanPicker(); return null; }
const press = (label: string) => act(async () => { fireEvent.press(screen.getByText(label)); });
async function choose(source: PlanPickerSource) {
  await render(<PlanPickerControllerProvider><Probe /></PlanPickerControllerProvider>);
  await act(async () => picker.open(source));
  await press('My trip');
}
beforeEach(() => { jest.clearAllMocks(); mockPickers = {}; });

it('fills in the written day and hour of a source, and sends them as they were', async () => {
  // The night the clocks go forward in Los Angeles: that phone has no 02:30.
  await choose({ id: 'p1', type: 'place', title: 'Pho', confirmedTime: '2031-03-09T02:30:00' });
  expect([mockPickers.time!.value!.getHours(), mockPickers.time!.value!.getMinutes()]).toEqual([2, 30]);
  expect(mockPickers.day!.value!.getDate()).toBe(9);
  await press('Add to Plan');
  expect(mockAddPlace.mock.calls[0][2]).toMatchObject({ dayDate: '2031-03-09', startsAt: '2031-03-09T02:30:00' });
});

it('names the meetup\'s own time and offers no other: a picked one was never sent', async () => {
  await choose({ id: 'm1', type: 'meetup', title: 'Dinner', confirmedTime: '2031-05-10T19:00:00' });
  expect(screen.getByText("At the meetup's own time: Sat, May 10 · 7:00 PM.")).toBeTruthy();
  expect(mockPickers).toEqual({});
});

it('asks for a day instead of dropping the hour', async () => {
  await choose({ id: 'p1', type: 'place', title: 'Pho' });
  await act(async () => mockPickers.time!.onChange(new Date(2031, 6, 1, 20, 15)));
  await press('Add to Plan');
  expect(mockAddPlace).not.toHaveBeenCalled();
  expect(screen.getByText(/A time is saved together with its date/)).toBeTruthy();
});

it('the plan\'s own sheet asks for the day too', async () => {
  await render(<AddToPlanSheet visible tripId="t1" onClose={() => {}} onAdded={() => {}} prefill={{ title: 'Lunch' }} />);
  await act(async () => mockPickers.time!.onChange(new Date(2031, 6, 1, 20, 15)));
  await press('Add to Trip Plan');
  expect(mockCreate).not.toHaveBeenCalled();
  expect(screen.getByText(/A time is saved together with its date/)).toBeTruthy();
});
