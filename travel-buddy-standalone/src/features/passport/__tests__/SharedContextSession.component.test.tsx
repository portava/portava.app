import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
// NOTE: intentionally exhaustive — record SDK events for the real session observer.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    listeners,
    onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
import { setDiscoveryViewerFromSession, invalidateDiscoveryCaches } from '../../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { router } from 'expo-router';
import { bumpSocialVersion } from '../../../hooks/useSocialVersion.ts';
import SharedContextScreen from '../SharedContextScreen.tsx';
import { usePassportProjection } from '../../../hooks/usePassportProjection.ts';
import { reviewPassportPlan, takePassportPlan, passportDispatch } from '../passportPlanHandoff.ts';
import { __clearMemoryCache, projectionStorageKey } from '../../../hooks/passportProjectionCache.ts';
import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('../../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../../services/apiToken.ts'),
  freshToken: jest.fn(async () => require('../../../services/__tests__/observedOwnerSessionFixture.ts').observedOwnerAccessToken(mockActor, mockSession)),
}));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const actor = '33333333-3333-4333-8333-333333333333';
let mockActor = actor;
let mockSession = 'initial';
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const original = global.fetch;
const calls: string[] = [];
const cta = 'See What You Could Do';
function record(id = first, city = 'Lisbon') {
  return {
    userId: id, identity: { userId: id, handle: 'mai', name: 'Current display' }, viewerContext: 'following',
    sharedContext: {
      viewerId: actor, ownerId: id, summaryLabel: 'Some overlap',
      facts: [{ key: 'both_in_city', label: 'Both in the same city', detail: city, magnitude: null }],
      compassHandoff: { eligible: true, city, overlapWindow: null, sharedIntents: [], reasons: ['shared_context_present'] },
    },
    capabilities: { actions: { can_make_plan: true } },
  };
}
let response: (path: string) => unknown;
function wire(p: unknown, status = 200) {
  return { ok: status === 200, status, json: async () => p };
}
function body(p: ReturnType<typeof record>, path: string) {
  return wire(path.endsWith('/projection') ? { projection: p } : { sharedContext: p.sharedContext });
}
beforeEach(async () => {
  jest.clearAllMocks();
  __clearMemoryCache();
  await AsyncStorage.clear();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  mockActor = actor;
  mockSession = 'initial';
  setDiscoveryViewerFromSession(mockActor);
  seedObservedOwnerSession(mockActor, mockSession);
  calls.length = 0;
  response = path => body(record(), path);
  global.fetch = jest.fn(async (path: string) => { calls.push(path); return response(path); }) as unknown as typeof fetch;
});

afterEach(async () => {
  await require('@testing-library/react-native').cleanup();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch = original;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

it('uses one authorized projection for a handle and keeps name, facts and prompt out of navigation', async () => {
  await render(<SharedContextScreen userId="@mai" otherName="Retired name" />);
  await fireEvent.press(await screen.findByText(cta));
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatch(/\/projection$/);
  expect(screen.queryByText('You & Retired name')).toBeNull();
  expect(screen.getByText('You & Current display')).toBeTruthy();
  expect(router.push).toHaveBeenCalledWith({ pathname: '/(tabs)/ai', params: { passportPlan: expect.any(String) } });
  expect(JSON.stringify((router.push as jest.Mock).mock.calls)).not.toMatch(/Lisbon|Retired|Current display|@mai|11111111/);
});

it.each(['viewer','owner','identity','route','blocked','expired','invalid'])('withholds a %s mismatch without disclosure', async kind => {
  const p = record(kind === 'route' ? second : first);
  if (kind === 'viewer') p.sharedContext.viewerId = second;
  if (kind === 'owner') p.sharedContext.ownerId = second;
  if (kind === 'identity') p.identity.userId = second;
  if (kind === 'blocked') Object.assign(p, { restricted: { reason: 'blocked' } });
  if (kind === 'expired') Object.assign(p.sharedContext.compassHandoff, { overlapWindow: { status: 'open', expiresAt: '2000-01-01' } });
  if (kind === 'invalid') Object.assign(p.sharedContext, { facts: null });
  response = path => body(p, path);
  await render(<SharedContextScreen userId={first} />);
  await screen.findByText("Couldn't load shared context");
  expect(screen.queryByText('Lisbon')).toBeNull();
  expect(screen.queryByText(cta)).toBeNull();
});

it('ignores a late read after navigation to another person', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  response = async path => {
    if (path.includes(first)) { await gate; return body(record(), path); }
    return body(record(second, 'Paris'), path);
  };
  await render(<SharedContextScreen userId={first} />);
  await waitFor(() => expect(calls.length).toBeGreaterThan(0));
  await screen.rerender(<SharedContextScreen userId={second} />);
  await screen.findByText('Paris');
  await act(async () => { release(); });
  expect(screen.queryByText('Lisbon')).toBeNull();
  expect(screen.getByText('Paris')).toBeTruthy();
});

it.each(['switch', 'replacement', 'withdrawal', 'unfollow'])('retires an open view and retained press on %s', async kind => {
  await render(<SharedContextScreen userId={first} />);
  const button = await screen.findByLabelText('See what you could do — ask Compass');
  const press = button.props.onPress ?? button.props.onClick;
  expect(typeof press).toBe('function');
  response = () => wire({}, 403);
  await act(async () => {
    if (kind === 'withdrawal') invalidateDiscoveryCaches();
    else if (kind === 'unfollow') bumpSocialVersion();
    else {
      if (kind === 'switch') mockActor = second;
      mockSession = 'replacement';
      setDiscoveryViewerFromSession(mockActor);
      emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(mockActor, mockSession));
    }
  });
  await act(async () => { press({ nativeEvent: {} }); });
  expect(screen.queryByText('Lisbon')).toBeNull();
  expect(screen.queryByText(cta)).toBeNull();
  expect(router.push).not.toHaveBeenCalled();
});

