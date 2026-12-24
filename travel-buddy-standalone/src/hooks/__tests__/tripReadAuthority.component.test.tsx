import { AppState } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import { useMyTrips, useTrip } from '../useBackend.ts';
import { updateTrip } from '../../services/trips.ts';

let mockFocused = true;
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect(callback: () => () => void) {
    const React = require('react');
    const focused = mockFocused;
    React.useEffect(() => focused ? callback() : undefined, [callback, focused]);
  },
}));

let mockViewer = 'a';
const mockRead = jest.fn();
const mockApi = jest.fn();
// NOTE: Run the actual Trips read and edit code with deterministic session and I/O boundaries.
jest.mock('../usePrivateSurfaceKey.ts', () => ({ ...jest.requireActual('../usePrivateSurfaceKey.ts'), usePrivateSurfaceKey: () => mockViewer }));
jest.mock('../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => {
    const ownerId = mockViewer;
    return { ownerId, sessionId: ownerId, invalidate: jest.fn(), isCurrent: () => ownerId === mockViewer };
  },
}));
jest.mock('../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../services/apiToken.ts'), freshToken: async () => 'fixture',
}));
jest.mock('../../services/ownedApiRequest.ts', () => ({
  ...jest.requireActual('../../services/ownedApiRequest.ts'),
  fetchOwnedApi: (...args: unknown[]) => mockApi(...args),
}));
// NOTE: no device storage, SDK credentials or network.
jest.mock('../../lib/supabase.ts', () => ({
  isSupabaseConfigured: true,
  supabase: { from: () => ({ select: () => ({ eq: (_: string, id: string) => ({ maybeSingle: () => mockRead(id) }) }) }) },
}));

const row = (id: string, title: string) => ({ id, owner_id: 'a', title, visibility: 'private' });
const reply = (data: unknown) => ({ data, error: null });
const ok = (body: unknown) => ({ ok: true, json: async () => body });
const edit = () => updateTrip('one', { title: 'Edit' }, { viewerId: 'a' });
function deferred() {
  let finish!: (result: unknown) => void;
  const promise = new Promise(resolve => { finish = resolve; });
  return { promise, finish };
}

