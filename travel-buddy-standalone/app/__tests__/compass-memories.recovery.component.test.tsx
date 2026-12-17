import '../../src/services/__tests__/configuredSupabaseEnvFixture.ts';
import React from 'react';
import { Alert, AppState } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { supabase } from '../../src/lib/supabase';
import { setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope';
import CompassMemoriesScreen from '../compass-memories';

// The SDK, HTTP boundary and native navigation are fakes. Render the actual
// controls, owner/session observer, circle query and authenticated memory client.
jest.mock('@supabase/supabase-js', () => {
  const listeners = new Set<Listener>();
  const auth = {
    getSession: jest.fn(), listeners,
    onAuthStateChange(callback: Listener) {
      listeners.add(callback);
      return { data: { subscription: { unsubscribe: () => listeners.delete(callback) } } };
    },
  };
  const order = jest.fn();
  return { ...jest.requireActual('@supabase/supabase-js'), createClient: () => ({
    auth, order, from: () => ({ select: () => ({ order, abortSignal: jest.fn() }) }),
  }) };
});
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return { router: { back: jest.fn() }, useFocusEffect: (cb: () => void) => R.useEffect(cb, [cb]) };
});
jest.mock('../../src/hooks/useBottomInset', () => ({ ...jest.requireActual('../../src/hooks/useBottomInset'), PlainBottomFiller: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

type Listener = (event: string, session: unknown) => void;
const sdk = supabase as unknown as { order: jest.Mock; auth: { listeners: Set<Listener>; getSession: jest.Mock } };
const nativeFetch = global.fetch;
const fetchLocal = jest.fn();
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const originalAtob = global.atob;
const circle = { owner_id: 'group-a', id: 'circle-a', name: 'Kyoto crew' };
const stamp = '2026-12-01T10:00:00.123456+00:00';
const row = {
  userId: 'A', id: 'one', updatedAt: stamp, createdAt: stamp, content: 'Original preference',
  scope: 'long_term', circleOwnerId: null, tripId: null, conversationId: null,
  category: 'general', confidence: 1, source: 'taught',
};
const second = { ...row, id: 'two', content: 'Unrelated preference' };
const taught = { ...row, id: 'new', content: 'Structured preference' };
const read = (rows: unknown[] = [row, second]) => response({ memories: rows });
function response(body: unknown, status = 200) {
  return { status, ok: status >= 200 && status < 300, json: async () => body };
}
function hold() {
  let release!: (answer: unknown) => void;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, finish: (answer: unknown) => act(async () => { release(answer); }) };
}
function login(id: string | null, loginId = 'first', refresh = false) {
  const session = id ? {
    user: { id }, expires_at: Math.floor(Date.now() / 1000) + 600,
    access_token: 'e30.' + Buffer.from(JSON.stringify({ sub: id, session_id: loginId, refresh })).toString('base64url') + '.fixture',
  } : null;
  sdk.auth.getSession.mockResolvedValue({ data: { session } });
  setDiscoveryViewerFromSession(id);
  for (const callback of sdk.auth.listeners) callback(id ? refresh ? 'TOKEN_REFRESHED' : 'SIGNED_IN' : 'SIGNED_OUT', session);
  return session;
}
function changeLogin(next: string) {
  return act(async () => {
    if (next === 'A') login(null);
    login(next, 'another');
  });
}
let appChange: (state: 'background' | 'active') => void;
let alert: jest.SpyInstance;
const writes = () => fetchLocal.mock.calls.filter(([, options]) => ['POST', 'PATCH', 'DELETE'].includes(options.method));
const button = (name: string) => screen.getByRole('button', { name });
const field = () => screen.getByLabelText('Preference to remember');
const teach = () => fireEvent.press(button('Remember'));
const open = async () => { await render(<CompassMemoriesScreen />); };
const draft = () => fireEvent.changeText(field(), 'Private draft');
const choose = () => fireEvent.press(screen.getByRole('radio', { name: 'Remember for Kyoto crew' }));
async function edit() {
  await fireEvent.press(button('Edit memory 1 of 2'));
  await fireEvent.changeText(screen.getByLabelText('Memory text'), 'Edited preference');
}
async function forget() {
  await fireEvent.press(button('Forget memory 1 of 2'));
  return alert.mock.calls.at(-1)![2][1].onPress as () => Promise<void>;
}

beforeEach(() => {
  jest.useFakeTimers();
  global.atob = value => Buffer.from(value, 'base64').toString('binary');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://synthetic.invalid';
  global.fetch = fetchLocal.mockReset().mockImplementation(async () => read());
  sdk.order.mockReset().mockResolvedValue({ data: [circle], error: null });
  sdk.auth.getSession.mockReset();
  login('A');
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(AppState, 'addEventListener').mockImplementation((event, callback) => {
    if (event === 'change') appChange = callback as typeof appChange;
    return { remove: jest.fn() };
  });
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  global.fetch = nativeFetch;
  global.atob = originalAtob;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

it('requires an explicit new audience for a circle draft after membership loss, even if the group returns', async () => {
  await open();
  await choose();
  await draft();
  sdk.order.mockResolvedValueOnce({ data: [], error: null });
  await teach();
  expect(writes()).toHaveLength(0);
  expect(field().props.value).toBe('Private draft');
  expect(button('Remember')).toBeDisabled();
  expect(screen.getByRole('radio', { name: 'Remember for just me' }).props.accessibilityState.selected).toBe(false);
  await act(async () => { appChange('background'); appChange('active'); });
  expect(button('Remember')).toBeDisabled();
  await fireEvent.press(screen.getByRole('radio', { name: 'Remember for just me' }));
  fetchLocal.mockResolvedValueOnce(response({ memory: taught }, 201));
  await teach();
  expect(JSON.parse(writes()[0]![1].body)).toEqual({ statement: 'Private draft' });
  expect(screen.getByText('Remembered for you')).toBeTruthy();
  expect(field().props.value).toBe('');
  await act(async () => { jest.advanceTimersByTime(4001); });
  expect(screen.queryByText('Remembered for you')).toBeNull();
});

it('separates an unavailable membership lookup from an empty list, supports retry and preserves a draft', async () => {
  await open();
  await choose();
  await draft();
  sdk.order.mockResolvedValueOnce({ data: [], error: { message: 'unavailable' } });
  await teach();
  expect(writes()).toHaveLength(0);
  expect(screen.queryByText('Kyoto crew')).toBeNull();
  await fireEvent.press(button('Try loading circles again'));
  expect(field().props.value).toBe('Private draft');
  expect(button('Remember')).toBeDisabled();
  await choose();
  fetchLocal.mockResolvedValueOnce(response({ memory: { ...taught, scope: 'circle', circleOwnerId: 'group-a' } }, 201));
  await teach();
  expect(JSON.parse(writes()[0]![1].body)).toEqual({ statement: 'Private draft', circleOwnerId: 'group-a' });
  expect(screen.getByText('Remembered for Kyoto crew')).toBeTruthy();
});

it('reconciles an uncertain teach through a fresh list before another tap, without claiming success', async () => {
  await open();
  await draft();
  const pending = hold();
  fetchLocal.mockReturnValueOnce(pending.promise);
  await teach();
  expect(field().props.value).toBe('Private draft');
  expect(button('Remember').props.accessibilityState.busy).toBe(true);
  await fireEvent(field(), 'submitEditing');
  expect(writes()).toHaveLength(1);
  fetchLocal.mockResolvedValueOnce(response({}, 503));
  await pending.finish(response({}, 502));
  expect(screen.getByTestId('memories-error')).toBeTruthy();
  expect(button('Remember')).toBeDisabled();
  await teach();
  expect(writes()).toHaveLength(1);
  fetchLocal.mockResolvedValueOnce(read([taught, row, second]));
  await fireEvent.press(button('Try loading memories again'));
  expect(screen.getByText(taught.content)).toBeTruthy();
  expect(screen.queryByTestId('teach-confirmation')).toBeNull();
  expect(writes()).toHaveLength(1);
  expect(field().props.value).toBe('Private draft');
});

it('refuses a wrong-owner teach receipt even with the right audience and keeps a retryable draft', async () => {
  await open();
  await draft();
  fetchLocal.mockResolvedValueOnce(response({ memory: { ...taught, userId: 'B' } }, 201));
  await teach();
  expect(screen.queryByText(taught.content)).toBeNull();
  expect(screen.queryByTestId('teach-confirmation')).toBeNull();
  expect(field().props.value).toBe('Private draft');
  fetchLocal.mockResolvedValueOnce(response({ memory: taught }, 201));
  await teach();
  expect(screen.getByText('Remembered for you')).toBeTruthy();
  expect(writes()).toHaveLength(2);
});

it('keeps a failed edit open for an explicit retry, bound to the original revision', async () => {
  await open();
  await edit();
  const pending = hold();
  fetchLocal.mockReturnValueOnce(pending.promise);
  await fireEvent.press(button('Save changes'));
  expect(button('Save changes').props.accessibilityState.busy).toBe(true);
  await fireEvent.press(button('Save changes'));
  expect(writes()).toHaveLength(1);
  await pending.finish(response({ error: 'invalid_payload' }, 400));
  expect(screen.getByLabelText('Memory text').props.value).toBe('Edited preference');
  fetchLocal.mockResolvedValueOnce(response({ memory: { ...row, content: 'Edited preference', updatedAt: '2026-12-02T00:00:00Z' } }));
  await fireEvent.press(button('Save changes'));
  expect(writes()[1]![1].headers['If-Match']).toBe(JSON.stringify(stamp));
  expect(screen.queryByLabelText('Memory text')).toBeNull();
  expect(screen.getByText('Edited preference')).toBeTruthy();
  expect(screen.getByText(second.content)).toBeTruthy();
});

it('rejects a changed audience on an edit and never retargets an old draft to a newer revision', async () => {
  await open();
  await edit();
  const newer = { ...row, updatedAt: '2026-12-03T00:00:00Z', content: 'New revision' };
  fetchLocal.mockResolvedValueOnce(response({ memory: { ...newer, scope: 'circle', circleOwnerId: 'group-a', content: 'Wrong audience' } }))
    .mockResolvedValueOnce(read([newer, second]));
  await fireEvent.press(button('Save changes'));
  expect(screen.queryByText('Wrong audience')).toBeNull();
  expect(screen.getByText(newer.content)).toBeTruthy();
  expect(screen.queryByLabelText('Memory text')).toBeNull();
  expect(screen.getByText(second.content)).toBeTruthy();
});

it('rechecks a stale Forget on conflict and requires a new confirmation for the changed row', async () => {
  await open();
  const confirm = await forget();
  const latest = { ...row, updatedAt: '2026-12-03T00:00:00Z', content: 'New revision' };
  fetchLocal.mockResolvedValueOnce(response({ error: 'conflict' }, 409)).mockResolvedValueOnce(read([latest, second]));
  await act(async () => { await confirm(); await confirm(); });
  expect(writes()).toHaveLength(1);
  expect(writes()[0]![1].headers['If-Match']).toBe(JSON.stringify(stamp));
  expect(screen.getByText(latest.content)).toBeTruthy();
  const retry = await forget();
  fetchLocal.mockResolvedValueOnce(response({ forgotten: true }));
  await act(async () => { await retry(); });
  expect(writes()[1]![1].headers['If-Match']).toBe(JSON.stringify(latest.updatedAt));
  expect(screen.queryByText(latest.content)).toBeNull();
  expect(screen.getByText(second.content)).toBeTruthy();
});

it('never treats a malformed deletion answer as a receipt', async () => {
  await open();
  const confirm = await forget();
  fetchLocal.mockResolvedValueOnce(response({ forgotten: false }));
  await act(async () => { await confirm(); });
  expect(screen.getByText(row.content)).toBeTruthy();
  expect(screen.getByText(second.content)).toBeTruthy();
  expect(alert).toHaveBeenLastCalledWith('Could not forget', expect.any(String));
});

it('discards out-of-order filtered and circle responses across background and return', async () => {
  const group = hold();
  sdk.order.mockReturnValueOnce(group.promise);
  await open();
  const trip = hold(), circles = hold();
  fetchLocal.mockReturnValueOnce(trip.promise).mockReturnValueOnce(circles.promise);
  await fireEvent.press(screen.getByRole('tab', { name: "Show this trip's memories" }));
  await fireEvent.press(screen.getByRole('tab', { name: 'Show memories from circles' }));
  await fireEvent.press(screen.getByRole('tab', { name: 'Show all memories' }));
  await circles.finish(read([{ ...row, scope: 'circle', circleOwnerId: 'group-a', content: 'Old group' }]));
  await trip.finish(read([{ ...row, scope: 'trip', tripId: 't1', content: 'Old trip' }]));
  expect(screen.getByText(row.content)).toBeTruthy();
  await act(async () => { appChange('background'); appChange('active'); });
  await group.finish({ data: [{ ...circle, name: 'Retired crew' }], error: null });
  expect(screen.queryByText('Retired crew')).toBeNull();
  expect(screen.queryByText('Old group')).toBeNull();
  expect(screen.queryByText('Old trip')).toBeNull();
  expect(screen.getByText(circle.name)).toBeTruthy();
});

it('allows a bounded retry after an unresponsive circle lookup and ignores its later answer', async () => {
  await open();
  await choose();
  await draft();
  const stalled = hold();
  sdk.order.mockReturnValueOnce(stalled.promise);
  await teach();
  expect(button('Remember').props.accessibilityState.busy).toBe(true);
  await act(async () => { jest.advanceTimersByTime(10001); });
  expect(button('Remember').props.accessibilityState.busy).toBe(false);
  await fireEvent.press(button('Try loading circles again'));
  await stalled.finish({ data: [{ ...circle, name: 'Stale crew' }], error: null });
  expect(screen.queryByText('Stale crew')).toBeNull();
  expect(field().props.value).toBe('Private draft');
  expect(writes()).toHaveLength(0);
});

it('requires an explicit choice when the server denies a teach after the membership precheck', async () => {
  await open();
  await choose();
  await draft();
  fetchLocal.mockResolvedValueOnce(response({ error: 'forbidden' }, 403));
  await teach();
  expect(screen.queryByTestId('teach-confirmation')).toBeNull();
  expect(field().props.value).toBe('Private draft');
  await fireEvent.press(button('Try loading circles again'));
  expect(button('Remember')).toBeDisabled();
  await fireEvent(field(), 'submitEditing');
  expect(writes()).toHaveLength(1);
});

it('an interrupted save cannot dispatch on return or flash the prior confirmation', async () => {
  await open();
  await draft();
  const token = hold();
  sdk.auth.getSession.mockReturnValueOnce(token.promise);
  await teach();
  await act(async () => { appChange('background'); appChange('active'); });
  await token.finish(await sdk.auth.getSession());
  expect(writes()).toHaveLength(0);
  expect(field().props.value).toBe('Private draft');
  expect(screen.queryByTestId('teach-confirmation')).toBeNull();
});

it('forces a read of the affected scope when a late failure occurs on an unrelated tab', async () => {
  await open();
  await draft();
  const save = hold();
  fetchLocal.mockReturnValueOnce(save.promise);
  await teach();
  fetchLocal.mockResolvedValue(read([]));
  await fireEvent.press(screen.getByRole('tab', { name: 'Show memories from circles' }));
  await save.finish(response({}, 502));
  expect(button('Remember')).toBeDisabled();
  fetchLocal.mockResolvedValueOnce(read([taught]));
  await fireEvent.press(button('Check saved memories'));
  expect(screen.getByText(taught.content)).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Show long-term memories' }).props.accessibilityState.selected).toBe(true);
  expect(writes()).toHaveLength(1);
});

it('ordinary token rotation preserves the draft and the selected audience', async () => {
  await open();
  await choose();
  await draft();
  await act(async () => { login('A', 'first', true); });
  expect(field().props.value).toBe('Private draft');
  expect(screen.getByRole('radio', { name: 'Remember for Kyoto crew' }).props.accessibilityState.selected).toBe(true);
});

for (const next of ['B', 'A']) {
  it('cancels the circle precheck before a teach on a new login as ' + next, async () => {
    await open();
    await choose();
    await draft();
    const check = hold();
    sdk.order.mockReturnValueOnce(check.promise);
    await teach();
    sdk.order.mockResolvedValue({ data: [], error: null });
    fetchLocal.mockResolvedValue(read([]));
    await changeLogin(next);
    await check.finish({ data: [circle], error: null });
    expect(writes()).toHaveLength(0);
    expect(screen.queryByText(circle.name)).toBeNull();
    expect(field().props.value).toBe('');
    expect(alert).not.toHaveBeenCalled();
  });
  it('retires pending lists and names on a new login as ' + next, async () => {
    const list = hold(), names = hold();
    fetchLocal.mockReturnValueOnce(list.promise);
    sdk.order.mockReturnValueOnce(names.promise);
    await open();
    fetchLocal.mockResolvedValue(read([{ ...second, userId: next }]));
    sdk.order.mockResolvedValue({ data: [], error: null });
    await changeLogin(next);
    await list.finish(read());
    await names.finish({ data: [circle], error: null });
    expect(screen.queryByText(row.content)).toBeNull();
    expect(screen.queryByText(circle.name)).toBeNull();
    expect(screen.getByText(second.content)).toBeTruthy();
  });
  it('retires a queued Forget prompt on a new login as ' + next, async () => {
    await open();
    const confirm = await forget();
    fetchLocal.mockResolvedValue(read([]));
    await changeLogin(next);
    await act(async () => { await confirm(); });
    expect(writes()).toHaveLength(0);
  });
  for (const action of ['teach', 'edit', 'forget']) {
    it(action + ' cannot switch logins during token acquisition to ' + next, async () => {
      await open();
      const token = hold();
      sdk.auth.getSession.mockReturnValueOnce(token.promise);
      if (action === 'teach') { await draft(); await teach(); }
      if (action === 'edit') { await edit(); await fireEvent.press(button('Save changes')); }
      if (action === 'forget') {
        const confirm = await forget();
        await act(async () => { void confirm(); });
      }
      fetchLocal.mockResolvedValue(read([]));
      await changeLogin(next);
      const session = (await sdk.auth.getSession()).data.session;
      await token.finish({ data: { session } });
      expect(writes()).toHaveLength(0);
      expect(field().props.value).toBe('');
      expect(screen.queryByLabelText('Memory text')).toBeNull();
      expect(screen.queryByTestId('teach-confirmation')).toBeNull();
    });
    it('ignores a late ' + action + ' acknowledgement after login as ' + next, async () => {
      await open();
      const pending = hold();
      fetchLocal.mockReturnValueOnce(pending.promise);
      if (action === 'teach') { await draft(); await teach(); }
      if (action === 'edit') { await edit(); await fireEvent.press(button('Save changes')); }
      if (action === 'forget') {
        const confirm = await forget();
        await act(async () => { void confirm(); });
      }
      expect(writes()).toHaveLength(1);
      fetchLocal.mockResolvedValue(read([{ ...row, userId: next, content: 'New session' }]));
      await changeLogin(next);
      await pending.finish(response(action === 'forget' ? { forgotten: true } : { memory: action === 'edit' ? { ...row, content: 'Edited preference' } : taught }));
      expect(screen.getByText('New session')).toBeTruthy();
      expect(screen.queryByText(taught.content)).toBeNull();
      expect(screen.queryByText('Edited preference')).toBeNull();
      expect(screen.queryByTestId('teach-confirmation')).toBeNull();
      expect(field().props.value).toBe('');
      expect(alert.mock.calls.length).toBe(action === 'forget' ? 1 : 0);
    });
  }
}

it.each([{}, { memories: [{ ...row, userId: 'B' }] }, { memories: [row, row] }])(
  'treats a missing, foreign or duplicated list as unreadable %#', async body => {
    fetchLocal.mockResolvedValueOnce(response(body));
    await open();
    expect(screen.getByTestId('memories-error')).toBeTruthy();
    expect(screen.queryByText(row.content)).toBeNull();
    expect(screen.queryByTestId('memories-empty')).toBeNull();
  });
