import { act, renderHook } from '@testing-library/react-native';
import { useMediaAnalytics } from '../useMediaAnalytics.ts';
import { freshToken } from '../../services/apiToken.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { observedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('../../services/apiToken.ts', () => ({ ...jest.requireActual('../../services/apiToken.ts'), freshToken: jest.fn() }));

const fresh = jest.mocked(freshToken);
const a = observedOwnerSession('viewer-a', 'one').access_token;
const b = observedOwnerSession('viewer-b', 'two').access_token;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const sent: { bearer: string; events: { payload: Record<string, unknown> }[] }[] = [];
beforeEach(() => {
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://media.invalid';
  setDiscoveryViewerFromSession('viewer-a');
  fresh.mockReset().mockResolvedValue(a);
  sent.length = 0;
  jest.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
    const headers = init?.headers as Record<string,string>;
    sent.push({ bearer: headers.Authorization ?? '', events: JSON.parse(String(init?.body)).events });
    return { ok: true } as Response;
  });
});
afterEach(() => {
  setDiscoveryViewerFromSession(null);
  if (base == null) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('drops work started before a viewer switch even if the old token resolves late', async () => {
  let resolve!: (token: string) => void;
  fresh.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const { result } = await renderHook(() => useMediaAnalytics('test-session'));
  result.current.record('save', { media_id: 'first' });
  const pending = result.current.flush();
  setDiscoveryViewerFromSession('viewer-b');
  resolve(a);
  await pending;
  expect(sent).toHaveLength(0);
});

it('does not revive an old queue on sign-out followed by a return to the same viewer', async () => {
  const { result } = await renderHook(() => useMediaAnalytics());
  result.current.record('impression', { media_id: 'old' });
  setDiscoveryViewerFromSession(null);
  setDiscoveryViewerFromSession('viewer-a');
  await act(async () => { await jest.advanceTimersByTimeAsync(2500); });
  expect(sent).toHaveLength(0);
  result.current.record('impression', { media_id: 'old' });
  await result.current.flush();
  expect(sent).toHaveLength(1);
});

it('rejects anonymous input, changed credentials and mixed viewer batches', async () => {
  const { result } = await renderHook(() => useMediaAnalytics());
  setDiscoveryViewerFromSession(null);
  result.current.record('share', { media_id: 'guest' });
  setDiscoveryViewerFromSession('viewer-a');
  result.current.record('share', { media_id: 'old' });
  fresh.mockResolvedValue(b);
  await result.current.flush();
  expect(sent).toHaveLength(0);
  setDiscoveryViewerFromSession('viewer-b');
  result.current.record('impression', { media_id: 'new' });
  result.current.record('impression', { media_id: 'new' });
  await result.current.flush();
  expect(sent.map(batch => batch.events.map(event => event.payload.media_id))).toEqual([['new']]);
  expect(sent[0]!.bearer === 'Bearer ' + b).toBe(true);
});

it('preserves the current viewer on a cache invalidation and sends only once on unmount', async () => {
  const { result, unmount } = await renderHook(() => useMediaAnalytics('test-session'));
  const record = result.current.record;
  record('save', { media_id: 'valid' });
  invalidateDiscoveryCaches();
  await unmount();
  record('save', { media_id: 'late' });
  await act(async () => { await jest.advanceTimersByTimeAsync(2500); });
  expect(sent.map(batch => batch.events.map(event => event.payload.media_id))).toEqual([['valid']]);
  expect(sent[0]!.events[0]!.payload.session_id).toBe('test-session');
});