it('discards a denied projection and its warm cache', async () => {
  const hook = await renderHook(() => usePassportProjection(first));
  await waitFor(() => expect(hook.result.current.data?.actions.can_make_plan).toBe(true));
  response = () => wire({}, 403);
  await act(async () => { hook.result.current.reload(); });
  await waitFor(() => expect(hook.result.current.error).toBeTruthy());
  expect(hook.result.current.data).toBeNull();
  await hook.unmount();
  let done!: () => void;
  const wait = new Promise<void>(resolve => { done = resolve; });
  response = async () => { await wait; return wire({}, 403); };
  const again = await renderHook(() => usePassportProjection(first));
  expect(again.result.current.data).toBeNull();
  await act(async () => { done(); });
});

it('does not lend a warm or persisted preview to another viewer', async () => {
  const hook = await renderHook(() => usePassportProjection(first));
  await waitFor(() => expect(hook.result.current.data?.sharedContext).toBeTruthy());
  await hook.unmount();
  mockActor = second;
  setDiscoveryViewerFromSession(mockActor);
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(mockActor, mockSession));
  response = () => wire({}, 503);
  for (const cold of [false, true]) {
    if (cold) __clearMemoryCache();
    const other = await renderHook(() => usePassportProjection(first));
    await waitFor(() => expect(other.result.current.loading).toBe(false));
    expect(other.result.current.data).toBeNull();
    await other.unmount();
  }
});

it('drops overlap and permission after unfollow even while a recheck is pending', async () => {
  const hook = await renderHook(() => usePassportProjection(first));
  await waitFor(() => expect(hook.result.current.data?.actions.can_make_plan).toBe(true));
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  response = async () => { await gate; return wire({}, 403); };
  await act(async () => { bumpSocialVersion(); });
  const displayed = hook.result.current.data;
  await act(async () => { finish(); });
  expect(displayed).toBeNull();
  expect(hook.result.current.data).toBeNull();
});

it('ignores old disk data, stores no other viewer projection and does not share a warm preview across sessions', async () => {
  await AsyncStorage.setItem('passport:projection:' + first, JSON.stringify({ fetchedAt: Date.now(), data: record() }));
  const hook = await renderHook(() => usePassportProjection(first));
  await waitFor(() => expect(hook.result.current.data?.sharedContext).toBeTruthy());
  expect(await AsyncStorage.getItem('passport:projection:' + first)).toBeNull();
  await hook.unmount();
  mockSession = 'second';
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(mockActor, mockSession));
  response = () => wire({}, 403);
  const again = await renderHook(() => usePassportProjection(first));
  expect(again.result.current.data).toBeNull();
});

it('restores only the owner static half after restart and removes it on refusal', async () => {
  response = () => wire({ projection: { ...record(actor), viewerContext: 'self', sharedContext: null,
    availability: { openToPlans: true }, travelerState: { state: 'traveling', city: 'Lisbon' } } });
  const hook = await renderHook(() => usePassportProjection(actor));
  await waitFor(() => expect(hook.result.current.data?.actions.can_make_plan).toBe(true));
  await hook.unmount();
  __clearMemoryCache();
  const key = projectionStorageKey(actor);
  const stored = JSON.parse((await AsyncStorage.getItem(key))!);
  expect(stored.data.actions.can_make_plan).toBe(false);
  expect(stored.data.availability).toBeNull();
  expect(stored.data.travelerState).toBeNull();
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  response = async () => { await gate; return wire({}, 403); };
  const again = await renderHook(() => usePassportProjection(actor));
  await waitFor(() => expect(again.result.current.data?.identity.name).toBe('Current display'));
  expect(again.result.current.data?.actions.can_make_plan).toBe(false);
  await act(async () => { finish(); });
  await waitFor(() => expect(again.result.current.error).toBeTruthy());
  expect(again.result.current.data).toBeNull();
  expect(await AsyncStorage.getItem(key)).toBeNull();
});

it('rejects a changed overlap deadline even when the words are unchanged and checks expiry again on dispatch', async () => {
  const at = Date.now() + 20_000;
  let end = at;
  response = () => {
    const p = record();
    return wire({ projection: { ...p, sharedContext: { ...p.sharedContext, compassHandoff: {
      ...p.sharedContext.compassHandoff, overlapWindow: { status: 'open', expiresAt: new Date(end).toISOString() },
    } } } });
  };
  await render(<SharedContextScreen userId={first} />);
  await fireEvent.press(await screen.findByText(cta));
  const plan = takePassportPlan((router.push as jest.Mock).mock.calls[0][0].params.passportPlan)!;
  const guard = passportDispatch(plan, () => true);
  expect(await reviewPassportPlan(plan)).toContain('free tonight');
  end -= 5000;
  expect(await reviewPassportPlan(plan)).toBeNull();
  const clock = jest.spyOn(Date, 'now');
  try {
    clock.mockReturnValue(at - 1);
    expect(guard.current()).toBe(true);
    clock.mockReturnValue(at);
    expect(guard.current()).toBe(false);
    clock.mockReturnValue(at + 1);
    expect(guard.current()).toBe(false);
  } finally { clock.mockRestore(); }
});
