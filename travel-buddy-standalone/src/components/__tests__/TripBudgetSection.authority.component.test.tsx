// Keep the native Modal animation out of these tests. Exercise the actual budget service,
// observed session and request transport through a synthetic HTTP boundary.
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const R = require('react');
  const Modal = ({ children, visible }: any) => visible ? R.createElement(actual.View, null, children) : null;
  const Indicator = () => null;
  return new Proxy(actual, {
    get(target, prop, receiver) {
      if (prop === 'Modal') return Modal;
      if (prop === 'ActivityIndicator') return Indicator;
      return Reflect.get(target, prop, receiver);
    },
  });
});

import React from 'react';
import { act, render, fireEvent, waitFor } from '@testing-library/react-native';
import { TripBudgetSection } from '../trip/TripBudgetSection.tsx';
import { setDiscoveryViewerFromSession, invalidateDiscoveryCaches } from '../../services/discoveryViewerScope.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../services/apiToken.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { fetchManualBudget, updateManualBudget, runBudgetSandbox } from '../../services/tripIntel.ts';

const prior = { fetch: global.fetch, base: process.env.EXPO_PUBLIC_API_BASE_URL };
const estimate = {
  available: true, currency: 'USD', days: 3, tier: 'mid', confidence: 'high', assumptions: [],
  perDay: { low: 10, mid: 20, high: 30 }, total: { low: 30, mid: 60, high: 90 },
};
const manual = (id: string, total = 1537) => ({ trip_id: id, currency: 'USD', total_budget: total });
const response = (data: unknown) => ({ ok: true, status: 200, json: async () => data });
function gate<T>() {
  let release!: (data: T) => void;
  const promise = new Promise<T>(resolve => { release = resolve; });
  return { release, promise };
}
const http = jest.fn();
const budget = (tripId: string, privileged: boolean, homeCurrency?: string) => (
  <TripBudgetSection tripId={tripId} isOwnerOrCohost={privileged} isOwner={privileged} homeCurrency={homeCurrency} />
);
const paths = () => http.mock.calls.map(([url]) => new URL(url).pathname.split('/').pop());
const replies = (url: string) => url.includes('/cost-estimate')
  ? response({ estimate }) : response({ budget: manual('first') });

