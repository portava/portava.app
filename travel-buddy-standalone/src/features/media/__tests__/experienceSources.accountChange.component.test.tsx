/**
 * The ids behind the Experiences lens are the person's own events and trips. An open Media World reads them again when the
 * account changes or somebody is blocked, and the next person's lens never asks for the ids of the one before.
 *
 * Synthetic data; replies are held. Run with: pnpm test:component
 */
import { act, renderHook } from '@testing-library/react-native';

jest.mock('../../../lib/supabase.ts', () => require('../../../services/__tests__/observedAuthStub.ts'));
const mockEvents = jest.fn();
const mockTrips = jest.fn();
// NOTE: intentionally exhaustive; the hook calls only these, and reads only the ids.
jest.mock('../../../services/events.ts', () => ({ listMyEvents: (...a: unknown[]) => mockEvents(...a), listEvents: async () => ({ ok: true, data: { events: [] } }) }));
jest.mock('../../../services/trips.ts', () => ({ listMyTrips: (...a: unknown[]) => mockTrips(...a) }));

import { useExperienceSources } from '../hooks/useExperienceSources.ts';
import {
  _resetDiscoveryViewerScopeForTests, invalidateDiscoveryCaches, setDiscoveryViewerFromSession,
} from '../../../services/discoveryViewerScope.ts';

const uuid = (n: number) => `${String(n).padStart(8, '0')}-2222-4222-8222-222222222222`;
const events = (...ids: number[]) => ({ ok: true, data: { events: ids.map((n) => ({ id: uuid(n) })) } });
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

beforeEach(async () => {
  mockEvents.mockReset().mockImplementation(async (_n: number, _c: unknown, past?: boolean) => events(...(past ? [] : [11])));
  mockTrips.mockReset().mockResolvedValue([{ id: uuid(31) }]);
  await act(async () => { _resetDiscoveryViewerScopeForTests(); setDiscoveryViewerFromSession('viewer-a'); });
});

it('reads the lists of the new account, and gives up the ids of the old one at once', async () => {
  const seen: { ids: string[]; sources: string }[] = [];
  const { result } = await renderHook(() => { const all = useExperienceSources({ deepLinkedIds: [uuid(1)] }); seen.push(all); return all; });
  await settle();
  expect(result.current).toMatchObject({ ids: [1, 11, 31].map(uuid), sources: 'read' });

  let answer: (v: unknown) => void = () => {};
  mockEvents.mockImplementation(async (_n: number, _c: unknown, past?: boolean) => events(...(past ? [] : [12])));
  mockTrips.mockImplementation(() => new Promise((r) => { answer = r; }));
  const before = seen.length;
  await act(async () => { setDiscoveryViewerFromSession('viewer-b'); }); await settle();
  expect(mockTrips).toHaveBeenCalledTimes(2);
  // NOTE: the id of the link stays; it was not read from the account.
  expect(result.current).toMatchObject({ ids: [uuid(1)], sources: 'loading' });
  expect(seen.slice(before).some((one) => one.ids.includes(uuid(11)) || one.ids.includes(uuid(31)))).toBe(false);

  await act(async () => { answer([{ id: uuid(32) }]); }); await settle();
  expect(result.current).toMatchObject({ ids: [1, 12, 32].map(uuid), sources: 'read' });
});

it('reads them again after a block', async () => {
  const { result } = await renderHook(() => useExperienceSources({}));
  await settle();
  mockEvents.mockResolvedValue(events());
  await act(async () => { invalidateDiscoveryCaches(); }); await settle();
  expect(result.current).toMatchObject({ ids: [uuid(31)], sources: 'read' });
});

it('an answer for the account before is not taken', async () => {
  let answer: (v: unknown) => void = () => {};
  mockTrips.mockImplementationOnce(() => new Promise((r) => { answer = r; })).mockResolvedValue([{ id: uuid(32) }]);
  const { result } = await renderHook(() => useExperienceSources({}));
  await settle();
  await act(async () => { setDiscoveryViewerFromSession('viewer-b'); }); await settle();
  await act(async () => { answer([{ id: uuid(31) }]); }); await settle();
  expect(result.current).toMatchObject({ ids: [11, 32].map(uuid), sources: 'read' });
});

it('"Try again" for the same account keeps what is there until the new answer', async () => {
  const { result } = await renderHook(() => useExperienceSources({}));
  await settle();
  mockTrips.mockImplementation(() => new Promise(() => {}));
  await act(async () => { result.current.reload(); }); await settle();
  expect(result.current.ids).toEqual([11, 31].map(uuid));
});
