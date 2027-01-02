/**
 * GET /events/me begins with what is not over. The photos of the Experiences lens are of events that have begun, so the
 * hook asks for the past ones as well, and takes both in turn: eight coming events must not push the past ones out.
 */
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useExperienceSources } from '../hooks/useExperienceSources.ts';

const mockFetch = jest.fn();
// NOTE: the request is what is tested; the real client would open a Supabase session.
jest.mock('../../../lib/supabase.ts', () => ({ isSupabaseConfigured: true, supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'tok', user: { id: 'me' }, expires_at: 9_999_999_999 } } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } } }));
// NOTE: intentionally exhaustive; the hook reads only the ids of the trips.
jest.mock('../../../services/trips.ts', () => ({ listMyTrips: async () => [] }));

beforeAll(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test'; (globalThis as any).fetch = mockFetch; });
const uuid = (n: number) => `${String(n).padStart(8, '0')}-2222-4222-8222-222222222222`;
const answer = (ids: number[]) => ({ ok: true, status: 200, json: async () => ({ events: ids.map((n) => ({ id: uuid(n) })) }) });

it('coming and past events in turn, each once', async () => {
  mockFetch.mockImplementation(async (path: string) => answer(path.includes('past=true') ? [21, 22, 11] : [11, 12, 13, 14, 15, 16, 17, 18]));
  const { result } = await renderHook(() => useExperienceSources({}));
  await waitFor(() => expect(result.current.ids).toEqual([11, 21, 12, 22, 13, 14, 15, 16].map(uuid)));
  expect(result.current.sources).toBe('read');
  expect(mockFetch.mock.calls.map(([url]) => String(url).split('/api/')[1])).toEqual(['events/me?limit=10', 'events/me?limit=10&past=true']);
});

it('the past ones could not be read: the coming ones are still there', async () => {
  mockFetch.mockImplementation(async (path: string) => (path.includes('past=true') ? { ok: false, status: 503, json: async () => ({}) } : answer([11])));
  const { result } = await renderHook(() => useExperienceSources({}));
  await waitFor(() => expect(result.current.ids).toEqual([uuid(11)]));
  expect(result.current.sources).toBe('unread');

  mockFetch.mockImplementation(async (path: string) => answer(path.includes('past=true') ? [21] : [11]));
  await act(async () => { result.current.reload(); });
  await waitFor(() => expect(result.current.ids).toEqual([11, 21].map(uuid)));
  expect(result.current.sources).toBe('read');
});

it('says that it is still reading until every list has answered', async () => {
  let answerPast: (v: unknown) => void = () => {};
  mockFetch.mockImplementation((path: string) => (path.includes('past=true') ? new Promise((r) => { answerPast = r; }) : Promise.resolve(answer([11]))));
  const { result } = await renderHook(() => useExperienceSources({}));
  expect(result.current).toMatchObject({ ids: [], sources: 'loading' });
  await act(async () => { answerPast(answer([])); });
  await waitFor(() => expect(result.current).toMatchObject({ ids: [uuid(11)], sources: 'read' }));
});
