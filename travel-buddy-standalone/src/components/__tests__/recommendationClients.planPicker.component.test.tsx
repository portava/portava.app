/**
 * PlanPickerController — a trip add belongs to the card and the account that
 * opened it. The provider is mounted above every screen and outlives both, so a
 * late add, a late trip list or an earlier account must not act on the sheet
 * that is open now.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: the sheet is a Modal and success starts a toast; both are replaced with
// synchronous stand-ins so neither outlives a test.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const R = require('react');
  const MockModal = ({ children, visible }: { children?: React.ReactNode; visible?: boolean }) =>
    visible ? R.createElement(actual.View, { testID: 'picker-sheet' }, children) : null;
  const immediate = () => ({ start: (cb?: (r: { finished: boolean }) => void) => cb?.({ finished: true }), stop() {}, reset() {} });
  const MockAnimated = Object.assign({}, actual.Animated, { timing: immediate, spring: immediate, loop: immediate });
  return new Proxy(actual, { get(target, prop, receiver) {
    if (prop === 'Modal') return MockModal;
    if (prop === 'ActivityIndicator') return () => null;
    if (prop === 'Animated') return MockAnimated;
    return Reflect.get(target, prop, receiver);
  } });
});

const mockReportTripAdd = jest.fn();
// NOTE: intentionally exhaustive — the wire is covered by useRankOutcome's own suites.
jest.mock('../../hooks/useRankOutcome.ts', () => ({ useRankOutcome: () => ({ reportTripAdd: mockReportTripAdd }) }));

const mockTrips = jest.fn();
const mockAddPlace = jest.fn();
const mockCreateItem = jest.fn();
jest.mock('../../features/trips/planning/tripPlan.ts', () => ({
  ...jest.requireActual('../../features/trips/planning/tripPlan.ts'),
  fetchPlanEditableTrips: () => mockTrips(),
  addPlaceToPlan: (...args: unknown[]) => mockAddPlace(...args),
  createPlanItem: (...args: unknown[]) => mockCreateItem(...args),
}));

const mockSession: { userId: string | null; isAuthed: boolean } = { userId: 'traveler-a', isAuthed: true };
// NOTE: intentional stub — the signed-in account is the input under test.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ ...mockSession }) }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentional stub — the native date picker is not under test.
jest.mock('../DateTimePickerField', () => ({ DatePickerField: () => null }));
// NOTE: intentional stub — lock handling is not under test.
jest.mock('../itinerary/LockTypeSelector.tsx', () => ({ LockTypeSelector: () => null }));

import { PlanPickerControllerProvider, usePlanPicker, type PlanPickerSource } from '../PlanPickerController.tsx';

let picker: ReturnType<typeof usePlanPicker>;
function Probe() { picker = usePlanPicker(); return null; }
const tree = () => <PlanPickerControllerProvider><Probe /></PlanPickerControllerProvider>;
const card = (id: string): PlanPickerSource => ({
  id, type: 'place', title: `Card ${id}`, rankSurface: 'discovery', rankRecommendationId: `exposure-of-${id}`,
});
const trip = (id: string) => ({ id, title: `Trip ${id}`, destinationCity: 'Cebu' });
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const open = (id: string) => act(async () => picker.open(card(id)));
// The press handler's own promise stays pending while an add is in flight, so it is not awaited.
const press = (label: string) => act(async () => { void fireEvent.press(screen.getByText(label)); });
async function switchTo(view: Awaited<ReturnType<typeof render>>, userId: string | null) {
  mockSession.userId = userId; mockSession.isAuthed = userId !== null;
  await view.rerender(tree()); await act(async () => {});
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSession.userId = 'traveler-a'; mockSession.isAuthed = true;
  mockTrips.mockImplementation(async () => [trip('one')]);
  mockAddPlace.mockImplementation(async () => ({ id: 'item' }));
  mockCreateItem.mockImplementation(async () => ({ id: 'item' }));
});

it('a late add for the first card leaves the second card\'s sheet open', async () => {
  const adding = deferred<{ id: string }>();
  mockAddPlace.mockImplementationOnce(() => adding.promise);
  await render(tree());
  await open('first'); await press('Trip one'); await press('Add to Plan');
  await open('second');
  await act(async () => adding.resolve({ id: 'item' }));
  expect(screen.queryByTestId('picker-sheet')).toBeTruthy();
  expect(screen.getByText('Card second')).toBeTruthy();
  expect(picker.isAdded('first')).toBe(true);
  expect(picker.isAdded('second')).toBe(false);
  expect(mockReportTripAdd.mock.calls).toEqual([['first', 'exposure-of-first']]);
});

it('the second card can be added while the first is still in flight, each under its own exposure', async () => {
  const adding = deferred<{ id: string }>();
  mockAddPlace.mockImplementationOnce(() => adding.promise);
  await render(tree());
  await open('first'); await press('Trip one'); await press('Add to Plan');
  await open('second'); await press('Trip one'); await press('Add to Plan');
  expect(mockAddPlace.mock.calls.map(call => call[0])).toEqual(['first', 'second']);
  await act(async () => adding.resolve({ id: 'item' }));
  expect(mockReportTripAdd.mock.calls).toEqual([['second', 'exposure-of-second'], ['first', 'exposure-of-first']]);
});

it('a late failure names the first card and is not shown as the second card\'s error', async () => {
  const adding = deferred<{ id: string }>();
  mockAddPlace.mockImplementationOnce(() => adding.promise);
  await render(tree());
  await open('first'); await press('Trip one'); await press('Add to Plan');
  await open('second');
  await act(async () => adding.reject(new Error('500 server exploded')));
  expect(screen.queryByText('500 server exploded')).toBeNull();
  expect(screen.getByText('Couldn\'t add "Card first". Please try again.')).toBeTruthy();
  expect(mockReportTripAdd).not.toHaveBeenCalled();
});

it('an account switch closes the sheet and forgets the first account\'s added cards', async () => {
  const view = await render(tree());
  await open('first'); await press('Trip one'); await press('Add to Plan');
  expect(picker.isAdded('first')).toBe(true);
  await open('second');
  await screen.findByText('Trip one');
  await switchTo(view, 'traveler-b');
  expect(picker.isAdded('first')).toBe(false);
  expect(screen.queryByTestId('picker-sheet')).toBeNull();
  expect(screen.queryByText('Trip one')).toBeNull();
});

it('the first account\'s late trip list is never offered to the second account', async () => {
  const listA = deferred<unknown[]>();
  mockTrips.mockImplementationOnce(() => listA.promise).mockImplementation(async () => [trip('of-b')]);
  const view = await render(tree());
  await open('first');
  await switchTo(view, 'traveler-b');
  await open('first');
  await screen.findByText('Trip of-b');
  await act(async () => listA.resolve([trip('of-a')]));
  expect(screen.queryByText('Trip of-a')).toBeNull();
  expect(screen.getByText('Trip of-b')).toBeTruthy();
});

it('an add that outlives its account neither falls back to a second write nor marks the next account', async () => {
  const adding = deferred<{ id: string }>();
  mockAddPlace.mockImplementationOnce(() => adding.promise);
  const view = await render(tree());
  await open('first'); await press('Trip one'); await press('Add to Plan');
  await switchTo(view, 'traveler-b');
  await act(async () => adding.reject(new Error('404 no place')));
  expect(mockCreateItem).not.toHaveBeenCalled();
  expect(mockReportTripAdd).not.toHaveBeenCalled();
  expect(picker.isAdded('first')).toBe(false);
});

it('control: one account adding one card closes its sheet and reports it once', async () => {
  await render(tree());
  await open('first'); await press('Trip one'); await press('Add to Plan');
  expect(screen.queryByTestId('picker-sheet')).toBeNull();
  expect(picker.isAdded('first')).toBe(true);
  expect(mockReportTripAdd.mock.calls).toEqual([['first', 'exposure-of-first']]);
});
