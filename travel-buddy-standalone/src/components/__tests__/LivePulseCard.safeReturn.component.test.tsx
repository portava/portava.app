import React from 'react';
import { Alert, StyleSheet } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { router } from 'expo-router';
import { confirmSafe, extendTimer } from '../../services/safeReturn.ts';
import { LivePulseCard } from '../LivePulseCard.tsx';
import { getLivePulseItems, type LivePulseItem } from '../../services/livePulse.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../services/apiToken.ts';
import {
  seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession,
} from '../../services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() } }));
// NOTE: intentional SDK transport stub. Run the real observer, ownership checks and HTTP clients.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    listeners, onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});

const original = { base: process.env.EXPO_PUBLIC_API_BASE_URL, fetch: globalThis.fetch };
const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const origin = 'https://fixture.invalid';
const sessions = origin + '/api/me/safe-return/sessions';
const api = jest.fn();
const refresh = jest.fn();
const reply = (session: object, status = 200) => ({
  ok: status === 200, status, json: async () => ({ ok: true, session }),
});
const clock = Date.parse('2026-12-10T10:00:00Z');
const endsAt = new Date(clock + 600000).toISOString();
const active = { id, timerEndAt: endsAt, status: 'active' };
const extended = { ...active, timerEndAt: new Date(clock + 1500000).toISOString() };
const closed = { id, status: 'safe', closedAt: new Date(clock).toISOString() };
const item: LivePulseItem = {
  id: 'safe_return:' + id, item_type: 'safe_return', item_id: id, timer_status: 'active', title: 'Safe Return Active',
  status_label: 'Action Needed', user_relationship: 'joined', subtitle: null, city: null,
  starts_at: null, ends_at: endsAt, expires_at: endsAt, people_count: null, is_joinable: false,
  reason_labels: ['Safety'], primary_action: { type: 'confirm_safe_return', label: 'Check In Safe' },
  secondary_action: { type: 'extend_safe_return', label: 'Extend Timer' },
};
const alerts = () => jest.mocked(Alert.alert);
const choose = (index = 1) => alerts().mock.calls.at(-1)![2]![index]!.onPress as () => Promise<void>;
const mount = (data = item) => render(<LivePulseCard item={data} onActionDone={refresh} />);
beforeEach(() => {
  jest.useFakeTimers().setSystemTime(clock);
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  setDiscoveryViewerFromSession('owner');
  const session = seedObservedOwnerSession('owner', 'current');
  _setTestSupabase({ auth: { getSession: async () => ({ data: {
    session: { ...session, expires_at: clock / 1000 + 3600 },
  } }) } } as any);
  process.env.EXPO_PUBLIC_API_BASE_URL = origin;
  globalThis.fetch = api.mockReset();
});
afterEach(() => {
  jest.restoreAllMocks();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  _resetTestSupabase();
  globalThis.fetch = original.fetch;
  if (original.base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = original.base;
  jest.useRealTimers();
});

it.each(['confirm', 'extend'] as const)('waits for explicit %s and a matching receipt, once', async action => {
  const extend = action === 'extend';
  const label = extend ? 'Extend Timer' : 'Check In Safe';
  let finish!: (value: unknown) => void;
  api.mockResolvedValueOnce(reply(active)).mockReturnValueOnce(new Promise(done => { finish = done; }));
  const screen = await mount();
  await fireEvent.press(screen.getByText(label));
  expect(api).not.toHaveBeenCalled();
  const cancel = choose(0);
  const stale = choose();
  await act(async () => { await cancel(); await stale(); });
  expect(api).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText(label));
  const confirm = choose();
  let pending!: Promise<void>;
  await act(async () => { pending = confirm(); await confirm(); });
  expect(api).toHaveBeenCalledTimes(2);
  expect(api.mock.calls[0][0]).toBe(sessions + '/active');
  expect(api.mock.calls[1][0]).toBe(sessions + '/' + id + '/' + action);
  expect(api.mock.calls[1][1]).toMatchObject({ method: 'POST', cache: 'no-store' });
  expect(JSON.parse(api.mock.calls[1][1].body)).toEqual({
    reviewedTimer: { status: 'active', endsAt }, ...(extend && { minutes: 15 }),
  });
  expect(screen.getByLabelText(label).props.accessibilityState).toMatchObject({ busy: true });
  expect(refresh).not.toHaveBeenCalled();
  expect(alerts()).toHaveBeenCalledTimes(2);
  await act(async () => { finish(reply(extend ? extended : closed)); await pending; await confirm(); });
  expect(alerts().mock.calls.at(-1)![0]).toBe(extend ? 'Timer extended by 15 minutes' : 'Safe Return confirmed');
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(api).toHaveBeenCalledTimes(2);
  expect(router.push).not.toHaveBeenCalled();
});

