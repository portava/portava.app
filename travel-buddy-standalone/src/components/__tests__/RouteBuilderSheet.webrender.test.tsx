/**
 * The route builder in a browser (real react-native-web). There Alert.alert shows nothing and
 * AccessibilityInfo speaks nothing, so both messages about a withdrawn stop need another way.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { RouteBuilderSheet, type RouteStopDraft } from '../RouteBuilderSheet.tsx';
import { fetchOwnedApi } from '../../services/ownedApiRequest.ts';

// NOTE: intentional stub — the place search has its own tests.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));
// NOTE: intentional stub — the transport; its session rules have their own tests.
jest.mock('../../services/ownedApiRequest.ts', () => ({ fetchOwnedApi: jest.fn() }));
// NOTE: intentional stub — the plan read after a refusal; here it cannot be reached.
jest.mock('../../features/trips/planning/tripPlan.ts', () => ({ fetchTripPlan: jest.fn(async () => { throw new Error('offline'); }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const stop = (id: string): RouteStopDraft => ({ id, title: id, lat: 1, lng: 1, sourceType: 'plan_item', sourceId: id });
const post = fetchOwnedApi as jest.Mock;
const says = jest.fn();
const onRouteCreated = jest.fn();
let container: HTMLDivElement;
let root: Root;

const show = (stops: RouteStopDraft[]) => act(async () => {
  root.render(<RouteBuilderSheet visible onClose={jest.fn()} onRouteCreated={onRouteCreated} tripId="trip" initialStops={stops} />);
});
const generate = () => act(async () => { document.querySelector<HTMLElement>('[aria-label="Generate Route"]')!.click(); });
const live = () => Array.from(document.querySelectorAll('[aria-live="polite"]'));

beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(window, { alert: says });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

it('a screen reader is told that a stop was removed: the live region is there before its text', async () => {
  await show([stop('Museum'), stop('Cafe')]);
  const [region] = live();
  expect(region?.textContent).toBe('');
  await show([stop('Cafe')]);
  expect(live()).toEqual([region]);
  expect(region!.textContent).toBe('A stop was removed from this route because it is not available in the plan right now. If it becomes available again, it goes back in its place.');
});

it('a refused route is told to the person', async () => {
  post.mockResolvedValue({ ok: false, status: 409, json: async () => ({ reason: 'TRIP_IDENTITY_STOP_NOT_IN_PLAN', message: 'Check your stops.' }) });
  await show([stop('Museum'), stop('Cafe')]);
  await generate();
  expect(says.mock.calls).toEqual([['Route not created\nCheck your stops.']]);
  expect(onRouteCreated).not.toHaveBeenCalled();
});

it('a route that was created with a warning still opens', async () => {
  const route = { plan: { id: 'route' }, stops: [], legs: [], warnings: ['One long walk.'] };
  post.mockResolvedValue({ ok: true, status: 201, json: async () => route });
  await show([stop('Museum'), stop('Cafe')]);
  await generate();
  expect(says).toHaveBeenCalledTimes(1);
  expect(onRouteCreated.mock.calls).toEqual([[route]]);
});