beforeEach(() => {
  setDiscoveryViewerFromSession('reader');
  seedObservedOwnerSession('reader', 'session');
  const access_token = observedOwnerAccessToken('reader', 'session');
  _setTestSupabase({ auth: { getSession: async () => ({
    data: { session: { access_token, expires_at: Math.floor(Date.now() / 1000) + 3600 } },
  }) } } as any);
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  http.mockReset().mockImplementation(async (url: string) => replies(url));
  global.fetch = http;
});
afterEach(() => {
  global.fetch = prior.fetch;
  if (prior.base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = prior.base;
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  _resetTestSupabase();
});

it('loads one member estimate while the co-host role resolves and rechecks a regrant', async () => {
  const screen = await render(budget('first', false));
  await screen.findByText('AI cost estimate');
  expect(paths()).toEqual(['cost-estimate']);
  await screen.rerender(budget('first', true));
  await screen.findByText('$1,537');
  await screen.rerender(budget('first', false));
  expect(screen.queryByText('$1,537')).toBeNull();
  const later = gate<unknown>();
  http.mockImplementation(async (url: string) => url.endsWith('/budget') ? later.promise : replies(url));
  await screen.rerender(budget('first', true));
  expect(screen.queryByText('$1,537')).toBeNull();
  expect(screen.queryByLabelText('Edit trip budget')).toBeNull();
  await act(async () => later.release(response({ budget: manual('first', 2030) })));
  await screen.findByText('$2,030');
  expect(paths()).toEqual(['cost-estimate', 'budget', 'budget']);
});

it('keeps the member estimate independent of a delayed private read', async () => {
  const later = gate<unknown>();
  http.mockImplementation(async (url: string) => url.endsWith('/budget') ? later.promise : replies(url));
  const screen = await render(budget('first', true));
  await waitFor(() => expect(http).toHaveBeenCalledTimes(2));
  expect(screen.queryByText('AI cost estimate')).toBeTruthy();
  await screen.rerender(budget('first', false));
  await act(async () => later.release(response({ budget: manual('first') })));
  expect(screen.queryByText('$1,537')).toBeNull();
  expect(paths().filter(x => x === 'cost-estimate')).toHaveLength(1);
});

it('retires the previous currency and source together and uses one read per requested pair', async () => {
  http.mockImplementation(async (url: string) => response({ estimate, converted: url.includes('home=EUR')
    ? { ...estimate, currency: 'EUR', disclaimer: 'Fixture rate only' } : null }));
  const screen = await render(budget('first', false, 'EUR'));
  await screen.findByText(/EUR equivalent/);
  expect(screen.queryByText('Fixture rate only')).toBeTruthy();
  await screen.rerender(budget('second', false));
  await screen.findByText('AI cost estimate');
  expect(screen.queryByText(/EUR equivalent/)).toBeNull();
  expect(paths()).toEqual(['cost-estimate', 'cost-estimate']);
  expect(http.mock.calls[0][0]).toBe('https://api.test/api/trips/first/cost-estimate?home=EUR');
});

it('does not install the last trip’s delayed save on a different trip', async () => {
  const later = gate<unknown>();
  const screen = await render(budget('first', true));
  await fireEvent.press(await screen.findByText('$1,537'));
  const input = await screen.findByLabelText('Trip budget amount');
  await fireEvent.changeText(input, '2345');
  http.mockImplementation(async (url: string, options: RequestInit) => options.method === 'PUT'
    ? later.promise : url.endsWith('/budget') ? response({ budget: manual('second', 3200) }) : replies(url));
  // Leave the first save pending while the parent navigates.
  await act(async () => { void input.props.onBlur(); });
  await waitFor(() => expect(http.mock.calls.filter(([,o]) => o.method === 'PUT')).toHaveLength(1));
  await screen.rerender(budget('second', true));
  await waitFor(() => expect(http.mock.calls.some(([url]) => url.endsWith('/second/budget'))).toBe(true));
  await act(async () => later.release(response({ budget: manual('first', 2345) })));
  expect(screen.queryByText('$2,345')).toBeNull();
  expect(screen.queryByText('$3,200')).toBeTruthy();
});

it('does not accept a mismatched private budget or use an unconfirmed save as a receipt', async () => {
  expect(await fetchManualBudget('second')).toBeNull();
  expect(await updateManualBudget('second', { totalBudget: 1537 })).toBeNull();
  expect(await updateManualBudget('first', { totalBudget: 2200 })).toBeNull();
  expect(await updateManualBudget('first', { breakdown: { food: 120 } })).toBeNull();
});

it('withholds private data and sandbox results across a viewer change', async () => {
  const body = gate<unknown>();
  http.mockResolvedValue({ ok: true, status: 200, json: () => body.promise });
  const results = Promise.all([fetchManualBudget('first'), runBudgetSandbox('first', {})]);
  await waitFor(() => expect(http).toHaveBeenCalledTimes(2));
  invalidateDiscoveryCaches();
  body.release({ budget: manual('first'), sandbox: { available: true, gap: 103 } });
  expect(await results).toEqual([null, null]);
});

it('does not repeat the member read when the same traveler resolves as co-host', async () => {
  const screen = await render(budget('first', false));
  await screen.findByText('AI cost estimate');
  await screen.rerender(budget('first', true));
  await screen.findByText('$1,537');
  expect(paths()).toEqual(['cost-estimate', 'budget']);
});

it('shows the previous confirmed total after a failed save and keeps the draft for retry', async () => {
  const screen = await render(budget('first', true));
  await fireEvent.press(await screen.findByText('$1,537'));
  const input = await screen.findByLabelText('Trip budget amount');
  await fireEvent.changeText(input, '2345');
  http.mockResolvedValueOnce({ ok: false, status: 503 });
  await fireEvent(input, 'blur');
  expect(screen.queryByText('$1,537')).toBeTruthy();
  expect(screen.queryByText(/budget change was not confirmed/i)).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Edit trip budget'));
  const retry = await screen.findByLabelText('Trip budget amount');
  expect(retry.props.value).toBe('2345');
  http.mockResolvedValueOnce(response({ budget: manual('first', 2345) }));
  await fireEvent(retry, 'blur');
  await screen.findByText('$2,345');
  expect(screen.queryByText(/budget change was not confirmed/i)).toBeNull();
});

it('keeps the breakdown editor open until the requested categories and total are acknowledged', async () => {
  const screen = await render(budget('first', true));
  await fireEvent.press(await screen.findByText('+ Set breakdown by category'));
  await fireEvent.changeText(await screen.findByLabelText('food budget'), '320');
  http.mockResolvedValueOnce(response({ budget: { ...manual('first', 320), breakdown: { food: 100 } } }));
  await fireEvent.press(screen.getByText('Save breakdown'));
  expect(screen.getByLabelText('food budget').props.value).toBe('320');
  expect(screen.queryByText(/budget change was not confirmed/i)).toBeTruthy();
  http.mockResolvedValueOnce(response({ budget: { ...manual('first', 320), breakdown: { food: 320 } } }));
  await fireEvent.press(screen.getByText('Save breakdown'));
  await screen.findByText('$320');
  expect(screen.queryByLabelText('food budget')).toBeNull();
});

const writes = () => http.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET').map(([, init]) => JSON.parse(init.body));

it.each([['2345.50'], ['2345,50']])('a budget typed as %s is saved with its cents', async (typed) => {
  const screen = await render(budget('first', true));
  await fireEvent.press(await screen.findByText('$1,537'));
  const input = await screen.findByLabelText('Trip budget amount');
  await fireEvent.changeText(input, typed);
  await fireEvent(input, 'blur');
  expect(writes()).toEqual([expect.objectContaining({ totalBudget: 2345.5 })]);
});

it('what is no amount changes neither the budget nor a category', async () => {
  const screen = await render(budget('first', true));
  await fireEvent.press(await screen.findByText('$1,537'));
  const input = await screen.findByLabelText('Trip budget amount');
  await fireEvent.changeText(input, '2,34,5'); // "2,345" is read as thousands: see typedAmounts
  await fireEvent(input, 'blur');
  expect(screen.getByText(/budget change was not confirmed. Check the amount/i)).toBeTruthy();
  expect(screen.getByText('$1,537')).toBeTruthy();
  await fireEvent.press(screen.getByText('+ Set breakdown by category'));
  await fireEvent.changeText(await screen.findByLabelText('food budget'), '1.2.3');
  await fireEvent.press(screen.getByText('Save breakdown'));
  expect(screen.getByLabelText('food budget').props.value).toBe('1.2.3');
  expect(writes()).toEqual([]);
  await fireEvent.changeText(screen.getByLabelText('food budget'), '12,50');
  await fireEvent.press(screen.getByText('Save breakdown'));
  expect(writes()).toEqual([expect.objectContaining({ breakdown: { food: 12.5 } })]);
});

it('distinguishes a failed private read from a confirmed empty budget and retries only that read', async () => {
  let ready = false;
  http.mockImplementation(async (url: string) => url.endsWith('/budget')
    ? (ready ? response({ budget: null }) : { ok: false, status: 503 }) : replies(url));
  const screen = await render(budget('first', true));
  await screen.findByText('AI cost estimate');
  expect(screen.queryByLabelText('Edit trip budget')).toBeNull();
  expect(screen.queryByText('+ Set breakdown by category')).toBeNull();
  ready = true;
  await fireEvent.press(screen.getByRole('button', { name: 'Retry trip budget' }));
  await screen.findByText('Tap to set budget');
  expect(paths().filter(x => x === 'budget')).toHaveLength(2);
  expect(paths().filter(x => x === 'cost-estimate')).toHaveLength(1);
});

it('does not show a conversion for a different currency or without its rate disclaimer', async () => {
  http.mockResolvedValueOnce(response({ estimate, converted: { ...estimate, currency: 'CAD', disclaimer: 'Fixture only' } }));
  const screen = await render(budget('first', false, 'EUR'));
  await screen.findByText('AI cost estimate');
  expect(screen.queryByText(/equivalent/)).toBeNull();
  http.mockResolvedValueOnce(response({ estimate, converted: { ...estimate, currency: 'GBP', disclaimer: '' } }));
  await screen.rerender(budget('first', false, 'GBP'));
  await screen.findByText('AI cost estimate');
  expect(screen.queryByText(/equivalent/)).toBeNull();
});
