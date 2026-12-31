/**
 * A stop of the plan can be withdrawn while its route is being built: the plan refreshes
 * underneath, or the server refuses the stop when the route is created.
 */
import React from 'react';
import { AccessibilityInfo, Alert } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { RouteBuilderSheet, type RouteStopDraft } from '../RouteBuilderSheet.tsx';
import { fetchOwnedApi } from '../../services/ownedApiRequest.ts';
import * as planApi from '../../features/trips/planning/tripPlan.ts';

type PickerProps = { visible: boolean; title: string; onSelect: (place: unknown) => void };
const mockPicker = jest.fn((_props: PickerProps) => null);
// NOTE: intentional stub — hands back a chosen place; the search has its own tests.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: (props: PickerProps) => mockPicker(props) }));
// NOTE: intentional stub — the transport; its session rules have their own tests.
jest.mock('../../services/ownedApiRequest.ts', () => ({ fetchOwnedApi: jest.fn() }));

const [museum, cafe, park] = ['Museum', 'Cafe', 'Park'].map((title, i): RouteStopDraft =>
  ({ id: `stop-${i}`, title, lat: i, lng: i, sourceType: 'plan_item', sourceId: `stop-${i}` })) as [RouteStopDraft, RouteStopDraft, RouteStopDraft];
const post = fetchOwnedApi as jest.Mock;
const onClose = jest.fn();
const onRouteCreated = jest.fn();
let spoken: jest.SpyInstance;
let alert: jest.SpyInstance;
let readPlan: jest.SpyInstance;

const sheet = (initialStops: RouteStopDraft[], visible = true) => (
  <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 44, bottom: 34, left: 0, right: 0 } }}>
    <RouteBuilderSheet visible={visible} onClose={onClose} onRouteCreated={onRouteCreated} tripId="trip" initialStops={initialStops} />
  </SafeAreaProvider>
);
const held = () => screen.queryAllByLabelText(/^Remove stop \d+: /).map(button => button.props.accessibilityLabel.replace(/^.*: /, ''));
const picker = (title: string) => mockPicker.mock.calls.map(([props]) => props).filter(props => props.title === title).at(-1)!;
const ONE = 'A stop was removed from this route because it is not available in the plan right now. If it becomes available again, it goes back in its place.';
const notices = () => screen.queryAllByText(/removed from this route/).map(line => line.props.children);
const announced = () => spoken.mock.calls.map(([message]) => message);

/** What the person arranged: a name, a style, a start point and a place of their own. */
async function arrange() {
  await fireEvent.changeText(screen.getByPlaceholderText('e.g. Saturday Night Out'), 'Day out');
  await fireEvent.press(screen.getByLabelText('Scenic'));
  await fireEvent.press(screen.getByText('Set starting location'));
  await act(async () => { picker('Set start point').onSelect({ name: 'Station', lat: 5, lng: 6 }); });
  await fireEvent.press(screen.getByText('Add a stop'));
  await act(async () => { picker('Add a stop').onSelect({ id: 'p', name: 'Bakery', lat: 7, lng: 8 }); });
}
function expectArrangementKept() {
  expect(screen.getByDisplayValue('Day out')).toBeTruthy();
  expect(screen.getByLabelText('Scenic').props.accessibilityState.checked).toBe(true);
  expect(screen.getByText('Station')).toBeTruthy();
  expect(held()).toContain('Bakery');
}

beforeEach(() => {
  jest.clearAllMocks();
  spoken = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  readPlan = jest.spyOn(planApi, 'fetchTripPlan').mockRejectedValue(new Error('offline'));
});
afterEach(() => { jest.restoreAllMocks(); });