it.each([extended, { ...active, id: other }, closed, { ...active, status: 'pending' }])(
  'will not extend a different or unavailable timer %p', async session => {
    api.mockResolvedValueOnce(reply(session));
    const screen = await mount();
    await fireEvent.press(screen.getByText('Extend Timer'));
    await act(choose());
    expect(api).toHaveBeenCalledTimes(1);
    expect(alerts().mock.calls.at(-1)![0]).toBe('Safe Return not confirmed');
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => { await choose()(); });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

it.each([reply({ ...closed, id: other }), reply(closed, 503), reply(active), reply({ id, status: 'safe' })])(
  'does not report a check-in for an unconfirmed receipt %#', async receipt => {
    api.mockResolvedValueOnce(reply(active)).mockResolvedValueOnce(receipt);
    const screen = await mount();
    await fireEvent.press(screen.getByText('Check In Safe'));
    await act(choose());
    expect(api).toHaveBeenCalledTimes(2);
    expect(alerts().mock.calls.at(-1)![0]).toBe('Safe Return not confirmed');
    expect(refresh).not.toHaveBeenCalled();
  });

it.each(['read', 'write'] as const)('ignores a session change during the %s', async step => {
  const replacement = { ...reply(active), json: async () => {
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner', 'later'));
    return { ok: true, session: step === 'read' ? active : closed };
  } };
  if (step === 'write') api.mockResolvedValueOnce(reply(active));
  api.mockResolvedValueOnce(replacement);
  const screen = await mount();
  await fireEvent.press(screen.getByText('Check In Safe'));
  await act(choose());
  expect(api).toHaveBeenCalledTimes(step === 'read' ? 1 : 2);
  expect(alerts()).toHaveBeenCalledTimes(1);
  expect(refresh).not.toHaveBeenCalled();
});

it.each(['timer', 'unmount', 'expiry'])('retires the reviewed action on %s', async reason => {
  const screen = await mount();
  await fireEvent.press(screen.getByText('Check In Safe'));
  const confirm = choose();
  if (reason === 'timer') await screen.rerender(<LivePulseCard item={{ ...item, ends_at: extended.timerEndAt }} />);
  if (reason === 'unmount') await screen.unmount();
  if (reason === 'expiry') jest.setSystemTime(Date.parse(endsAt));
  await act(confirm);
  expect(api).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

it('requires a new review when a pending timer starts with the same deadline', async () => {
  api.mockResolvedValueOnce(reply(active));
  const screen = await mount({ ...item, timer_status: 'pending', secondary_action: null });
  await fireEvent.press(screen.getByText('Check In Safe'));
  await act(choose());
  expect(api).toHaveBeenCalledTimes(1);
  expect(alerts().mock.calls.at(-1)![0]).toBe('Safe Return not confirmed');
});

it('leaves airport check-in and timing to the linked Layover', async () => {
  const screen = await mount({ ...item, secondary_action: null, primary_action: {
    label: 'Open Layover', type: 'open_safe_return_layover', layoverId: other,
  } });
  await fireEvent.press(screen.getByText('Open Layover'));
  expect(router.push).toHaveBeenCalledWith('/layover/' + other);
  expect(api).not.toHaveBeenCalled();
  expect(screen.queryByText('Extend Timer')).toBeNull();
});

it('discards a Pulse batch decoded after sign-out', async () => {
  api.mockResolvedValueOnce({ ...reply(active), json: async () => {
    setDiscoveryViewerFromSession(null);
    return { items: [item], sessionId: 'private' };
  } });
  const result = await getLivePulseItems({});
  expect(api).toHaveBeenCalledTimes(1);
  expect(result.ok).toBe(false);
  expect(result).not.toHaveProperty('items');
});

it.each([401, 403, 503])('distinguishes an access refusal from a temporary Live Pulse error (%s)', async status => {
  api.mockResolvedValueOnce(reply({}, status));
  expect(await getLivePulseItems({})).toMatchObject({ ok: false, accessLost: status !== 503 });
});

it.each([['currentCity', null], ['myPlans', null], ['nearMe', '30.267153']] as const)('sends a position to Live Pulse only for what is near (%s)', async (context, lat) => {
  api.mockResolvedValueOnce({ ...reply({}), json: async () => ({ items: [], sessionId: null }) });
  await getLivePulseItems({ context, citySlug: 'austin', lat: 30.267153, lng: -97.743057 });
  const sent = new URL(String(api.mock.calls[0][0])).searchParams;
  expect([sent.get('context'), sent.get('lat'), sent.has('lng')]).toEqual([context, lat, lat !== null]);
});

const unchecked = {ok:false, status:503, json: async () => ({
  error:'degraded_unavailable', reason:'sign_in_unchecked', retryable:true,
})};

it.each(['confirm','extend'])('retries a refused %s once with the same session and body', async action => {
  api.mockResolvedValueOnce(unchecked).mockResolvedValueOnce(reply(action === 'confirm' ? closed : extended));
  const result = action === 'confirm' ? confirmSafe(id) : extendTimer(id, 15);
  await jest.advanceTimersByTimeAsync(500);
  expect((await result).ok).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
  expect(api.mock.calls[1][0]).toBe(sessions + '/' + id + '/' + action);
  expect(api.mock.calls[1][1].body).toEqual(api.mock.calls[0][1].body);
});

it('cancels a delayed extension on session replacement', async () => {
  api.mockResolvedValueOnce(unchecked);
  const pending = extendTimer(id, 15);
  await jest.advanceTimersByTimeAsync(100);
  emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('owner','later'));
  await jest.advanceTimersByTimeAsync(500);
  expect((await pending).ok).toBe(false);
  expect(api).toHaveBeenCalledTimes(1);
});

it('never repeats an ambiguous extension or accepts a different session receipt', async () => {
  api.mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(reply(extended,503))
    .mockResolvedValueOnce(reply({...extended,id:other}));
  for (let i=1;i<=3;i++) {
    expect((await extendTimer(id,15)).ok).toBe(false);
    expect(api).toHaveBeenCalledTimes(i);
  }
});

test('its buttons are large enough to touch, and their words never reach the edge: too long for one row, they stand below each other', async () => {
  const view = await mount();
  for (const name of ['Check In Safe', 'Extend Timer']) {
    const style = StyleSheet.flatten(view.getByRole('button', { name }).props.style);
    expect(style.minHeight).toBeGreaterThanOrEqual(44);
    expect(style.paddingHorizontal).toBeGreaterThanOrEqual(8);
    expect([style.flexGrow, style.flexShrink, style.flexBasis]).toEqual([1, 1, 'auto']);
  }
});
