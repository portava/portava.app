/**
 * The trip page says in words what the trip's map shows (TripMapLayersCard). Here: the viewer's own layover, with the way
 * into it, and the one the map has to leave out (census-trips TR425).
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';

import { comeBack, leave } from '../../layover/__tests__/pageFocus.ts';
import { TripMapLayersCard } from '../TripMapLayersCard.tsx';
import { PROJECTION_LAYERS, type Layer, type MapPoint, type TripMapProjection } from '../tripMapProjection.ts';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useFocusEffect: (effect: () => void) => jest.requireActual('../../layover/__tests__/pageFocus.ts').useFocusEffect(effect) }));
beforeEach(() => { comeBack(); });
afterEach(() => { jest.useRealTimers(); });

const SESSION = '50000000-0000-4000-8000-000000000001';
/** Tomorrow, for six hours. */
const LAYOVER: MapPoint = {
  id: SESSION, kind: 'layover', lat: 51.47, lng: -0.4543, label: 'London (LHR)',
  meta: { sessionId: SESSION, startsAt: new Date(Date.now() + 24 * 3_600_000).toISOString(), endsAt: new Date(Date.now() + 30 * 3_600_000).toISOString(), underWay: false, iata: 'LHR' },
};
const ok = (...items: MapPoint[]): Layer<MapPoint> => ({ status: 'ok', items });

const projection = (over: Record<string, unknown> = {}): TripMapProjection => ({
  tripId: 't1', sourceTripVersion: 7, ...Object.fromEntries(PROJECTION_LAYERS.map((k) => [k, ok()])), layoversNotDrawn: [], ...over,
}) as unknown as TripMapProjection;
const show = async (p: TripMapProjection, openLayover?: (id: string) => void) => {
  await render(<TripMapLayersCard tripId="t1" load={async () => ({ state: 'ok', projection: p })} openLayover={openLayover} />);
  await waitFor(() => expect(screen.queryByTestId('trip-map-layers-loading')).toBeNull());
};

it('says the layover as its marker does, counts it among the things on the map, and opens it', async () => {
  const push = jest.spyOn(router, 'push').mockImplementation(() => {});
  await show(projection({ safetyPoints: ok(LAYOVER), stage: ok({ id: 's', kind: 'stage', lat: 35.7, lng: 139.8, label: 'city' }) }));
  expect(screen.getByText('Your layover in London (LHR)')).toBeTruthy();
  expect(screen.getByText('On the map at its airport.')).toBeTruthy();
  expect(screen.getByText(/2 things on this trip's map/)).toBeTruthy();
  await fireEvent.press(screen.getByTestId(`trip-map-layover-${SESSION}`));
  expect(push.mock.calls).toEqual([[`/layover/${SESSION}`]]);
  push.mockRestore();
});

it('says when it is under way', async () => {
  await show(projection({ safetyPoints: ok({ ...LAYOVER, meta: { ...LAYOVER.meta, underWay: true } }) }));
  expect(screen.getByText('Under way now. On the map at its airport.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Your layover in London (LHR), under way now, on the map at its airport. Open layover' })).toBeTruthy();
});

/** Under way, and it ends so many minutes from now. */
const running = (minutes: number): MapPoint => ({ ...LAYOVER, meta: { ...LAYOVER.meta, underWay: true, startsAt: new Date(Date.now() - 3_600_000).toISOString(), endsAt: new Date(Date.now() + minutes * 60_000).toISOString() } });
const STAGE: MapPoint = { id: 's', kind: 'stage', lat: 35.7, lng: 139.8, label: 'city' };

it('one that ends while the page stays open is not said to be under way any more, nor counted', async () => {
  jest.useFakeTimers();
  const p = projection({ safetyPoints: ok(running(1)), stage: ok(STAGE) });
  await render(<TripMapLayersCard tripId="t1" load={async () => ({ state: 'ok', projection: p })} />);
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByText('Under way now. On the map at its airport.')).toBeTruthy();
  expect(screen.getByText(/2 things on this trip's map/)).toBeTruthy();
  await act(async () => { jest.advanceTimersByTime(61_000); });
  expect(screen.queryByText(/layover|under way/i)).toBeNull();
  expect(screen.getByText(/1 thing on this trip's map/)).toBeTruthy();
});

it('one that was ended on its own page is gone when the viewer comes back, and one that was started is there', async () => {
  let now = projection({ safetyPoints: ok(running(300)) });
  await render(<TripMapLayersCard tripId="t1" load={async () => ({ state: 'ok', projection: now })} />);
  await waitFor(() => expect(screen.getByText('Your layover in London (LHR)')).toBeTruthy());
  await act(async () => { leave(); });
  now = projection();
  await act(async () => { comeBack(); });
  expect(screen.toJSON()).toBeNull();
  await act(async () => { leave(); });
  now = projection({ safetyPoints: ok(running(300)) });
  await act(async () => { comeBack(); });
  expect(screen.getByText('Your layover in London (LHR)')).toBeTruthy();
  expect(screen.getByText(/1 thing on this trip's map/)).toBeTruthy();
});

it('one that the map leaves out is said, also when there is nothing else to say', async () => {
  await show(projection({ layoversNotDrawn: [{ id: SESSION, label: 'Nowhere (QQQ)', iata: 'QQQ', reason: 'airport_has_no_known_position' }] }));
  expect(screen.getByText('Your layover in Nowhere (QQQ) is not on the map')).toBeTruthy();
  expect(screen.getByText('No position is known for its airport.')).toBeTruthy();
  expect(screen.queryByText('On the map at its airport.')).toBeNull();
});

it('a layer that could not be read is named, and no layover is claimed or denied', async () => {
  await show(projection({ safetyPoints: { status: 'unread', reason: 'your layovers on this trip could not be read' } }));
  expect(screen.getByText(/Safety points could not be read/)).toBeTruthy();
  expect(screen.queryByText(/layover/i)).toBeNull();
});

it('nobody without a layover, and nobody with an older server, sees a word more than before', async () => {
  for (const p of [projection(), projection({ layoversNotDrawn: undefined })]) {
    await show(p);
    expect(screen.toJSON()).toBeNull();
    await screen.unmount();
  }
  await show(projection({ layoversNotDrawn: undefined, safetyPoints: ok({ id: 'seg:from', kind: 'transport_endpoint', lat: 1, lng: 2, label: null }) }));
  expect(screen.getByText(/1 thing on this trip's map/)).toBeTruthy();
  expect(screen.queryByText(/layover/i)).toBeNull();
});