describe('a stop is withdrawn while the builder is open', () => {
  it('stays open with everything the person arranged, and says that a stop was removed', async () => {
    const view = await render(sheet([museum, cafe]));
    await arrange();
    await fireEvent.press(screen.getByLabelText('Remove stop 2: Cafe'));
    expect(notices()).toEqual([]);
    await view.rerender(sheet([cafe]));
    expect(onClose).not.toHaveBeenCalled();
    expect(held()).toEqual(['Bakery']);
    expectArrangementKept();
    expect(notices()).toEqual([ONE]);
    expect(announced()).toEqual([ONE]);
    expect(ONE).not.toMatch(/Museum|hid|private|shared/i);
  });

  it('keeps an open place search, so that the person can add another stop', async () => {
    const view = await render(sheet([museum, cafe]));
    await fireEvent.press(screen.getByText('Add a stop'));
    await view.rerender(sheet([cafe]));
    expect(onClose).not.toHaveBeenCalled();
    expect(picker('Add a stop').visible).toBe(true);
    await act(async () => { picker('Add a stop').onSelect({ id: 'p', name: 'Bakery', lat: 7, lng: 8 }); });
    expect(held()).toEqual(['Cafe', 'Bakery']);
    expect(screen.getByLabelText('Generate Route').props.accessibilityState.disabled).toBe(false);
  });

  it('counts a second one, says nothing new for the same plan, and starts afresh when opened again', async () => {
    const view = await render(sheet([museum, cafe, park]));
    await view.rerender(sheet([cafe, park]));
    await view.rerender(sheet([{ ...cafe }, { ...park }]));
    expect(announced()).toEqual([ONE]);
    await view.rerender(sheet([park]));
    const both = '2 stops were removed from this route because they are not available in the plan right now. Any that become available again go back in their places.';
    expect(notices()).toEqual([both]);
    expect(announced()).toEqual([ONE, both]);
    await view.rerender(sheet([park], false));
    await view.rerender(sheet([park, cafe]));
    expect(held()).toEqual(['Park', 'Cafe']);
    expect(notices()).toEqual([]);
    expect(announced()).toHaveLength(2);
  });

  it('says nothing about a stop the person took out themself', async () => {
    const view = await render(sheet([museum, cafe, park]));
    await fireEvent.press(screen.getByLabelText('Remove stop 1: Museum'));
    await view.rerender(sheet([cafe, park]));
    expect(held()).toEqual(['Cafe', 'Park']);
    expect(notices()).toEqual([]);
    expect(announced()).toEqual([]);
  });

  it('does not speak about it once the person has closed the builder', async () => {
    const view = await render(sheet([museum, cafe, park]));
    await view.rerender(sheet([museum, cafe, park], false));
    await view.rerender(sheet([cafe, park], false));
    expect(announced()).toEqual([]);
    await view.rerender(sheet([cafe, park]));
    expect(held()).toEqual(['Cafe', 'Park']);
    expect(notices()).toEqual([]);
  });
});

describe('the plan shows a stop again', () => {
  it('puts it back in its old place, keeps the arrangement, and no longer says that one was removed', async () => {
    const view = await render(sheet([museum, cafe, park]));
    await arrange();
    await view.rerender(sheet([museum, park]));
    expect(held()).toEqual(['Museum', 'Park', 'Bakery']);
    expect(notices()).toEqual([ONE]);
    await view.rerender(sheet([museum, cafe, park]));
    expect(held()).toEqual(['Museum', 'Cafe', 'Park', 'Bakery']);
    expect(notices()).toEqual([]);
    expect(announced()).toEqual([ONE]);
    expectArrangementKept();
  });

  it('counts only the ones that are still out, and speaks again when one leaves again', async () => {
    const view = await render(sheet([museum, cafe, park]));
    await view.rerender(sheet([park]));
    expect(announced()).toHaveLength(1);
    await view.rerender(sheet([park, museum]));
    expect(held()).toEqual(['Museum', 'Park']);
    expect(notices()).toEqual([ONE]);
    expect(announced()).toHaveLength(1);
    await view.rerender(sheet([park]));
    expect(announced()).toHaveLength(2);
  });

  it('speaks when another stop leaves in the same refresh that brings the first one back', async () => {
    const view = await render(sheet([museum, cafe, park]));
    await view.rerender(sheet([cafe, park]));
    expect(announced()).toEqual([ONE]);
    await view.rerender(sheet([museum, park]));
    expect(held()).toEqual(['Museum', 'Park']);
    expect(notices()).toEqual([ONE]);
    expect(announced()).toEqual([ONE, ONE]);
  });

  it('keeps the order the person chose meanwhile, and never brings back a stop the person took out', async () => {
    const view = await render(sheet([museum, cafe, park]));
    await fireEvent.press(screen.getByLabelText('Remove stop 3: Park'));
    await fireEvent.press(screen.getByText('Add a stop'));
    await act(async () => { picker('Add a stop').onSelect({ id: 'p', name: 'Bakery', lat: 7, lng: 8 }); });
    await view.rerender(sheet([museum]));
    await fireEvent.press(screen.getByLabelText('Move stop 2, Bakery, up'));
    expect(held()).toEqual(['Bakery', 'Museum']);
    await view.rerender(sheet([museum, cafe, park]));
    expect(held()).toEqual(['Bakery', 'Cafe', 'Museum']);
  });
});

describe('the author changes a stop while the builder is open', () => {
  it('shows and sends the new title and place, in the order the person chose', async () => {
    post.mockResolvedValue({ ok: true, status: 201, json: async () => ({ plan: { id: 'route' }, stops: [], legs: [] }) });
    const view = await render(sheet([museum, cafe]));
    await arrange();
    await fireEvent.press(screen.getByLabelText('Move stop 1, Museum, down'));
    await view.rerender(sheet([{ ...museum, title: 'Gallery', lat: 40, lng: 41 }, cafe]));
    expect(held()).toEqual(['Cafe', 'Gallery', 'Bakery']);
    expectArrangementKept();
    expect(notices()).toEqual([]);
    await fireEvent.press(screen.getByLabelText('Generate Route'));
    expect(post.mock.calls[0]![1].body.stops).toMatchObject([
      { title: 'Cafe', lat: 1, lng: 1 }, { title: 'Gallery', lat: 40, lng: 41, sourceId: museum.id }, { title: 'Bakery', lat: 7, lng: 8 }]);
  });
});

