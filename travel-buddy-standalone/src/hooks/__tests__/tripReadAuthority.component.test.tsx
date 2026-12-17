import { act, renderHook } from '@testing-library/react-native';
import { useMyTrips, useTrip } from '../useBackend.ts';
import { updateTrip } from '../../services/trips.ts';

let mockViewer = 'a';
const mockRead = jest.fn();
const mockApi = jest.fn();
// NOTE: Run the actual Trips read and edit code with deterministic session and I/O boundaries.
jest.mock('../usePrivateSurfaceKey.ts', () => ({ usePrivateSurfaceKey: () => mockViewer }));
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