beforeEach(() => {
  jest.spyOn(global, 'fetch').mockImplementation((url, options) => mockApi(String(url).replace(/^.*\/api\//, '/api/'), options));
  mockFocused = true;
  mockViewer = 'a';
  mockRead.mockReset().mockImplementation((id: string) => reply(row(id, id)));
  mockApi.mockReset().mockResolvedValue(ok({ trips: [row('one', 'Before')] }));
});

afterEach(() => { jest.restoreAllMocks(); });

it('discards a manual reload resolving after the route changed', async () => {
  const view = await renderHook(({id}: {id: string}) => useTrip(id), { initialProps: { id: 'one' } });
  const slow = deferred();
  mockRead.mockReturnValueOnce(slow.promise);
  await act(async () => { void view.result.current.reload(); });
  await view.rerender({ id: 'two' });
  await act(async () => { slow.finish(reply(row('one', 'Private'))); });
  expect(view.result.current.data?.id).toBe('two');
});

it('retires private list and detail state before a new viewer can see it, including a stale response', async () => {
  const view = await renderHook(() => ({ detail: useTrip('one'), list: useMyTrips() }));
  expect(view.result.current.detail.data?.id).toBe('one');
  expect(view.result.current.list.data[0]?.title).toBe('Before');
  const old = deferred();
  mockApi.mockReturnValueOnce(old.promise);
  await act(async () => { void view.result.current.list.reload(); });
  mockViewer = 'b';
  const next = deferred();
  mockRead.mockReturnValueOnce(next.promise);
  mockApi.mockResolvedValueOnce(ok({ trips: [] }));
  await view.rerender({});
  await act(async () => { old.finish(ok({ trips: [row('one', 'Private')] })); });
  expect(view.result.current.list.data).toEqual([]);
  expect(view.result.current.detail.data).toBeNull();
  await act(async () => { next.finish(reply(null)); });
  expect(view.result.current.detail.loading).toBe(false);
  expect(mockApi).toHaveBeenCalledTimes(3);
});

it('awaits the reload, withholds the previous row on read failure and can retry', async () => {
  const view = await renderHook(() => useTrip('one'));
  mockRead.mockResolvedValueOnce({ error: { message: 'offline' }, data: null });
  await act(async () => {
    const pending = view.result.current.reload();
    expect(pending).toBeInstanceOf(Promise);
    await pending;
  });
  expect(view.result.current.data).toBeNull();
  expect(view.result.current.error).toBeTruthy();
  await act(async () => { await view.result.current.reload(); });
  expect(view.result.current.data?.id).toBe('one');
  expect(view.result.current.error).toBeNull();
});

it('rechecks the edited detail and the list once, ignores old reads and never renders the PATCH body', async () => {
  const view = await renderHook(() => ({ first: useTrip('one'), second: useTrip('two'), list: useMyTrips() }));
  const old = deferred();
  mockRead.mockReturnValueOnce(old.promise);
  await act(async () => { void view.result.current.first.reload(); });
  mockApi.mockResolvedValueOnce(ok({ ...row('one', 'Edit'), trip_notes: 'Private' }))
    .mockResolvedValueOnce(ok({ trips: [row('one', 'List verified')] }));
  mockRead.mockResolvedValueOnce(reply(row('one', 'Detail verified')));
  await act(async () => { expect((await edit())?.id).toBe('one'); });
  await act(async () => { old.finish(reply(row('one', 'Stale'))); });
  expect(mockRead.mock.calls.map(([id]) => id)).toEqual(['one','two','one','one']);
  expect(mockApi.mock.calls.map(([path]) => path)).toEqual(['/api/trips/me','/api/trips/one','/api/trips/me']);
  expect(view.result.current.first.data?.title).toBe('Detail verified');
  expect(view.result.current.first.data?.tripNotes).toBeNull();
  expect(view.result.current.list.data[0]?.title).toBe('List verified');
});

it('does not invalidate on a wrong acknowledgement, rejected edit or after unmount', async () => {
  const view = await renderHook(() => useTrip('one'));
  mockApi.mockResolvedValueOnce(ok(row('two', 'Other'))).mockResolvedValueOnce({ ok: false });
  await act(async () => {
    expect(await edit()).toBeNull();
    expect(await edit()).toBeNull();
  });
  await view.unmount();
  mockApi.mockResolvedValueOnce(ok(row('one', 'Edit')));
  await act(async () => { await edit(); });
  expect(mockRead).toHaveBeenCalledTimes(1);
});

it('withdraws detail and list on blur, ignores hidden edits and rechecks membership once on return', async () => {
  const view = await renderHook(() => ({ detail: useTrip('one'), list: useMyTrips() }));
  expect(view.result.current.detail.data?.id).toBe('one');
  expect(view.result.current.list.data).toHaveLength(1);
  const slow = deferred();
  mockRead.mockReturnValueOnce(slow.promise);
  await act(async () => { void view.result.current.detail.reload(); });
  mockFocused = false;
  await view.rerender({});
  expect(view.result.current.list.data).toEqual([]);
  mockApi.mockResolvedValueOnce(ok(row('one', 'Edit')));
  await act(async () => { await edit(); });
  expect(mockRead).toHaveBeenCalledTimes(2);
  expect(mockApi).toHaveBeenCalledTimes(2);
  mockRead.mockResolvedValueOnce(reply(null));
  mockApi.mockResolvedValueOnce(ok({ trips: [] }));
  mockFocused = true;
  await view.rerender({});
  await act(async () => { slow.finish(reply(row('one', 'Before removal'))); });
  expect(view.result.current.detail).toMatchObject({ data: null, loading: false, error: null });
  expect(view.result.current.list).toMatchObject({ data: [], loading: false, error: null });
  expect(mockRead).toHaveBeenCalledTimes(3);
  expect(mockApi).toHaveBeenCalledTimes(3);
});

it('hides a trip across background, rechecks on resume and never restores an older answer on failure', async () => {
  let notify: (state: 'active' | 'inactive' | 'background') => void = () => {};
  const remove = jest.fn();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_name, listener) => {
    notify = listener as typeof notify;
    return { remove };
  });
  const view = await renderHook(() => useTrip('one'));
  expect(view.result.current.data?.id).toBe('one');
  await act(async () => { notify('inactive'); notify('active'); });
  expect(mockRead).toHaveBeenCalledTimes(1);
  await act(async () => { notify('background'); });
  expect(view.result.current.data).toBeNull();
  await act(async () => { await view.result.current.reload(); });
  expect(mockRead).toHaveBeenCalledTimes(1);
  const retry = deferred();
  mockRead.mockReturnValueOnce(retry.promise);
  await act(async () => { notify('active'); notify('active'); });
  expect(mockRead).toHaveBeenCalledTimes(2);
  expect(view.result.current).toMatchObject({ data: null, loading: true });
  await act(async () => { retry.finish({ data: null, error: { message: 'offline' } }); });
  expect(view.result.current.data).toBeNull();
  expect(view.result.current.error).toBeTruthy();
  await act(async () => { await view.result.current.reload(); });
  expect(view.result.current.data?.id).toBe('one');
  await view.unmount();
  expect(remove).toHaveBeenCalledTimes(1);
});

describe('continuous foreground membership', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });
  const minute = () => act(async () => { await jest.advanceTimersByTimeAsync(60_000); });

  const edit = {
    id: 'stop', tripId: 'one', viewer: 'a', updatedAt: '2030-01-01T00:00:00Z', title: 'Draft',
    status: 'tentative', category: 'activity', dayDate: null, startsAt: null, locationName: '', lockType: 'flexible', notes: '', time: '',
  } as const;

  it('keeps only the draft through an outage until the same viewer retries', async () => {
    const view = await renderHook(() => useTrip('one'));
    view.result.current.editBuffer.current = edit;
    mockRead.mockResolvedValueOnce({ status: 503, error: {} }).mockResolvedValueOnce({ status: 503, error: {} });
    await minute();
    await act(async () => { await jest.advanceTimersByTimeAsync(2_000); });
    expect(view.result.current.data).toBeNull();
    expect(view.result.current.error).toBeTruthy();
    await act(async () => { await view.result.current.reload(); });
    expect(view.result.current.data?.id).toBe('one');
    expect(view.result.current.editBuffer.current).toBe(edit);
  });

  it.each(['viewer', 'trip', 'blur', 'removed', 'refused'])('retires the draft on %s', async reason => {
    const view = await renderHook(({id}: {id: string}) => useTrip(id), { initialProps: {id: 'one'} });
    const buffer = view.result.current.editBuffer;
    buffer.current = edit;
    if (reason === 'removed' || reason === 'refused') {
      mockRead.mockResolvedValueOnce(reason === 'removed' ? reply(null) : {status: 403, error: {code: '42501'}});
      await minute();
    } else {
      if (reason === 'viewer') mockViewer = 'b';
      if (reason === 'blur') mockFocused = false;
      await view.rerender({id: reason === 'trip' ? 'two' : 'one'});
    }
    expect(buffer.current).toBeNull();
    expect(view.result.current.editBuffer.current).toBeNull();
  });

  it.each([0, 502, 503, 504])('keeps the mounted detail for one transient background failure (%i)', async status => {
    const view = await renderHook(() => useTrip('one'));
    const prior = view.result.current;
    mockRead.mockResolvedValueOnce({ status, data: null, error: { message: 'unavailable' } });
    await minute();
    expect(view.result.current.data).toBe(prior.data);
    expect(view.result.current.accessRevision).toBe(prior.accessRevision);
    expect(view.result.current.refreshDelayed).toBe(true);
    await act(async () => { await jest.advanceTimersByTimeAsync(2_000); });
    expect(mockRead).toHaveBeenCalledTimes(3);
    expect(view.result.current.data?.id).toBe('one');
    expect(view.result.current.refreshDelayed).toBe(false);
    expect(view.result.current.accessRevision).not.toBe(prior.accessRevision);
  });

  it.each([401, 403, 404])('drops refused background data immediately on %i', async status => {
    const view = await renderHook(() => useTrip('one'));
    mockRead.mockResolvedValueOnce({ status, data: null, error: { message: 'refused' } });
    await minute();
    expect(view.result.current.data).toBeNull();
    await minute();
    expect(mockRead).toHaveBeenCalledTimes(2);
  });

  it.each(['PGRST000', 'PGRST001', 'PGRST002', 'PGRST003'])('retries one database connectivity error %s', async code => {
    const view = await renderHook(() => useTrip('one'));
    const prior = view.result.current.data;
    mockRead.mockResolvedValueOnce({ status: code === 'PGRST003' ? 504 : 503, data: null, error: { code } });
    await minute();
    expect(view.result.current.data).toBe(prior);
    expect(view.result.current.refreshDelayed).toBe(true);
    await act(async () => { await jest.advanceTimersByTimeAsync(2_000); });
    expect(view.result.current.refreshDelayed).toBe(false);
    expect(mockRead).toHaveBeenCalledTimes(3);
  });

  it('does not start a postponed read after leaving the screen', async () => {
    const view = await renderHook(() => useTrip('one'));
    mockRead.mockResolvedValueOnce({ status: 503, data: null, error: { code: 'PGRST000' } });
    await minute();
    expect(view.result.current.refreshDelayed).toBe(true);
    await view.unmount();
    await act(async () => { await jest.advanceTimersByTimeAsync(2_000); });
    expect(mockRead).toHaveBeenCalledTimes(2);
  });

  it('does not retry a coded refusal wrapped in a gateway error', async () => {
    const view = await renderHook(() => useTrip('one'));
    mockRead.mockResolvedValueOnce({ status: 503, data: null, error: { code: '42501' } });
    await minute();
    expect(view.result.current.data).toBeNull();
    expect(view.result.current.refreshDelayed).toBe(false);
  });

  it('never extends the original recheck deadline when the retry hangs', async () => {
    const view = await renderHook(() => useTrip('one'));
    const hanging = deferred();
    mockRead.mockResolvedValueOnce({ status: 0, data: null, error: { message: 'offline' } }).mockReturnValueOnce(hanging.promise);
    await minute();
    expect(view.result.current.refreshDelayed).toBe(true);
    await act(async () => { await jest.advanceTimersByTimeAsync(15_001); });
    expect(view.result.current.data).toBeNull();
    await act(async () => { hanging.finish(reply(row('one', 'Expired'))); });
    expect(view.result.current.data).toBeNull();
  });

  it('drops the open plan when a retry confirms removal', async () => {
    const view = await renderHook(() => useTrip('one'));
    mockRead.mockResolvedValueOnce({ status: 503, data: null, error: {} }).mockResolvedValueOnce(reply(null));
    await minute();
    expect(view.result.current.refreshDelayed).toBe(true);
    await act(async () => { await jest.advanceTimersByTimeAsync(2_000); });
    expect(view.result.current.data).toBeNull();
    expect(view.result.current.refreshDelayed).toBe(false);
  });

  it('retires a removed trip in detail and list without navigation and stops polling empty views', async () => {
    const view = await renderHook(() => ({ detail: useTrip('one'), list: useMyTrips() }));
    expect(view.result.current.detail.data?.id).toBe('one');
    expect(view.result.current.list.data).toHaveLength(1);
    mockRead.mockResolvedValueOnce(reply(null));
    mockApi.mockResolvedValueOnce(ok({ trips: [] }));
    await minute();
    expect(view.result.current.detail.data).toBeNull();
    expect(view.result.current.list.data).toEqual([]);
    await minute();
    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(mockApi).toHaveBeenCalledTimes(2);
  });

  it('hides stale detail after a failed recheck and stops reads on blur', async () => {
    const view = await renderHook(() => useTrip('one'));
    const revision = view.result.current.accessRevision;
    await minute();
    expect(view.result.current.accessRevision).not.toBe(revision);
    mockRead.mockResolvedValueOnce({ data: null, error: { message: 'offline' } });
    await minute();
    expect(view.result.current.data).toBeNull();
    expect(view.result.current.error).toBeTruthy();
    await act(async () => { await view.result.current.reload(); });
    mockFocused = false;
    await view.rerender({});
    await minute();
    expect(mockRead).toHaveBeenCalledTimes(4);
  });

  it('does not poll disabled views, and discards a timed-out recheck even if it finishes later', async () => {
    const view = await renderHook(({ enabled }: { enabled: boolean }) => ({
      detail: useTrip(enabled ? 'one' : undefined), list: useMyTrips({ enabled }),
    }), { initialProps: { enabled: false } });
    await minute();
    expect(mockRead).not.toHaveBeenCalled();
    expect(mockApi).not.toHaveBeenCalled();
    await view.rerender({ enabled: true });
    const old = deferred();
    mockRead.mockReturnValueOnce(old.promise);
    await act(async () => { await jest.advanceTimersByTimeAsync(59_999); });
    expect(mockRead).toHaveBeenCalledTimes(1);
    expect(mockApi).toHaveBeenCalledTimes(1);
    await act(async () => { await jest.advanceTimersByTimeAsync(15_001); });
    expect(view.result.current.detail.error).toBeTruthy();
    expect(view.result.current.detail.data).toBeNull();
    await act(async () => { old.finish(reply(row('one', 'Expired'))); });
    expect(view.result.current.detail.data).toBeNull();
    await minute();
    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(mockApi).toHaveBeenCalledTimes(3);
  });

  it('ignores a delayed poll after a manual read reports removal', async () => {
    const view = await renderHook(() => useTrip('one'));
    const old = deferred();
    mockRead.mockReturnValueOnce(old.promise);
    await minute();
    expect(view.result.current.data?.id).toBe('one');
    mockRead.mockResolvedValueOnce(reply(null));
    await act(async () => { await view.result.current.reload(); });
    await act(async () => { old.finish(reply(row('one', 'Expired'))); });
    expect(view.result.current.data).toBeNull();
    expect(mockRead).toHaveBeenCalledTimes(3);
  });
});
