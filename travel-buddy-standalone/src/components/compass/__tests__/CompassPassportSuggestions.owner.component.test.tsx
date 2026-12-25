import React from 'react';
import { AppState } from 'react-native';
import { act, cleanup, fireEvent, render } from '@testing-library/react-native';
import { router } from 'expo-router';
import { _resetHiddenChoices } from '../../../services/hiddenChoices.ts';
import { CompassPassportSuggestions } from '../CompassPassportSuggestions.tsx';
import { freshToken } from '../../../services/apiToken.ts';
import {
  _resetDiscoveryViewerScopeForTests, invalidateDiscoveryCaches, setDiscoveryViewerFromSession,
} from '../../../services/discoveryViewerScope.ts';
import {
  disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession,
} from '../../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: Local transport and view context only. Run the real observer, services and strip.
jest.mock('../../../lib/supabase.ts', () => require('../../../services/__tests__/observedAuthStub.ts'));
// NOTE: Issue synthetic tokens for the observed login.
jest.mock('../../../services/apiToken.ts', () => ({ freshToken: jest.fn() }));
// NOTE: Simulate the parent changing sessions while the same tab is mounted.
jest.mock('../../../context/SessionContext.tsx', () => ({ useSession: () => mockSession }));
// NOTE: Observe navigation without a native stack.
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const originalFetch = globalThis.fetch;
const originalState = AppState.currentState;
const network = jest.fn<Promise<Response>, [string, RequestInit]>();
const mockSession = { userId: 'alice', sessionRevision: 0 };
const event = { id: 'event-a', type: 'event', category: 'food', title: 'Market' };
const placeId = 'dd52c840-b25d-4a09-ab69-000000000011';
const place = { id: 'place:' + placeId, type: 'place', title: 'Park', data: { id: placeId } };
const kim = { id: 'kim', type: 'traveler', title: 'Kim', data: { userId: 'kim', handle: 'kim' } };
const page = (...recommendations: unknown[]) => ({ surface: 'passport', recommendations });
const response = (data: unknown, status = 200) => ({ ok: status === 200, status, json: async () => data }) as Response;
const reply = (data: unknown, status = 200) => network.mockResolvedValueOnce(response(data, status));
function hold<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>(resolve => { release = resolve; });
  return { promise, release };
}
function login(userId: string, session: string) {
  seedObservedOwnerSession(userId, session);
  mockSession.userId = userId;
  mockSession.sessionRevision++;
  setDiscoveryViewerFromSession(userId);
  jest.mocked(freshToken).mockResolvedValue(observedOwnerAccessToken(userId, session));
}
const strip = (ownerId = mockSession.userId, isOwner = true) =>
  <CompassPassportSuggestions {...{ ownerId, isOwner }} />;