describe('the server refuses a stop when the route is created', () => {
  const said = 'One or more stops are no longer available in the plan, so the route was not created. Check your stops and try again.';
  const refusal = { ok: false, status: 409, json: async () => ({ error: 'conflict', reason: 'TRIP_IDENTITY_STOP_NOT_IN_PLAN', message: said }) };
  const generate = async () => { await fireEvent.press(screen.getByLabelText('Generate Route')); };

  it('shows the refusal, takes the stop out after reading the plan, and the rest can be created', async () => {
    const created = { plan: { id: 'route' }, stops: [], legs: [] };
    post.mockResolvedValueOnce(refusal).mockResolvedValueOnce({ ok: true, status: 201, json: async () => created });
    readPlan.mockResolvedValue({ canEdit: true, items: [
      { id: museum.id, title: 'Private plan', lat: null, lng: null, status: 'planned' }, { ...cafe, status: 'planned' }] } as never);
    await render(sheet([museum, cafe]));
    await arrange();
    await generate();
    expect(post.mock.calls[0]![1].body.stops[0]).toMatchObject({ sourceType: 'plan_item', sourceId: museum.id });
    expect(alert.mock.calls).toEqual([['Route not created', said]]);
    expect(readPlan.mock.calls).toEqual([['trip']]);
    expect(onRouteCreated).not.toHaveBeenCalled();
    expect(held()).toEqual(['Cafe', 'Bakery']);
    expectArrangementKept();
    expect(notices()).toEqual([ONE]);
    await generate();
    expect(post.mock.calls[1]![1].body).toMatchObject({ title: 'Day out', routeStyle: 'scenic', stops: [{ title: 'Cafe' }, { title: 'Bakery' }] });
    expect(onRouteCreated).toHaveBeenCalledWith(created);
  });

  it('keeps the list when the plan cannot be read; the next plan refresh takes the stop out', async () => {
    post.mockResolvedValue(refusal);
    const view = await render(sheet([museum, cafe, park]));
    await generate();
    expect(alert.mock.calls).toEqual([['Route not created', said]]);
    expect(held()).toEqual(['Museum', 'Cafe', 'Park']);
    expect(screen.getByLabelText('Generate Route').props.accessibilityState.disabled).toBe(false);
    await view.rerender(sheet([cafe, park]));
    expect(held()).toEqual(['Cafe', 'Park']);
    expect(notices()).toEqual([ONE]);
  });

  it('asks the plan again while a stop is held back, and puts it back once the plan shows it', async () => {
    jest.useFakeTimers();
    try {
      const plan = (...stops: RouteStopDraft[]) => ({ canEdit: true, items: stops.map(stop => ({ ...stop, status: 'planned' })) }) as never;
      post.mockResolvedValue(refusal);
      readPlan.mockResolvedValueOnce(plan(cafe, park)).mockResolvedValueOnce(plan(cafe, park)).mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue(plan(museum, cafe, park));
      await render(sheet([museum, cafe, park]));
      await generate();
      expect(held()).toEqual(['Cafe', 'Park']);
      const wait = () => act(async () => { await jest.advanceTimersByTimeAsync(10_000); });
      await wait(); await wait();
      expect(held()).toEqual(['Cafe', 'Park']);
      expect(notices()).toEqual([ONE]);
      await wait();
      expect(held()).toEqual(['Museum', 'Cafe', 'Park']);
      expect(notices()).toEqual([]);
      await wait(); await wait();
      expect(readPlan).toHaveBeenCalledTimes(4);
    } finally { jest.useRealTimers(); }
  });

  it('a second refusal does not bring back the stop of the first', async () => {
    const plan = (...stops: RouteStopDraft[]) => ({ canEdit: true, items: stops.map(stop => ({ ...stop, status: 'planned' })) }) as never;
    post.mockResolvedValue(refusal);
    readPlan.mockResolvedValueOnce(plan(cafe, park)).mockResolvedValueOnce(plan(park));
    await render(sheet([museum, cafe, park]));
    await generate();
    await generate();
    expect(held()).toEqual(['Park']);
  });

  it('does not read the plan for another failure', async () => {
    post.mockResolvedValue({ ok: false, status: 503, json: async () => ({ error: 'degraded_unavailable', message: 'Try again shortly.' }) });
    await render(sheet([museum, cafe]));
    await generate();
    expect(alert.mock.calls).toEqual([['There was a problem', 'Try again shortly.']]);
    expect(readPlan).not.toHaveBeenCalled();
    expect(held()).toEqual(['Museum', 'Cafe']);
  });
});