function action(node: ReturnType<Awaited<ReturnType<typeof render>>['getByText']>) {
  let target = node;
  while (!target.props.onPress && !target.props.onClick && target.parent) target = target.parent;
  return target.props.onPress ?? target.props.onClick;
}
const settle = () => act(async () => { await Promise.resolve(); });

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  AppState.currentState = 'active';
  network.mockReset().mockResolvedValue(response(page()));
  globalThis.fetch = network as unknown as typeof fetch;
  jest.mocked(freshToken).mockReset();
  jest.mocked(router.push).mockClear();
  login('alice', 'one');
});
afterEach(async () => {
  await cleanup();
  disposeObservedOwnerSession();
  _resetDiscoveryViewerScopeForTests();
  jest.restoreAllMocks();
  globalThis.fetch = originalFetch;
  AppState.currentState = originalState;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

it('requires the displayed Passport, session, observed owner and audience to agree', async () => {
  const ui = await render(strip('alice', false));
  await ui.rerender(strip('bob'));
  await settle();
  expect(network).not.toHaveBeenCalled();
  await act(async () => setDiscoveryViewerFromSession(null));
  await ui.rerender(strip('alice'));
  await settle();
  expect(network).not.toHaveBeenCalled();
});

it('retires a delayed page on account change before it can start traveler reads', async () => {
  const pending = hold<Response>();
  network.mockReturnValueOnce(pending.promise);
  reply(page(place));
  const ui = await render(strip());
  await settle();
  expect(network).toHaveBeenCalledTimes(1);
  await act(async () => login('bob', 'two'));
  await ui.rerender(strip());
  await settle();
  await act(async () => { pending.release(response(page(kim, event))); });
  expect(ui.queryByText('Market')).toBeNull();
  expect(ui.getByText('Park')).toBeTruthy();
  expect(network).toHaveBeenCalledTimes(2);
  expect(network.mock.calls[0][1].signal?.aborted).toBe(true);
  expect(network.mock.calls[1][1]).toMatchObject({ cache: 'no-store', headers: {
    Authorization: 'Bearer ' + observedOwnerAccessToken('bob', 'two'),
  } });
});

it('forgets a painted page and its callbacks on audience change or logout', async () => {
  reply(page(event));
  reply(page(place));
  const ui = await render(strip());
  await settle();
  const old = action(ui.getByText('View'));
  expect(ui.getByText('Market')).toBeTruthy();
  await act(async () => invalidateDiscoveryCaches());
  expect(ui.queryByText('Market')).toBeNull();
  await settle();
  expect(ui.getByText('Park')).toBeTruthy();
  expect(typeof old).toBe('function');
  await act(async () => old());
  expect(router.push).not.toHaveBeenCalled();
  await act(async () => setDiscoveryViewerFromSession(null));
  expect(ui.queryByText('Park')).toBeNull();
  expect(network).toHaveBeenCalledTimes(2);
});

it('discards a pending token on a same-user replacement login', async () => {
  const pending = hold<string>();
  jest.mocked(freshToken).mockReturnValueOnce(pending.promise);
  reply(page(place));
  const ui = await render(strip());
  await settle();
  await act(async () => login('alice', 'next'));
  await ui.rerender(strip());
  await settle();
  await act(async () => { pending.release(observedOwnerAccessToken('alice', 'one')); });
  expect(network).toHaveBeenCalledTimes(1);
  expect(network.mock.calls[0][1].headers).toMatchObject({ Authorization: 'Bearer ' + observedOwnerAccessToken('alice', 'next') });
  expect(ui.getByText('Park')).toBeTruthy();
});

it('retires on background and loads the current page on return', async () => {
  const app = jest.spyOn(AppState, 'addEventListener');
  const change = (value: 'background' | 'active') => act(async () => {
    for (const [name, fn] of app.mock.calls) if (name === 'change') fn(value);
  });
  reply(page(event));
  reply(page(place));
  const ui = await render(strip());
  await settle();
  expect(ui.getByText('Market')).toBeTruthy();
  await change('background');
  expect(ui.queryByText('Market')).toBeNull();
  await change('active');
  await settle();
  expect(ui.getByText('Park')).toBeTruthy();
});

it.each([
  { surface: 'trip', recommendations: [event] },
  page(...Array(9).fill(event)), page(), page({ ...event, data: { id: 'other' } }),
  page(event, { ...kim, id: event.id }), page({ ...kim, data: { userId: 'other' } }),
  page({ ...place, data: { id: 'other' } }), page({ ...kim, id: 'alice', data: { userId: 'alice' } }),
  page({ ...event, type: 'post' }), page({ ...event, id: '../bad' }),
])('withholds invalid or ambiguous page %# without starting any follow read', async body => {
  reply(body);
  const ui = await render(strip());
  await settle();
  expect(ui.queryByText('Suggested for You')).toBeNull();
  expect(network).toHaveBeenCalledTimes(1);
});

it('deduplicates identical cards and opens each reviewed event or place', async () => {
  reply(page(event, place, event));
  const ui = await render(strip());
  await settle();
  expect(ui.getAllByText('Market')).toHaveLength(1);
  const url = new URL(network.mock.calls[0][0]);
  expect(url.searchParams.get('surface')).toBe('passport');
  expect(url.searchParams.get('limit')).toBe('8');
  await fireEvent.press(ui.getByRole('button', { name: 'View Market' }));
  await fireEvent.press(ui.getByRole('button', { name: 'Explore Park' }));
  expect(jest.mocked(router.push).mock.calls).toEqual([['/event/event-a'], ['/(tabs)/discovery?compassPlaceId=' + placeId]]);
});

it('retries a mismatched status as a read and only trusts a matching follow receipt', async () => {
  reply(page(kim));
  reply({ userId: 'other', isFollowing: true });
  reply({ userId: 'kim', isFollowing: false });
  reply({ userId: 'other', following: true });
  reply({ userId: 'kim', following: false, friendRequest: true, status: 'outgoing_pending' });
  const ui = await render(strip());
  await settle();
  await fireEvent.press(ui.getByText('Retry'));
  await settle();
  expect(network.mock.calls[2][0]).toMatch(/kim\/follow-status$/);
  await fireEvent.press(ui.getByText('Follow'));
  await settle();
  expect(ui.queryByText('Following')).toBeNull();
  expect(router.push).not.toHaveBeenCalled();
  await fireEvent.press(ui.getByText('Retry'));
  await settle();
  expect(ui.getByText('Requested')).toBeTruthy();
  expect(network.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(2);
});

it('holds one follow and refuses a late receipt after invalidation', async () => {
  const pending = hold<Response>();
  reply(page(kim));
  reply({ userId: 'kim', isFollowing: false });
  network.mockReturnValueOnce(pending.promise);
  reply(page(place));
  const ui = await render(strip());
  await settle();
  const press = action(ui.getByText('Follow'));
  await act(async () => { press(); press(); });
  await settle();
  expect(network).toHaveBeenCalledTimes(3);
  await act(async () => invalidateDiscoveryCaches());
  await act(async () => { pending.release(response({ userId: 'kim', following: true })); });
  expect(ui.queryByText('Following')).toBeNull();
  expect(ui.getByText('Park')).toBeTruthy();
  expect(router.push).not.toHaveBeenCalled();
});

it('ends loading without dispatching when token refresh returns another session', async () => {
  jest.mocked(freshToken).mockResolvedValueOnce(observedOwnerAccessToken('alice', 'retired'));
  const ui = await render(strip());
  await settle();
  expect(network).not.toHaveBeenCalled();
  expect(ui.queryByText('Suggested for You')).toBeNull();
});

it.each([
  [{ userId: 'kim', following: true }, 'Following'],
  [{ userId: 'kim', following: false, friendRequest: true, status: 'friends' }, 'Friends'],
] as const)('shows the relationship confirmed for this traveler (%#)', async (receipt, label) => {
  reply(page(kim));
  reply({ userId: 'kim', isFollowing: false });
  reply(receipt);
  const ui = await render(strip());
  await settle();
  await fireEvent.press(ui.getByText('Follow'));
  await settle();
  expect(ui.getByText(label)).toBeTruthy();
  expect(router.push).not.toHaveBeenCalled();
});

it('keeps a refused write retryable without opening the profile', async () => {
  reply(page(kim));
  reply({ userId: 'kim', isFollowing: false });
  reply({}, 503);
  const ui = await render(strip());
  await settle();
  await fireEvent.press(ui.getByText('Follow'));
  await settle();
  expect(ui.getByText('Couldn’t confirm follow.')).toBeTruthy();
  expect(ui.getByRole('button', { name: 'Retry Kim' })).toBeTruthy();
  expect(router.push).not.toHaveBeenCalled();
});

it('a suggestion with a category can be hidden from its card; a person has no such menu', async () => {
  reply(page(event, place, kim));
  const ui = await render(strip());
  await settle();
  expect(ui.queryByRole('button', { name: 'Hide or mute from Kim' })).toBeNull();
  await act(async () => { fireEvent.press(ui.getByRole('button', { name: 'Hide or mute from Market' })); });
  await act(async () => { fireEvent.press(ui.getByText('Hide this category (food)')); });
  expect(ui.queryByText('Market')).toBeNull();
  expect(ui.getByText('Park')).toBeTruthy();
  await act(async () => { _resetHiddenChoices(); });
});
